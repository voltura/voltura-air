using System.ComponentModel;
using System.Net.WebSockets;
using System.Security.Cryptography;
using System.Text;
using System.Runtime.InteropServices;

namespace VolturaAir.Host;

internal sealed class ScreenViewCoordinator : IAsyncDisposable
{
    private static readonly TimeSpan SignalingLifetime = TimeSpan.FromSeconds(15);
    private readonly Lock _gate = new();
    private readonly PairingManager _pairingManager;
    private readonly HostStatusPayloadFactory _statusFactory;
    private readonly IScreenViewCaptureSource _capture;
    private readonly IScreenViewWebRtcPeerFactory _peerFactory;
    private readonly IScreenViewSystemAudioCaptureFactory _audioFactory;
    private readonly IAppLogWriter _appLog;
    private readonly InputDispatcher? _inputDispatcher;
    private readonly ISystemPowerController? _powerController;
    private PendingView? _pending;
    private PendingView? _answering;
    private ActiveView? _active;
    private int _disposed;

    public ScreenViewCoordinator(
        PairingManager pairingManager,
        HostStatusPayloadFactory statusFactory,
        IScreenViewCaptureSource? capture = null,
        IScreenViewWebRtcPeerFactory? peerFactory = null,
        IAppLogWriter? appLog = null,
        InputDispatcher? inputDispatcher = null,
        ISystemPowerController? powerController = null,
        IScreenViewSystemAudioCaptureFactory? audioFactory = null)
    {
        _pairingManager = pairingManager;
        _statusFactory = statusFactory;
        _capture = capture ?? new DxgiScreenViewCaptureSource();
        _peerFactory = peerFactory ?? new ScreenViewWebRtcPeerFactory();
        _audioFactory = audioFactory ?? new ScreenViewSystemAudioCaptureFactory();
        _appLog = appLog ?? NullAppLog.Instance;
        _inputDispatcher = inputDispatcher;
        _powerController = powerController;
        pairingManager.PairingRevoked += OnPairingRevoked;
        pairingManager.PermissionsChanged += OnPermissionsChanged;
        pairingManager.DeviceProfileChanged += OnSoundQualityChanged;
        AppPermissionSettings.Changed += OnPermissionsChanged;
        AppDeveloperSettings.Changed += OnDeveloperSettingsChanged;
        AppScreenViewSettings.SoundQualityChanged += OnSoundQualityChanged;
    }

    public event EventHandler<ScreenViewActivityChangedEventArgs>? ActivityChanged;

    public void Stop() => StopAll();

    public ScreenViewSourcesResult GetSources(string clientId) => DiscoverSources(clientId);

    public async Task<ScreenViewStartResult> StartAsync(
        string clientId,
        string operationId,
        string displayId,
        string clientSignature,
        CancellationToken cancellationToken,
        RelayTurnConfiguration? relay = null,
        DateTimeOffset? now = null,
        string? renewalOf = null,
        WebSocket? owner = null,
        bool turnOnly = false)
    {
        if (!CanStart(clientId))
            return Failure("permission-denied", "Screen viewing is disabled for this device.");
        ScreenViewDevelopmentTrace.SessionStarted(_appLog);
        ScreenViewSourcesResult discovery = DiscoverSources(clientId);
        if (!discovery.Succeeded)
            return Failure(discovery.Code, discovery.Message);
        ScreenViewSource? source = discovery.Sources.FirstOrDefault(source => string.Equals(source.Id, displayId, StringComparison.Ordinal));
        if (source is null)
            return Failure("display-unavailable", "The selected display is no longer available.");
        VirtualDesktopBounds virtualDesktop = VirtualDesktopBounds.From(discovery.Sources);

        string clientTranscript = $"VolturaAir screen-view:start:v2:{clientId}:{operationId}:{displayId}";
        if (renewalOf is not null) clientTranscript += $":renew:{renewalOf}";
        if (turnOnly)
        {
            if (relay?.RelayOnly != true || owner is not RelayVirtualWebSocket)
                return Failure("invalid-route", "A relay-only request requires a Cloud Relay grant.");
            clientTranscript += ":turn-only";
        }
        if (!_pairingManager.VerifyClientSignature(clientId, Encoding.UTF8.GetBytes(clientTranscript), clientSignature))
            return Failure("invalid-proof", "The WebRTC screen-view request could not be authenticated.");

        ActiveView? renewalTarget = null;
        ActiveView? stoppingRenewalTarget = null;
        if (renewalOf is not null)
        {
            lock (_gate)
            {
                if (_answering is not null || (_pending is not null && _pending.ExpiresAt > (now ?? DateTimeOffset.UtcNow)))
                    return Failure("busy", "Another screen-view request is already being prepared.");
                if (relay is not null && _active?.ClientId == clientId &&
                    _active.OperationId == renewalOf && _active.DisplayId == displayId &&
                    _active.MaximumBitrate == relay.MaximumBitrate &&
                    _active.DirectQuality == (relay.EffectiveQuality == RelayScreenQuality.DataSaver
                        ? DirectScreenQualityMode.DataSaver : DirectScreenQualityMode.Automatic))
                {
                    if (_active.IsStopping) stoppingRenewalTarget = _active;
                    else renewalTarget = _active;
                }
            }
            if (stoppingRenewalTarget is not null)
                await stoppingRenewalTarget.Stopped.Task.WaitAsync(cancellationToken).ConfigureAwait(false);
            if (renewalTarget is null)
                return Failure("renewal-unavailable", "The current screen connection cannot be renewed.");
        }

        bool confirmPicture = renewalTarget is not null && (turnOnly || relay?.RelayOnly == false);
        IScreenViewWebRtcPeer peer;
        try
        {
            peer = _peerFactory.Create(relay is null ? null : new ScreenViewPeerConfiguration(
                relay.HostIceServerUris, relay.RelayOnly, relay.DiscoveryUri)
            {
                LateCandidate = relay.LateCandidate,
                TurnExpiresAt = relay.ExpiresAt,
                ConfirmReplacementPicture = confirmPicture
            });
        }
        catch (Exception ex) when (ex is ScreenViewWebRtcException or DllNotFoundException or BadImageFormatException)
        {
            if (relay is not null)
                _appLog.Write(new AppLogEntry("relay_turn", "windows_host", Action: "screen_transport_failed", Outcome: "failed", Code: "setup"));
            return Failure("webrtc-unavailable", "The WebRTC screen transport is unavailable on this PC.");
        }

        var createdAt = now ?? DateTimeOffset.UtcNow;
        DirectScreenQualityMode directQuality = relay is null
            ? AppScreenViewSettings.Load().DirectQuality
            : relay.EffectiveQuality == RelayScreenQuality.DataSaver
                ? DirectScreenQualityMode.DataSaver
                : DirectScreenQualityMode.Automatic;
        var pending = new PendingView(
            clientId,
            operationId,
            source,
            virtualDesktop,
            createdAt + SignalingLifetime,
            peer,
            directQuality,
            relay?.MaximumBitrate,
            renewalTarget,
            owner,
            relay?.Mode ?? CloudMediaMode.Relay,
            confirmPicture);
        PendingView? expired;
        bool busy;
        bool sameClientBusy;
        bool renewalStoppedDuringAdmission;
        bool permissionDenied;
        lock (_gate)
        {
            expired = TakeExpiredPending(createdAt);
            permissionDenied = !CanStart(clientId);
            renewalStoppedDuringAdmission = renewalTarget?.IsStopping == true;
            busy = renewalStoppedDuringAdmission ||
                (renewalTarget is null ? _active is not null : !ReferenceEquals(_active, renewalTarget)) ||
                _pending is not null;
            busy = busy || _answering is not null;
            sameClientBusy = _active?.ClientId == clientId || _pending?.ClientId == clientId || _answering?.ClientId == clientId;
            if (!busy && !permissionDenied)
            {
                _pending = pending;
                renewalTarget?.SetOwner(owner);
                pending.ExpiryTask = ExpirePendingAsync(pending);
            }
        }
        expired?.Release();
        if (permissionDenied)
        {
            pending.Release();
            return Failure("permission-denied", "Screen viewing is disabled for this device.");
        }
        if (busy)
        {
            pending.Release();
            if (renewalStoppedDuringAdmission)
            {
                await renewalTarget!.Stopped.Task.WaitAsync(cancellationToken).ConfigureAwait(false);
                return Failure("renewal-unavailable", "The current screen connection cannot be renewed.");
            }
            return Failure("busy", sameClientBusy
                ? "Screen viewing is already active for this device."
                : "Another device is already viewing the screen.");
        }

        try
        {
            cancellationToken.ThrowIfCancellationRequested();
            if (renewalTarget is null) _capture.PrepareVideo(source);
            string offerSdp = CloudMedia.BindOffer(await pending.CreateOfferAsync(cancellationToken).ConfigureAwait(false), relay);
            cancellationToken.ThrowIfCancellationRequested();
            ScreenViewDevelopmentTrace.NegotiationEvent(_appLog, "trace_offer_ready");
            string offerHash = HashSdp(offerSdp);
            string hostTranscript = $"VolturaAir screen-view:offer:v2:{clientId}:{operationId}:{displayId}:{offerHash}";
            if (renewalOf is not null) hostTranscript += $":renew:{renewalOf}";
            string signature = _pairingManager.HostIdentity.Sign(Encoding.UTF8.GetBytes(hostTranscript));
            bool offerStillPending;
            lock (_gate)
            {
                offerStillPending = ReferenceEquals(_pending, pending) && !cancellationToken.IsCancellationRequested;
                if (offerStillPending)
                    pending.SetOffer(offerHash, (now ?? DateTimeOffset.UtcNow) + SignalingLifetime);
            }
            if (!offerStillPending)
            {
                RemovePending(pending);
                pending.Release();
                return Failure("offer-expired", "The WebRTC screen offer expired. Start again.");
            }
            return new ScreenViewStartResult(
                true,
                "accepted",
                "The encrypted WebRTC screen connection is ready.",
                offerSdp,
                signature,
                relay?.BrowserServers,
                relay?.ExpiresAt,
                relay?.UsageBytes,
                relay?.CheckedAt,
                relay?.EffectiveQuality);
        }
        catch (Exception ex) when (ex is OperationCanceledException or TimeoutException or ScreenViewWebRtcException or
            ObjectDisposedException or CryptographicException)
        {
            RemovePending(pending);
            pending.Release();
            if (relay is not null && ex is not OperationCanceledException)
                _appLog.Write(new AppLogEntry("relay_turn", "windows_host", Action: "screen_transport_failed", Outcome: "failed", Code: "offer"));
            return Failure("webrtc-unavailable", "The PC could not create a WebRTC screen offer.");
        }
    }

    public ScreenViewOperationResult CompleteAnswer(
        string clientId,
        string operationId,
        string answerSdp,
        string clientSignature,
        DateTimeOffset? now = null,
        WebSocket? owner = null,
        bool relayTrickle = false)
    {
        if (!CanStart(clientId))
            return new(false, "permission-denied", "Screen viewing is disabled for this device.");
        if (string.IsNullOrWhiteSpace(answerSdp) || answerSdp.Length > ScreenViewProtocol.MaxSdpLength)
            return new(false, "invalid-answer", "The WebRTC screen answer was invalid.");

        PendingView? pending;
        PendingView? expired;
        lock (_gate)
        {
            expired = TakeExpiredPending(now ?? DateTimeOffset.UtcNow);
            pending = Volatile.Read(ref _disposed) == 0 && _pending is not null &&
                _pending.ClientId == clientId &&
                _pending.OperationId == operationId &&
                ReferenceEquals(_pending.Owner, owner) &&
                _pending.OfferHash is not null
                ? _pending
                : null;
            if (pending is not null)
            {
                _pending = null;
                _answering = pending;
            }
        }
        expired?.Release();
        if (pending is null)
            return new(false, "offer-expired", "The WebRTC screen offer expired. Start again.");

        bool renewalStarted = false;
        RelayIceCandidateUpdates? trickle = null;
        try
        {
            string answerHash = HashSdp(answerSdp);
            string transcript = $"VolturaAir screen-view:answer:v2:{clientId}:{operationId}:{pending.DisplayId}:{pending.OfferHash}:{answerHash}";
            if (relayTrickle) transcript += ":trickle";
            if (!_pairingManager.VerifyClientSignature(clientId, Encoding.UTF8.GetBytes(transcript), clientSignature))
                return new(false, "invalid-proof", "The WebRTC screen answer could not be authenticated.");

            bool transportStopped;
            try
            {
                IScreenViewWebRtcPeer peer = pending.Peer;
                if (relayTrickle)
                {
                    if (pending.MaximumBitrate is null || owner is not RelayVirtualWebSocket)
                        return new(false, "invalid-answer", "This Screen View connection cannot use Relay candidate updates.");
                    trickle = RelayIceCandidateUpdates.FromAnswer(peer, operationId, pending.OfferHash!, answerHash,
                        answerSdp, owner, now ?? DateTimeOffset.UtcNow, pending.Mode);
                    if (trickle is null)
                        return new(false, "invalid-answer", "The WebRTC answer did not contain a valid Relay route.");
                }
                peer.ApplyAnswer(answerSdp);
                transportStopped = peer.TransportStopped;
                ScreenViewDevelopmentTrace.NegotiationEvent(_appLog, "trace_answer_applied");
            }
            catch (Exception ex) when (ex is ScreenViewWebRtcException or ObjectDisposedException)
            {
                return new(false, "invalid-answer", "The PC rejected the WebRTC screen answer.");
            }

            if (transportStopped)
                return new(false, "offer-expired", "The WebRTC screen connection stopped before the answer was accepted.");

            if (pending.RenewalTarget is not null)
            {
                lock (_gate)
                {
                    if (Volatile.Read(ref _disposed) != 0 || !ReferenceEquals(_answering, pending) || pending.StopRequested)
                        return new(false, "offer-expired", "The WebRTC screen offer is no longer active.");
                    pending.Trickle = trickle;
                    renewalStarted = true;
                    _ = Task.Run(() => CompleteRenewalAsync(pending));
                }
                return new(true, "accepted", "The replacement screen connection is opening.");
            }

            ActiveView? active = null;
            lock (_gate)
            {
                if (Volatile.Read(ref _disposed) == 0 && ReferenceEquals(_answering, pending) && !pending.StopRequested && _active is null)
                {
                    ScreenViewSoundQuality soundQuality = _pairingManager.GetDeviceScreenSoundQuality(clientId);
                    active = new ActiveView(
                        pending.ClientId,
                        pending.OperationId,
                        pending.Source,
                        pending.VirtualDesktop,
                        pending.Peer,
                        pending.DirectQuality,
                        pending.MaximumBitrate,
                        soundQuality,
                        pending.Owner)
                    {
                        Trickle = trickle
                    };
                    _answering = null;
                    pending.DetachPeer();
                    _active = active;
                    active.Runner = Task.Run(() => RunActiveAsync(active));
                }
            }
            if (active is null)
                return new(false, "offer-expired", "The WebRTC screen offer is no longer active.");
            return new(true, "accepted", "The encrypted WebRTC screen connection is opening.");
        }
        finally
        {
            if (!renewalStarted)
            {
                try { pending.Release(); }
                catch (Exception ex) when (ex is not OutOfMemoryException)
                {
                    _appLog.Write(new AppLogEntry("screen_view", "windows_host", Action: "answer_cleanup_failed", Outcome: "failed", Code: ex.GetType().Name));
                }
                finally
                {
                    RemoveAnswering(pending);
                    pending.CompleteAnswerProcessing();
                }
            }
        }
    }

    public bool ApplyRemoteCandidate(
        string clientId, string operationId, string candidate, string sdpMid, string clientSignature,
        WebSocket? owner, DateTimeOffset? now = null)
    {
        RelayIceCandidateUpdates? trickle;
        lock (_gate) trickle = CurrentTrickle();
        if (trickle is null || !trickle.AcceptsCandidate(candidate, sdpMid)) return false;

        string candidateHash = HashSdp($"{sdpMid}\n{candidate}");
        string transcript = $"VolturaAir screen-view:ice-candidate:v1:{clientId}:{operationId}:{trickle.OfferHash}:{trickle.AnswerHash}:{candidateHash}";
        if (!_pairingManager.VerifyClientSignature(clientId, Encoding.UTF8.GetBytes(transcript), clientSignature)) return false;

        lock (_gate)
            return ReferenceEquals(trickle, CurrentTrickle()) && trickle.TryQueue(candidate);

        RelayIceCandidateUpdates? CurrentTrickle()
        {
            if (!CanStart(clientId)) return null;
            RelayIceCandidateUpdates? state = _answering is { StopRequested: false } pending &&
                pending.ClientId == clientId && pending.OperationId == operationId ? pending.Trickle : null;
            if (state is null && _active is { IsStopping: false } active && active.ClientId == clientId &&
                owner is not null && active.IsOwnedBy(owner))
                state = active.Trickle;
            return state?.OperationId == operationId && state.IsOwnedBy(owner) && state.IsOpen(now ?? DateTimeOffset.UtcNow)
                ? state : null;
        }
    }

    private async Task CompleteRenewalAsync(PendingView pending)
    {
        ActiveView active = pending.RenewalTarget!;
        try
        {
            using var timeout = CancellationTokenSource.CreateLinkedTokenSource(active.Stop.Token);
            timeout.CancelAfter(SignalingLifetime);
            IScreenViewWebRtcPeer candidate = pending.Peer;
            await candidate.Connected.WaitAsync(timeout.Token).ConfigureAwait(false);
            lock (_gate)
            {
                if (!ReferenceEquals(_answering, pending) || !ReferenceEquals(_active, active) ||
                    pending.StopRequested || active.IsStopping || candidate.TransportStopped) return;
                active.Renewal = pending;
                active.RequestKeyFrame();
            }
            // A negotiated replacement first proves decoding on its own events channel.
            // Native teardown stays off that loop and never delays input processing.
            await pending.Handover.Task.WaitAsync(timeout.Token).ConfigureAwait(false);
        }
        catch (Exception ex) when (ex is OperationCanceledException or ScreenViewWebRtcException or ObjectDisposedException)
        {
        }
        finally
        {
            lock (_gate)
            {
                if (ReferenceEquals(active.Renewal, pending)) active.Renewal = null;
            }
            try
            {
                // A promotion racing the timeout still owns the retired connection.
                if (pending.Handover.Task.IsCompletedSuccessfully &&
                    await pending.Handover.Task.ConfigureAwait(false) is { } retired)
                {
                    retired.Dispose();
                }
                else
                {
                    pending.Release();
                }
            }
            catch (Exception ex) when (ex is not OutOfMemoryException)
            {
                _appLog.Write(new AppLogEntry("screen_view", "windows_host",
                    Action: "renewal_cleanup_failed", Outcome: "failed", Code: ex.GetType().Name));
            }
            finally
            {
                RemoveAnswering(pending);
                pending.CompleteAnswerProcessing();
            }
        }
    }

    public bool Stop(string clientId)
    {
        PendingView? pending = null;
        ActiveView? active = null;
        bool releasePending = false;
        bool answering = false;
        lock (_gate)
        {
            if (_pending?.ClientId == clientId)
            {
                pending = _pending;
                _pending = null;
                releasePending = true;
            }
            if (_answering?.ClientId == clientId)
            {
                _answering.StopRequested = true;
                answering = true;
            }
            if (_active?.ClientId == clientId)
            {
                active = _active;
                active.ClaimStop();
            }
        }
        if (active is not null) StopActiveView(active);
        if (releasePending) pending!.Release();
        return releasePending || answering || active is not null;
    }

    public bool StopConnection(string clientId, WebSocket owner)
    {
        PendingView? pending = null;
        ActiveView? active = null;
        bool releasePending = false;
        bool answering = false;
        lock (_gate)
        {
            if (_pending?.ClientId == clientId && ReferenceEquals(_pending.Owner, owner))
            {
                pending = _pending;
                _pending = null;
                releasePending = true;
            }
            if (_answering?.ClientId == clientId && ReferenceEquals(_answering.Owner, owner))
            {
                _answering.StopRequested = true;
                answering = true;
            }
            if (_active?.ClientId == clientId && _active.IsOwnedBy(owner))
            {
                active = _active;
                active.ClaimStop();
            }
        }
        if (active is not null) StopActiveView(active);
        if (releasePending) pending!.Release();
        return releasePending || answering || active is not null;
    }

    public ScreenViewStoppedSession? StopActive()
    {
        ActiveView? active;
        lock (_gate)
        {
            active = _active is not null && _active.TryClaimHostStop() ? _active : null;
        }
        if (active is null) return null;
        StopActiveView(active);
        return new(active.ClientId, active.OperationId);
    }

    public ScreenViewOperationResult SetSource(string clientId, string displayId)
    {
        if (!CanStart(clientId))
            return new(false, "permission-denied", "Screen viewing is disabled for this device.");
        ScreenViewSourcesResult discovery = DiscoverSources(clientId);
        if (!discovery.Succeeded)
            return new(false, discovery.Code, discovery.Message);
        ScreenViewSource? source = discovery.Sources.FirstOrDefault(source => string.Equals(source.Id, displayId, StringComparison.Ordinal));
        if (source is null)
            return new(false, "display-unavailable", "The selected display is no longer available.");
        VirtualDesktopBounds virtualDesktop = VirtualDesktopBounds.From(discovery.Sources);

        lock (_gate)
        {
            ActiveView? active = _active?.ClientId == clientId ? _active : null;
            if (active is null || active.IsStopping)
                return new(false, "not-viewing", "Start screen viewing before switching displays.");
            ReleaseHeldButtonsLocked(active);
            active.SetSource(source, virtualDesktop);
        }
        return new(true, "accepted", "The mirrored display was changed.");
    }

    public async Task<ScreenViewScreenshotResult> CaptureScreenshotAsync(
        string clientId,
        string screenOperationId,
        string displayId,
        CancellationToken cancellationToken,
        DateTimeOffset? capturedAt = null)
    {
        if (!_statusFactory.CanViewScreen(clientId) || !_statusFactory.CanTransferFiles(clientId))
            return new(false, "permission-denied", "Screen viewing and file transfer must both be allowed for this device.");

        ActiveView? active;
        ActiveDisplay display;
        ScreenViewCaptureLifetime screenLifetime;
        CancellationTokenSource captureLifetime;
        lock (_gate)
        {
            active = _active?.ClientId == clientId &&
                _active.OperationId == screenOperationId &&
                string.Equals(_active.DisplayId, displayId, StringComparison.Ordinal)
                ? _active
                : null;
            if (active is null || !active.CanUseLiveDisplay)
                return new(false, "screen-session-stale", "The requested PC display is no longer the active Screen View.");
            display = active.Display;
            screenLifetime = active.ScreenshotLifetime;
#pragma warning disable CA2000 // The method owns the linked source through the using declaration below.
            captureLifetime = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken, screenLifetime.View, screenLifetime.Display);
#pragma warning restore CA2000
        }

        using var lifetime = captureLifetime;
        ScreenViewScreenshot screenshot;
        try
        {
            screenshot = await Task.Run(
                () => _capture.CaptureScreenshot(display.Source.Id, lifetime.Token),
                lifetime.Token).ConfigureAwait(false);
        }
        catch (OperationCanceledException)
        {
            return screenLifetime.IsCancellationRequested
                ? new(false, "screen-session-stale", "The active Screen View changed before the screenshot was ready.")
                : new(false, "canceled", "Screenshot capture canceled.");
        }
        catch (ScreenViewCaptureException ex)
        {
            return new(false, ex.Code, ex.Message);
        }
        catch (Exception ex) when (ex is ExternalException or IOException or InvalidOperationException or NotSupportedException or Win32Exception or ArgumentException)
        {
            return new(false, "screenshot-failed", "Windows could not capture the selected display.");
        }

        bool stillAuthorized;
        lock (_gate)
        {
            ActiveDisplay currentDisplay = active.Display;
            stillAuthorized = ReferenceEquals(_active, active) &&
                !lifetime.IsCancellationRequested &&
                active.CanUseLiveDisplay &&
                currentDisplay.Revision == display.Revision &&
                currentDisplay.Source == display.Source &&
                screenshot.Width == display.Source.Width &&
                screenshot.Height == display.Source.Height &&
                _statusFactory.CanViewScreen(clientId) &&
                _statusFactory.CanTransferFiles(clientId);
        }
        if (!stillAuthorized)
        {
            await screenshot.DisposeAsync().ConfigureAwait(false);
            return new(false, "screen-session-stale", "The active Screen View changed before the screenshot was ready.");
        }

        return new(
            true,
            "accepted",
            "Screenshot ready to transfer.",
            CreateScreenshotFileName(display.Source.Label, capturedAt ?? DateTimeOffset.Now),
            screenshot,
            screenLifetime);
    }

    public void ReportQuality(string clientId, string operationId, ScreenViewReceiverQuality quality)
    {
        ActiveView? active;
        ScreenViewQualityProfile previous;
        lock (_gate)
        {
            active = _active?.ClientId == clientId && _active.OperationId == operationId ? _active : null;
            if (active is null) return;
            ScreenViewDevelopmentTrace.Report(_appLog, quality);
            previous = active.Quality;
            if (!active.ReportReceiverQuality(quality)) return;
            active.RequestKeyFrame();
        }
        ScreenViewDevelopmentTrace.QualityChanged(_appLog, previous, active.Quality);
    }

    public ScreenPointerDispatchResult DispatchPointer(
        string clientId,
        ValidatedInputCommand command,
        bool allowHostApplicationControl)
    {
        if (_inputDispatcher is null)
            return new(false, "VAIR-SCREEN-POINTER-UNAVAILABLE", "Direct mouse control is unavailable on this PC.");
        if (!_statusFactory.CanViewScreen(clientId) || !_statusFactory.CanUseRemoteInput(clientId))
            return new(false, "VAIR-INPUT-DENIED", "Pointer and keyboard control is disabled for this device on the PC.");

        lock (_gate)
        {
            ActiveView? active = _active?.ClientId == clientId ? _active : null;
            if (active is null || !active.CanUseLiveDisplay)
                return new(false, "VAIR-SCREEN-NOT-VIEWING", "Start screen viewing before using direct mouse control.");
            if (!string.Equals(active.DisplayId, command.DisplayId, StringComparison.Ordinal))
                return new(false, "VAIR-SCREEN-STALE-DISPLAY", "The direct mouse command targeted a display that is no longer selected.");

            ScreenPointerPosition position = MapPointer(active.Source, active.VirtualDesktop, command.X, command.Y);
            try
            {
                _ = _powerController?.DismissBlackoutIfActive();
                if (!_inputDispatcher.DispatchScreenPointer(
                    command,
                    position.DesktopX,
                    position.DesktopY,
                    position.AbsoluteX,
                    position.AbsoluteY,
                    allowHostApplicationControl,
                    out var outcome))
                {
                    return new(false, "VAIR-INPUT-UNSUPPORTED", "Unsupported direct mouse command.");
                }

                if (outcome == InputDispatchOutcome.Failed)
                    return new(false, "VAIR-INPUT-DISPATCH-FAILED", "Windows did not complete this direct mouse action.");

                if (outcome == InputDispatchOutcome.Executed && command.Kind == InputCommandKind.ScreenPointerButton)
                {
                    if (string.Equals(command.Action, "down", StringComparison.Ordinal)) active.Hold(command.Button!);
                    else active.Release(command.Button!);
                }

                return new(true, "accepted", "The direct mouse command was accepted.");
            }
            catch (Exception ex) when (ex is not OperationCanceledException and not ObjectDisposedException)
            {
                InputDispatchDiagnostics.Write(command.Type, ex);
                ReleaseHeldButtonsLocked(active);
                return new(false, ex is InputDispatchException ? "VAIR-INPUT-NATIVE-SEND-FAILED" : "VAIR-INPUT-DISPATCH-FAILED", "Windows did not accept this direct mouse action. Try again.");
            }
        }
    }

    private async Task RunActiveAsync(ActiveView active)
    {
        bool activityStarted = false;
        Task? audioRunner = null;
        active.AttachPeer(active.Peer);
        try
        {
            CancellationToken stop = active.Stop.Token;
            await active.Peer.Connected.WaitAsync(SignalingLifetime, stop).ConfigureAwait(false);
            stop.ThrowIfCancellationRequested();
            if (active.IsStopping || !CanStart(active.ClientId)) return;
            ScreenViewDevelopmentTrace.NegotiationEvent(_appLog, "trace_peer_ready");
            activityStarted = true;
            NotifyActivityChanged(true, active.ClientId, active.OperationId);
            active.ObserveAudioTrackLoss(active.Peer);
            audioRunner = Task.Run(() => RunAudioAsync(active, stop), stop);
            await SendFramesAsync(active, stop).ConfigureAwait(false);
        }
        catch (Exception ex) when (ex is OperationCanceledException or TimeoutException or ScreenViewWebRtcException or ObjectDisposedException)
        {
        }
        finally
        {
            StopActiveView(active);
            if (audioRunner is not null)
            {
                try { await Task.WhenAll(audioRunner, active.AudioTrackStopCallbacks).ConfigureAwait(false); }
                catch (OperationCanceledException) when (active.Stop.IsCancellationRequested) { }
                catch (Exception ex) when (ex is not OutOfMemoryException)
                {
                    _appLog.Write(new AppLogEntry("screen_view", "windows_host", Action: "audio_cleanup_failed", Outcome: "failed", Code: ex.GetType().Name));
                }
            }
            active.DetachPeer(active.Peer);
            try { _capture.EndCapture(); }
            catch (Exception ex) when (ex is not OutOfMemoryException)
            {
                _appLog.Write(new AppLogEntry("screen_view", "windows_host", Action: "capture_cleanup_failed", Outcome: "failed", Code: ex.GetType().Name));
            }
            // Publish retirement before a later session can publish its own active status.
            if (activityStarted)
                NotifyActivityChanged(false, active.ClientId, active.OperationId);
            lock (_gate)
            {
                if (ReferenceEquals(_active, active)) _active = null;
            }
            try { active.Dispose(); }
            catch (Exception ex) when (ex is not OutOfMemoryException)
            {
                _appLog.Write(new AppLogEntry("screen_view", "windows_host", Action: "peer_cleanup_failed", Outcome: "failed", Code: ex.GetType().Name));
            }
            finally { active.Stopped.TrySetResult(); }
        }
    }

    private async Task RunAudioAsync(ActiveView active, CancellationToken cancellationToken)
    {
        try
        {
            await using IScreenViewSystemAudioCapture capture = _audioFactory.Create();
            using var linked = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken, active.AudioStop.Token);
            try
            {
                await capture.RunAsync(
                    (packet, timestamp) => active.Peer.TrySendOpus(packet, timestamp),
                    active.PublishAudioAvailability,
                    () => active.SoundQuality,
                    linked.Token).ConfigureAwait(false);
            }
            catch (OperationCanceledException) when (active.AudioStop.IsCancellationRequested && !cancellationToken.IsCancellationRequested)
            {
                active.PublishAudioAvailability(new(
                    false,
                    "audio-unavailable",
                    "PC sound stopped. Video is still available."));
            }
        }
        catch (Exception exception) when (exception is not OutOfMemoryException && !cancellationToken.IsCancellationRequested)
        {
            _appLog.Write(new AppLogEntry("screen_view", "windows_host", Action: "audio_failed", Outcome: "failed", Code: exception.GetType().Name));
            active.PublishAudioAvailability(new(
                false,
                "audio-unavailable",
                "PC sound is unavailable. Video is still available."));
        }
    }

    private void NotifyActivityChanged(bool isActive, string clientId, string operationId)
    {
        var eventArgs = new ScreenViewActivityChangedEventArgs(isActive, clientId, operationId);
        foreach (EventHandler<ScreenViewActivityChangedEventArgs> subscriber in
            ActivityChanged?.GetInvocationList().Cast<EventHandler<ScreenViewActivityChangedEventArgs>>() ?? [])
        {
            try
            {
                subscriber(this, eventArgs);
            }
            catch (Exception ex) when (ex is not OutOfMemoryException)
            {
                _appLog.Write(new AppLogEntry(
                    "screen_view",
                    "windows_host",
                    Action: "activity_observer_failed",
                    Outcome: "failed",
                    Code: ex.GetType().Name));
            }
        }
    }

    private void StopActiveView(ActiveView active)
    {
        active.RequestStop();
        ReleaseHeldButtons(active);
    }

    private void ReleaseHeldButtons(ActiveView active)
    {
        lock (_gate) ReleaseHeldButtonsLocked(active);
    }

    private void ReleaseHeldButtonsLocked(ActiveView active)
    {
        if (!active.TakeHeldButtons() || _inputDispatcher is null) return;
        try { _inputDispatcher.ReleaseMouseButtons(); }
        catch (Exception ex) when (ex is not OperationCanceledException and not ObjectDisposedException)
        {
            InputDispatchDiagnostics.Write("screen.pointer.cleanup", ex);
        }
    }

    internal static ScreenPointerPosition MapPointer(
        ScreenViewSource source,
        VirtualDesktopBounds virtualDesktop,
        double normalizedX,
        double normalizedY)
    {
        int sourceX = (int)Math.Round(Math.Clamp(normalizedX, 0, 1) * Math.Max(0, source.Width - 1), MidpointRounding.AwayFromZero);
        int sourceY = (int)Math.Round(Math.Clamp(normalizedY, 0, 1) * Math.Max(0, source.Height - 1), MidpointRounding.AwayFromZero);
        int desktopX = source.DesktopLeft + sourceX;
        int desktopY = source.DesktopTop + sourceY;
        int absoluteX = NormalizeAbsolute(desktopX, virtualDesktop.Left, virtualDesktop.Width);
        int absoluteY = NormalizeAbsolute(desktopY, virtualDesktop.Top, virtualDesktop.Height);
        return new(desktopX, desktopY, absoluteX, absoluteY);
    }

    private static int NormalizeAbsolute(int coordinate, int origin, int extent) =>
        extent <= 1
            ? 0
            : (int)Math.Round((double)(coordinate - origin) * ushort.MaxValue / (extent - 1), MidpointRounding.AwayFromZero);

    internal static string CreateScreenshotFileName(string displayLabel, DateTimeOffset capturedAt)
    {
        char[] invalid = Path.GetInvalidFileNameChars();
        string safeLabel = string.Concat(displayLabel.Select(character => invalid.Contains(character) ? '-' : character));
        safeLabel = string.IsNullOrWhiteSpace(safeLabel) ? "Display" : safeLabel.Trim();
        return $"Voltura Air - {safeLabel} - {capturedAt:yyyy-MM-dd HH-mm-ss}.png";
    }

    private async Task SendFramesAsync(ActiveView active, CancellationToken cancellationToken)
    {
        var cursorDelivery = new ScreenViewCursorDelivery();
        (long Started, long Revision, ScreenViewCaptureException Failure)? recovery = null;
        bool refreshRecoverySource = false;
        bool originalNeedsKeyFrame = false;
        long lastCaptureRevision = -1;
        while (!active.IsStopping && !cancellationToken.IsCancellationRequested)
        {
            ActiveDisplay selection = active.Display;
            string displayId = selection.Source.Id;
            if (recovery is { } obsolete && obsolete.Revision != selection.Revision)
            {
                recovery = null;
                refreshRecoverySource = false;
            }
            if (recovery is { } current && TimeProvider.System.GetElapsedTime(current.Started) >= TimeSpan.FromSeconds(10))
            {
                if (active.IsStopping || cancellationToken.IsCancellationRequested) return;
                if (active.Display.Revision != selection.Revision) continue;
                active.Peer.TrySendEvent(ScreenViewRecordEncoder.EncodeStatus(current.Failure.Code, current.Failure.Message));
                return;
            }
            try
            {
                if (refreshRecoverySource)
                {
                    IReadOnlyList<ScreenViewSource> sources = _capture.GetSources();
                    ScreenViewSource? source = sources.FirstOrDefault(source => source.Id == displayId);
                    if (source is null)
                        throw new ScreenViewCaptureException("display-unavailable", "The selected display is no longer available.") { CanRetryCapture = true };
                    lock (_gate)
                    {
                        if (!ReferenceEquals(_active, active) || cancellationToken.IsCancellationRequested) return;
                        if (active.Display.Revision != selection.Revision) continue;
                        VirtualDesktopBounds bounds = VirtualDesktopBounds.From(sources);
                        ScreenViewSource previous = selection.Source;
                        if (bounds != selection.Bounds ||
                            source.DesktopLeft != previous.DesktopLeft || source.DesktopTop != previous.DesktopTop ||
                            source.Width != previous.Width || source.Height != previous.Height ||
                            source.Rotation != previous.Rotation)
                        {
                            ReleaseHeldButtonsLocked(active);
                        }
                        active.RefreshSource(source, bounds);
                    }
                    refreshRecoverySource = false;
                }
                bool sourceChanged = selection.Revision != lastCaptureRevision;
                if (sourceChanged && lastCaptureRevision >= 0)
                    _capture.EndCapture();
                int receiverBitrate = active.Peer.TakeReceiverBitrate();
                if (receiverBitrate > 0 && active.ReportReceiverBitrate(receiverBitrate))
                    active.RequestKeyFrame();
                ScreenViewQualityProfile quality = active.Quality;
                bool forceKeyFrame = active.TakeForceKeyFrame() || sourceChanged;
                lastCaptureRevision = selection.Revision;
                using ScreenViewEncodedFrame? frame = await _capture.CaptureVideoAsync(
                    displayId,
                    quality.CaptureProfile,
                    quality.TargetBitrate,
                    forceKeyFrame,
                    cancellationToken).ConfigureAwait(false);
                if (active.IsStopping || cancellationToken.IsCancellationRequested) return;
                if (active.Display.Revision != selection.Revision) continue;
                RenewalFrameResult renewalResult = RenewalFrameResult.UseOriginal;
                if (active.Renewal is { } renewal)
                {
                    if (frame is { IsKeyFrame: true, Bytes.Length: > 0 })
                    {
                        renewalResult = TrySendRenewalKeyFrame(active, renewal, selection.Revision, frame, cancellationToken);
                    }
                    if (renewalResult != RenewalFrameResult.Promoted && renewal.NeedsKeyFrame)
                        active.RequestKeyFrame();
                }
                if (active.IsStopping || cancellationToken.IsCancellationRequested) return;
                if (renewalResult == RenewalFrameResult.Abandoned)
                {
                    originalNeedsKeyFrame = true;
                    continue;
                }
                if (active.Display.Revision != selection.Revision) continue;
                active.RetryReplacementConfirmation();
                active.RetryAudioAvailability();
                cursorDelivery.Publish(active.Peer, displayId, frame?.Cursor);
                if (frame is { Bytes.Length: > 0 })
                {
                    if ((recovery is not null || originalNeedsKeyFrame) && !frame.IsKeyFrame)
                    {
                        active.RequestKeyFrame();
                        continue;
                    }
                    ScreenViewDevelopmentTrace.FirstEncoded(_appLog);
                    ScreenViewDevelopmentTrace.Stage("send");
                    bool accepted = renewalResult == RenewalFrameResult.Promoted ||
                        active.Peer.TrySendH264(frame.Bytes, frame.FramesPerSecond);
                    ScreenViewDevelopmentTrace.Sent(accepted);
                    if (accepted)
                    {
                        active.ReportFrameSent(frame.Bytes.Length);
                        recovery = null;
                        originalNeedsKeyFrame = false;
                    }
                    else
                    {
                        // The encoder can ignore a keyframe request for one frame. The
                        // viewer cannot decode a picture that references the rejected send.
                        originalNeedsKeyFrame = true;
                        active.RequestKeyFrame();
                        active.ReportBackpressure();
                    }
                }
                else if (recovery is null && !originalNeedsKeyFrame)
                {
                    active.ReportVideoIdle();
                }
            }
            catch (ScreenViewCaptureException ex)
            {
                if (cancellationToken.IsCancellationRequested) return;
                if (active.Display.Revision != selection.Revision) continue;
                if (ex.CanRetryCapture)
                {
                    recovery = (recovery?.Started ?? TimeProvider.System.GetTimestamp(), selection.Revision, ex);
                    refreshRecoverySource = true;
                    _capture.EndCapture();
                    active.RequestKeyFrame();
                    await Task.Delay(TimeSpan.FromMilliseconds(250), cancellationToken).ConfigureAwait(false);
                    continue;
                }
                if ((string.Equals(ex.Code, "encoder-unavailable", StringComparison.Ordinal) ||
                    string.Equals(ex.Code, "encoder-failed", StringComparison.Ordinal)) &&
                    active.ReportProfileUnsupported())
                {
                    active.RequestKeyFrame();
                    continue;
                }
                active.Peer.TrySendEvent(ScreenViewRecordEncoder.EncodeStatus(ex.Code, ex.Message));
                return;
            }
        }
    }

    private RenewalFrameResult TrySendRenewalKeyFrame(
        ActiveView active, PendingView pending, long displayRevision, ScreenViewEncodedFrame frame, CancellationToken cancellationToken)
    {
        IScreenViewWebRtcPeer candidate;
        lock (_gate)
        {
            if (!IsCurrentCandidate()) return RenewalFrameResult.UseOriginal;
            candidate = pending.Peer;
            if (candidate.TransportStopped)
            {
                RetireCandidate();
                return RenewalFrameResult.UseOriginal;
            }
        }

        // A native send cannot hold the coordinator lock used by input and control.
        try
        {
            if (!candidate.TrySendH264(frame.Bytes, frame.FramesPerSecond)) return RenewalFrameResult.UseOriginal;
        }
        catch (Exception ex) when (ex is ScreenViewWebRtcException or ObjectDisposedException)
        {
            lock (_gate)
            {
                if (ReferenceEquals(active.Renewal, pending))
                {
                    RetireCandidate();
                }
            }
            return RenewalFrameResult.UseOriginal;
        }

        lock (_gate)
        {
            if (!IsCurrentCandidate()) return RenewalFrameResult.Abandoned;
            if (candidate.TransportStopped)
            {
                RetireCandidate();
                return RenewalFrameResult.Abandoned;
            }
            if (pending.ConfirmPicture && !pending.PictureReady)
            {
                // Send the same encoded keyframe on both routes. A slow or broken
                // decoder must not retire the original video, cursor or sound.
                pending.MarkProbeSent();
                return RenewalFrameResult.UseOriginal;
            }
            IScreenViewWebRtcPeer retired = active.ReplacePeer(candidate);
            active.ConfirmReplacement = pending.ConfirmPicture;
            active.Trickle?.Retire();
            active.Trickle = pending.Trickle;
            pending.Trickle = null;
            pending.DetachPeer();
            active.Renewal = null;
            pending.Handover.TrySetResult(retired);
        }
        active.ObserveAudioTrackLoss(candidate);
        return RenewalFrameResult.Promoted;

        bool IsCurrentCandidate() =>
            ReferenceEquals(_active, active) && ReferenceEquals(active.Renewal, pending) &&
            ReferenceEquals(_answering, pending) && active.Display.Revision == displayRevision &&
            !pending.StopRequested && !active.IsStopping && !cancellationToken.IsCancellationRequested;

        void RetireCandidate()
        {
            active.Renewal = null;
            pending.Handover.TrySetResult(null);
        }
    }

    private enum RenewalFrameResult { UseOriginal, Promoted, Abandoned }

    private bool CanStart(string clientId) => Volatile.Read(ref _disposed) == 0 && _statusFactory.CanViewScreen(clientId);

    private ScreenViewSourcesResult DiscoverSources(string clientId)
    {
        if (!CanStart(clientId))
            return new(false, "permission-denied", "Screen viewing is disabled for this device.", []);

        try
        {
            IReadOnlyList<ScreenViewSource> sources = _capture.GetSources();
            return new(
                true,
                "accepted",
                sources.Count > 0 ? "Displays are available." : "No displays are available.",
                sources);
        }
        catch (ScreenViewCaptureException ex)
        {
            return new(false, ex.Code, ex.Message, []);
        }
    }

    private PendingView? TakeExpiredPending(DateTimeOffset now)
    {
        if (_pending is null || _pending.ExpiresAt > now) return null;
        PendingView expired = _pending;
        _pending = null;
        return expired;
    }

    private void RemovePending(PendingView pending)
    {
        lock (_gate) if (ReferenceEquals(_pending, pending)) _pending = null;
    }

    private void RemoveAnswering(PendingView pending)
    {
        lock (_gate) if (ReferenceEquals(_answering, pending)) _answering = null;
    }

    private async Task ExpirePendingAsync(PendingView pending)
    {
        CancellationToken expiry = pending.ExpiryCancellation.Token;
        TimeSpan remaining = SignalingLifetime;
        try
        {
            while (true)
            {
                await Task.Delay(remaining, expiry).ConfigureAwait(false);
                lock (_gate)
                {
                    if (!ReferenceEquals(_pending, pending)) return;
                    remaining = pending.ExpiresAt - DateTimeOffset.UtcNow;
                    if (remaining <= TimeSpan.Zero) _pending = null;
                }
                if (remaining > TimeSpan.Zero) continue;
                pending.Release();
                return;
            }
        }
        catch (OperationCanceledException) when (expiry.IsCancellationRequested)
        {
            return;
        }
    }

    private void OnPairingRevoked(object? sender, PairingRevokedEventArgs e)
    {
        if (e.ClientId is null) StopAll(); else Stop(e.ClientId);
    }

    private void OnPermissionsChanged(object? sender, EventArgs e) => StopUnauthorized();
    private void OnDeveloperSettingsChanged(object? sender, EventArgs e) => StopUnauthorized();
    private void OnSoundQualityChanged(object? sender, EventArgs e)
    {
        ActiveView? active;
        lock (_gate) active = _active;
        active?.SetSoundQuality(_pairingManager.GetDeviceScreenSoundQuality(active.ClientId));
    }

    private void StopUnauthorized()
    {
        string? clientId;
        ActiveView? active;
        lock (_gate)
        {
            clientId = _active?.ClientId ?? _pending?.ClientId ?? _answering?.ClientId;
            active = _active;
        }
        if (clientId is not null && !CanStart(clientId)) Stop(clientId);
        else if (active is not null && !_statusFactory.CanUseRemoteInput(active.ClientId)) ReleaseHeldButtons(active);
    }

    private void StopAll()
    {
        string[] clientIds;
        lock (_gate)
        {
            clientIds = [.. new[] { _active?.ClientId, _pending?.ClientId, _answering?.ClientId }.OfType<string>().Distinct()];
        }
        foreach (string clientId in clientIds) Stop(clientId);
    }

    public async ValueTask DisposeAsync()
    {
        if (Interlocked.Exchange(ref _disposed, 1) != 0) return;
        _pairingManager.PairingRevoked -= OnPairingRevoked;
        _pairingManager.PermissionsChanged -= OnPermissionsChanged;
        _pairingManager.DeviceProfileChanged -= OnSoundQualityChanged;
        AppPermissionSettings.Changed -= OnPermissionsChanged;
        AppDeveloperSettings.Changed -= OnDeveloperSettingsChanged;
        AppScreenViewSettings.SoundQualityChanged -= OnSoundQualityChanged;
        ActiveView? active;
        PendingView? answering;
        lock (_gate)
        {
            active = _active;
            answering = _answering;
        }
        StopAll();
        if (active?.Runner is not null)
        {
            try
            {
                await active.Runner.WaitAsync(TimeSpan.FromSeconds(3)).ConfigureAwait(false);
            }
            catch (TimeoutException)
            {
                _capture.EndCapture();
                active.Dispose();
                _ = ObserveLateCleanupAsync(active.Runner);
            }
            catch (OperationCanceledException)
            {
            }
        }
        if (answering is not null)
        {
            try
            {
                await answering.AnswerCompletion.WaitAsync(TimeSpan.FromSeconds(3)).ConfigureAwait(false);
            }
            catch (TimeoutException)
            {
                // Answer processing still owns the native peer until it leaves ApplyAnswer.
                _ = ObserveLateCleanupAsync(answering.AnswerCompletion);
            }
            catch (OperationCanceledException)
            {
            }
        }
        _capture.EndCapture();
    }

    private static async Task ObserveLateCleanupAsync(Task cleanup)
    {
        try { await cleanup.ConfigureAwait(false); }
        catch (Exception ex) when (ex is not OutOfMemoryException) { }
    }

    private static string HashSdp(string sdp) => ScreenViewHostIdentity.Base64Url(SHA256.HashData(Encoding.UTF8.GetBytes(sdp)));
    private static ScreenViewStartResult Failure(string code, string message) => new(false, code, message);

    private sealed class PendingView(
        string clientId,
        string operationId,
        ScreenViewSource source,
        VirtualDesktopBounds virtualDesktop,
        DateTimeOffset expiresAt,
        IScreenViewWebRtcPeer peer,
        DirectScreenQualityMode directQuality,
        int? maximumBitrate,
        ActiveView? renewalTarget,
        WebSocket? owner,
        CloudMediaMode mode,
        bool confirmPicture)
    {
        private readonly Lock _peerGate = new();
        private IScreenViewWebRtcPeer? _peer = peer;
        private bool _preparingOffer;
        private bool _releasing;
        public string ClientId { get; } = clientId;
        public string OperationId { get; } = operationId;
        public ScreenViewSource Source { get; } = source;
        public string DisplayId => Source.Id;
        public VirtualDesktopBounds VirtualDesktop { get; } = virtualDesktop;
        public DateTimeOffset ExpiresAt { get; private set; } = expiresAt;
        public IScreenViewWebRtcPeer Peer => Volatile.Read(ref _peer) ?? throw new ObjectDisposedException(nameof(PendingView));
        public DirectScreenQualityMode DirectQuality { get; } = directQuality;
        public int? MaximumBitrate { get; } = maximumBitrate;
        public ActiveView? RenewalTarget { get; } = renewalTarget;
        public WebSocket? Owner { get; } = owner;
        public CloudMediaMode Mode { get; } = mode;
        public bool ConfirmPicture { get; } = confirmPicture;
        private long? _lastProbe;
        public bool PictureReady => _lastProbe is not null && Volatile.Read(ref _peer)?.ReplacementPictureReceived == true;
        public bool NeedsKeyFrame => !ConfirmPicture || PictureReady || _lastProbe is not { } last ||
            Environment.TickCount64 - last >= 750;
        public void MarkProbeSent() => _lastProbe = Environment.TickCount64;
        public TaskCompletionSource<IScreenViewWebRtcPeer?> Handover { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public string? OfferHash { get; private set; }
        private bool _stopRequested;
        public bool StopRequested
        {
            get => _stopRequested;
            set
            {
                _stopRequested = value;
                if (value) Trickle?.Retire();
            }
        }
        public RelayIceCandidateUpdates? Trickle { get; set; }
        public CancellationTokenSource ExpiryCancellation { get; } = new();
        public Task? ExpiryTask { get; set; }
        private readonly TaskCompletionSource _answerCompletion = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public Task AnswerCompletion => _answerCompletion.Task;
        private int _expiryClosed;

        public async Task<string> CreateOfferAsync(CancellationToken cancellationToken)
        {
            IScreenViewWebRtcPeer preparingPeer;
            CancellationToken expiry;
            lock (_peerGate)
            {
                ObjectDisposedException.ThrowIf(_releasing, this);
                preparingPeer = Peer;
                expiry = ExpiryCancellation.Token;
                _preparingOffer = true;
            }

            try
            {
                using var lifetime = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken, expiry);
                lifetime.Token.ThrowIfCancellationRequested();
                return await preparingPeer.CreateOfferAsync(lifetime.Token).ConfigureAwait(false);
            }
            finally
            {
                IScreenViewWebRtcPeer? retired = null;
                lock (_peerGate)
                {
                    _preparingOffer = false;
                    if (_releasing) retired = Interlocked.Exchange(ref _peer, null);
                }
                retired?.Dispose();
            }
        }

        public void SetOffer(string offerHash, DateTimeOffset answerExpiresAt)
        {
            OfferHash = offerHash;
            ExpiresAt = answerExpiresAt;
        }
        public void CompleteAnswerProcessing() => _answerCompletion.TrySetResult();
        public void DetachPeer() { CloseExpiry(); Interlocked.Exchange(ref _peer, null); }
        public void Release()
        {
            Trickle?.Retire();
            IScreenViewWebRtcPeer? retired;
            lock (_peerGate)
            {
                if (_releasing) return;
                _releasing = true;
                retired = _preparingOffer ? null : Interlocked.Exchange(ref _peer, null);
            }
            CloseExpiry();
            retired?.Dispose();
        }
        private void CloseExpiry()
        {
            if (Interlocked.Exchange(ref _expiryClosed, 1) != 0) return;
            ExpiryCancellation.Cancel();
            ExpiryCancellation.Dispose();
        }
    }

    private sealed record ActiveDisplay(ScreenViewSource Source, VirtualDesktopBounds Bounds, long Revision);

    private sealed class ActiveView(
        string clientId,
        string operationId,
        ScreenViewSource source,
        VirtualDesktopBounds virtualDesktop,
        IScreenViewWebRtcPeer peer,
        DirectScreenQualityMode directQuality,
        int? maximumBitrate,
        ScreenViewSoundQuality soundQuality,
        WebSocket? owner) : IDisposable
    {
        private ActiveDisplay _display = new(source, virtualDesktop, 0);
        private CancellationTokenSource _displayLifetime = new();
        private readonly HashSet<string> _heldButtons = new(StringComparer.Ordinal);
        private readonly ScreenViewQualityController _quality = new(
            source,
            directQuality,
            maximumBitrate,
            ScreenViewSystemAudioCapture.TransportAllowance);
        private readonly Lock _stopGate = new();
        private int _forceKeyFrame = 1;
        private int _soundQuality = (int)soundQuality;
        private int _released;
        private bool _stopClaimed;
        private bool _hostStopClaimed;
#pragma warning disable CA2213 // WebSocketTransport owns the control socket. The view only tracks its identity.
        private WebSocket? _owner = owner;
#pragma warning restore CA2213
        public string ClientId { get; } = clientId;
        public string OperationId { get; } = operationId;
        public ActiveDisplay Display => Volatile.Read(ref _display);
        public ScreenViewSource Source => Display.Source;
        public string DisplayId => Source.Id;
        public VirtualDesktopBounds VirtualDesktop => Display.Bounds;
        public ScreenViewQualityProfile Quality => _quality.Current;
        private IScreenViewWebRtcPeer _peer = peer;
        private static readonly byte[] AudioTrackUnavailable = ScreenViewRecordEncoder.EncodeAudioAvailability(
            false, "audio-unavailable", "PC sound stopped. Video is still available.");
        private readonly Lock _audioAvailabilityGate = new();
        private byte[]? _latestAudioAvailability;
        private byte[]? _sentAudioAvailability;
        private IScreenViewWebRtcPeer? _audioAvailabilityPeer;
        public IScreenViewWebRtcPeer Peer => Volatile.Read(ref _peer);
        public bool CanUseLiveDisplay
        {
            get
            {
                IScreenViewWebRtcPeer current = Peer;
                return !IsStopping && !current.TransportStopped && current.Connected.IsCompletedSuccessfully;
            }
        }
        public int? MaximumBitrate { get; } = maximumBitrate;
        public DirectScreenQualityMode DirectQuality { get; } = directQuality;
        public volatile PendingView? Renewal;
        private static readonly byte[] ReplacementConfirmed = [9];
        public bool ConfirmReplacement { get; set; }
        public void RetryReplacementConfirmation()
        {
            if (ConfirmReplacement && Peer.TrySendEvent(ReplacementConfirmed)) ConfirmReplacement = false;
        }
        public RelayIceCandidateUpdates? Trickle { get; set; }
        public TaskCompletionSource Stopped { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public bool IsOwnedBy(WebSocket ownerSocket) => ReferenceEquals(Volatile.Read(ref _owner), ownerSocket);
        public void SetOwner(WebSocket? ownerSocket)
        {
            if (ReferenceEquals(Interlocked.Exchange(ref _owner, ownerSocket), ownerSocket)) return;
            Trickle?.Retire();
            Trickle = null;
        }
        public void AttachPeer(IScreenViewWebRtcPeer value)
        {
            value.Stopped += OnPeerStopped;
            value.AudioStopped += OnAudioStopped;
            value.KeyFrameRequested += OnKeyFrameRequested;
            if (value.TransportStopped) OnPeerStopped(value, EventArgs.Empty);
        }
        public void DetachPeer(IScreenViewWebRtcPeer value)
        {
            value.Stopped -= OnPeerStopped;
            value.AudioStopped -= OnAudioStopped;
            value.KeyFrameRequested -= OnKeyFrameRequested;
        }
        public IScreenViewWebRtcPeer ReplacePeer(IScreenViewWebRtcPeer value)
        {
            lock (_stopGate)
            {
                IScreenViewWebRtcPeer previous = Peer;
                Volatile.Write(ref _peer, value);
                DetachPeer(previous);
                AttachPeer(value);
                return previous;
            }
        }
        public CancellationTokenSource Stop { get; } = new();
        public CancellationTokenSource AudioStop { get; } = new();
        public Task AudioTrackStopCallbacks { get; private set; } = Task.CompletedTask;
        public bool IsStopping => Volatile.Read(ref _stopClaimed);
        public ScreenViewCaptureLifetime ScreenshotLifetime => new(Stop.Token, _displayLifetime.Token);
        public Task? Runner { get; set; }
        public ScreenViewSoundQuality SoundQuality =>
            (ScreenViewSoundQuality)Volatile.Read(ref _soundQuality);
        public void SetSoundQuality(ScreenViewSoundQuality value) =>
            Interlocked.Exchange(ref _soundQuality, (int)value);
        public void PublishAudioAvailability(ScreenViewAudioAvailability availability)
        {
            lock (_audioAvailabilityGate)
            {
                _latestAudioAvailability = ScreenViewRecordEncoder.EncodeAudioAvailability(
                    availability.Available, availability.Code, availability.Message);
                RetryAudioAvailabilityCore();
            }
        }
        public void RetryAudioAvailability()
        {
            lock (_audioAvailabilityGate) RetryAudioAvailabilityCore();
        }
        private void RetryAudioAvailabilityCore()
        {
            IScreenViewWebRtcPeer current = Peer;
            byte[]? record = current.AudioTrackStopped || AudioStop.IsCancellationRequested
                ? AudioTrackUnavailable
                : _latestAudioAvailability;
            if (record is not null &&
                (!ReferenceEquals(_audioAvailabilityPeer, current) || !ReferenceEquals(_sentAudioAvailability, record)) &&
                current.TrySendEvent(record))
            {
                _audioAvailabilityPeer = current;
                _sentAudioAvailability = record;
            }
        }
        public void ObserveAudioTrackLoss(IScreenViewWebRtcPeer current)
        {
            if (!current.AudioTrackStopped) return;
            lock (_stopGate)
            {
                if (_released == 0 && ReferenceEquals(current, Peer) && !AudioStop.IsCancellationRequested)
                    AudioTrackStopCallbacks = AudioStop.CancelAsync();
            }
        }
        public void SetSource(ScreenViewSource source, VirtualDesktopBounds virtualDesktop)
        {
            ActiveDisplay previous = Display;
            _quality.SetSource(source);
            Volatile.Write(ref _display, new(source, virtualDesktop, previous.Revision + 1));
            RenewDisplayLifetime();
        }
        public void RefreshSource(ScreenViewSource source, VirtualDesktopBounds virtualDesktop)
        {
            ActiveDisplay display = Display;
            ScreenViewSource previous = display.Source;
            if (source.Width != previous.Width || source.Height != previous.Height ||
                source.EffectiveDpiX != previous.EffectiveDpiX || source.EffectiveDpiY != previous.EffectiveDpiY)
            {
                _quality.SetSource(source);
            }
            if (source != previous || virtualDesktop != display.Bounds)
            {
                Volatile.Write(ref _display, new(source, virtualDesktop, display.Revision));
                RenewDisplayLifetime();
            }
        }
        private void RenewDisplayLifetime()
        {
            using CancellationTokenSource previous = _displayLifetime;
            _displayLifetime = new();
            previous.Cancel();
        }
        public void Hold(string button) => _heldButtons.Add(button);
        public void Release(string button) => _heldButtons.Remove(button);
        public bool TryClaimHostStop()
        {
            if (_hostStopClaimed) return false;
            _hostStopClaimed = true;
            ClaimStop();
            return true;
        }
        public void ClaimStop()
        {
            Volatile.Write(ref _stopClaimed, true);
            Trickle?.Retire();
        }
        public bool TakeHeldButtons()
        {
            bool held = _heldButtons.Count > 0;
            _heldButtons.Clear();
            return held;
        }
        public bool TakeForceKeyFrame() => Interlocked.Exchange(ref _forceKeyFrame, 0) != 0;
        public void RequestKeyFrame() => Interlocked.Exchange(ref _forceKeyFrame, 1);
        public void OnPeerStopped(object? sender, EventArgs e) { lock (_stopGate) if (ReferenceEquals(sender, Peer)) RequestStop(); }
        public void OnAudioStopped(object? sender, EventArgs e) { lock (_stopGate) if (ReferenceEquals(sender, Peer)) RequestAudioStop(); }
        public void OnKeyFrameRequested(object? sender, EventArgs e) { if (ReferenceEquals(sender, Peer)) RequestKeyFrame(); }
        public void ReportFrameSent(int bytes) => _quality.ReportFrameSent(bytes, DateTimeOffset.UtcNow);
        public void ReportVideoIdle()
        {
            _quality.ReportVideoIdle(DateTimeOffset.UtcNow);
            Peer.ObserveVideoIdle();
        }
        public bool ReportBackpressure() => _quality.ReportBackpressure(DateTimeOffset.UtcNow);
        public bool ReportReceiverBitrate(int bitrate) =>
            _quality.ReportReceiverBitrate(bitrate, DateTimeOffset.UtcNow);
        public bool ReportReceiverQuality(ScreenViewReceiverQuality quality) =>
            _quality.ReportReceiverQuality(quality, DateTimeOffset.UtcNow);
        public bool ReportProfileUnsupported() => _quality.ReportProfileUnsupported(DateTimeOffset.UtcNow);
        public void RequestStop()
        {
            ClaimStop();
            lock (_stopGate)
            {
                if (_released == 0) Stop.Cancel();
            }
        }
        private void RequestAudioStop()
        {
            lock (_stopGate)
            {
                if (_released == 0) AudioStop.Cancel();
            }
        }
        public void Dispose()
        {
            lock (_stopGate)
            {
                if (_released != 0) return;
                _released = 1;
                AudioStop.Cancel();
                AudioStop.Dispose();
                Stop.Dispose();
                _displayLifetime.Dispose();
            }
            _peer.Dispose();
        }
    }
}

internal readonly record struct ScreenPointerPosition(int DesktopX, int DesktopY, int AbsoluteX, int AbsoluteY);

internal sealed record VirtualDesktopBounds(int Left, int Top, int Width, int Height)
{
    public static VirtualDesktopBounds From(IReadOnlyList<ScreenViewSource> sources)
    {
        if (sources.Count == 0) return new(0, 0, 1, 1);
        int left = sources.Min(source => source.DesktopLeft);
        int top = sources.Min(source => source.DesktopTop);
        int right = sources.Max(source => source.DesktopLeft + source.Width);
        int bottom = sources.Max(source => source.DesktopTop + source.Height);
        return new(left, top, Math.Max(1, right - left), Math.Max(1, bottom - top));
    }
}

internal sealed class ScreenViewActivityChangedEventArgs(bool active, string clientId, string operationId) : EventArgs
{
    public bool Active { get; } = active;
    public string ClientId { get; } = clientId;
    public string OperationId { get; } = operationId;
}

internal sealed record ScreenViewStoppedSession(string ClientId, string OperationId);
