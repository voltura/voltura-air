using System.Runtime.InteropServices;
using System.Security.Cryptography;

namespace VolturaAir.Host;

internal interface IScreenViewWebRtcPeer : IDisposable
{
    event EventHandler? Stopped;
    event EventHandler? AudioStopped;
    event EventHandler? KeyFrameRequested;
    Task Connected { get; }
    bool TransportStopped => false;
    bool AudioTrackStopped => false;
    bool ReplacementPictureReceived => false;
    int TakeReceiverBitrate() => 0;
    Task<string> CreateOfferAsync(CancellationToken cancellationToken);
    void ApplyAnswer(string answerSdp);
    bool TryAddRemoteCandidate(string candidate, string mid) => false;
    void ObserveVideoIdle() { }
    bool TrySendH264(ReadOnlySpan<byte> accessUnit, int framesPerSecond);
    bool TrySendOpus(ReadOnlySpan<byte> packet, uint rtpTimestamp);
    bool TrySendEvent(byte[] eventBytes);
}

internal interface IScreenViewWebRtcPeerFactory
{
    IScreenViewWebRtcPeer Create();
    IScreenViewWebRtcPeer Create(ScreenViewPeerConfiguration? configuration) => Create();
}

internal sealed record ScreenViewPeerConfiguration(IReadOnlyList<string> IceServerUris, bool RelayOnly, string? DiscoveryUri = null)
{
    internal LateRelayCandidate? LateCandidate { get; init; }
    internal bool ConfirmReplacementPicture { get; init; }
    internal DateTimeOffset? TurnExpiresAt { get; init; }
}

internal readonly record struct ScreenViewVideoRtpTime(uint Timestamp, long? SentAt = null, double Remainder = 0)
{
    internal const uint ClockRate = 90_000;

    // While DXGI keeps returning an unchanged desktop, audio continues playing.
    // Bank elapsed video time without transmitting duplicate pictures. Leave
    // room for the minimum step if a present immediately follows this poll.
    public ScreenViewVideoRtpTime ForIdle(long now)
    {
        if (SentAt is not { } previous) return this;
        long frequency = TimeProvider.System.TimestampFrequency;
        long elapsed = now - previous;
        return elapsed >= frequency / 2 && elapsed <= frequency
            ? ForFrame(now - frequency / 4)
            : this;
    }

    public ScreenViewVideoRtpTime ForFrame(long now)
    {
        if (SentAt is not { } previous) return new(Timestamp, now);

        // A late frame is often followed by a short interval. Carry the minimum
        // step's advance into the next interval instead of drifting ahead of audio.
        const int minimumStep = (int)ClockRate / 60;
        double ticks = Math.Min(ClockRate, TimeProvider.System.GetElapsedTime(previous, now).TotalSeconds * ClockRate + Remainder);
        uint increment = (uint)Math.Max(minimumStep, Math.Round(ticks));
        return new(unchecked(Timestamp + increment), now, Math.Max(-minimumStep, ticks - increment));
    }
}

internal sealed class ScreenViewWebRtcPeerFactory : IScreenViewWebRtcPeerFactory
{
    public IScreenViewWebRtcPeer Create() => new ScreenViewWebRtcPeer();
    public IScreenViewWebRtcPeer Create(ScreenViewPeerConfiguration? configuration) => new ScreenViewWebRtcPeer(configuration);
}

internal sealed class IsolatedScreenViewWebRtcPeerFactory : IScreenViewWebRtcPeerFactory
{
    public IScreenViewWebRtcPeer Create() => new IsolatedScreenViewWebRtcPeer();

    private sealed class IsolatedScreenViewWebRtcPeer : IScreenViewWebRtcPeer
    {
        private readonly TaskCompletionSource _connected = new(TaskCreationOptions.RunContinuationsAsynchronously);
        private bool _disposed;
        public event EventHandler? Stopped;
        public event EventHandler? AudioStopped;
        public event EventHandler? KeyFrameRequested;
        public Task Connected => _connected.Task;
        public Task<string> CreateOfferAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            ObjectDisposedException.ThrowIf(_disposed, this);
            return Task.FromResult("v=0\r\no=voltura 1 1 IN IP4 127.0.0.1\r\ns=Voltura Air isolated screen test\r\nt=0 0\r\n");
        }
        public void ApplyAnswer(string answerSdp)
        {
            ObjectDisposedException.ThrowIf(_disposed, this);
            if (string.IsNullOrWhiteSpace(answerSdp)) throw new ScreenViewWebRtcException("The isolated answer was empty.");
            _connected.TrySetResult();
        }
        public bool TrySendH264(ReadOnlySpan<byte> accessUnit, int framesPerSecond) => !_disposed && accessUnit.Length > 0 && framesPerSecond > 0;
        public bool TrySendOpus(ReadOnlySpan<byte> packet, uint rtpTimestamp) => !_disposed && packet.Length > 0;
        public bool TrySendEvent(byte[] eventBytes) => !_disposed && eventBytes.Length > 0;
        public void Dispose()
        {
            if (_disposed) return;
            _disposed = true;
            _connected.TrySetCanceled();
            _ = Stopped;
            _ = AudioStopped;
            _ = KeyFrameRequested;
        }
    }
}

internal sealed class ScreenViewWebRtcPeer : IScreenViewWebRtcPeer
{
    internal const int MaximumEventBytes = 64 * 1024;
    private const int H264PayloadType = 102;
    private const int OpusPayloadType = 111;
    internal const string H264FormatParameters = "profile-level-id=42e034;packetization-mode=1;level-asymmetry-allowed=1";
    private const uint OpusClockRate = 48_000;
    // Keep a large recovery picture available until the browser's first NACK.
    // 1080p60 keyframes alone can span over 900 of the 1200-byte fragments.
    private const uint MaximumStoredRtpPackets = 1024;
    private static readonly TimeSpan OfferTimeout = TimeSpan.FromSeconds(10);
    private readonly Lock _gate = new();
    private readonly TaskCompletionSource _connected = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private readonly TaskCompletionSource<string> _offer = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private readonly GCHandle _selfHandle;
    private readonly LibDataChannelNative.DescriptionCallback _descriptionCallback;
    private readonly LibDataChannelNative.StateCallback _stateCallback;
    private readonly LibDataChannelNative.GatheringCallback _gatheringCallback;
    private readonly LibDataChannelNative.OpenCallback _openCallback;
    private readonly LibDataChannelNative.ClosedCallback _closedCallback;
    private readonly LibDataChannelNative.ErrorCallback _errorCallback;
    private readonly LibDataChannelNative.PliCallback _pliCallback;
    private static readonly LibDataChannelNative.RembCallback ReceiverBitrateCallback = OnReceiverBitrate;
    private static readonly LibDataChannelNative.MessageCallback PictureCallback = OnReplacementPicture;
    private bool _replacementPictureReceived;
    private int _receiverBitrate;
    private readonly List<ITurnTlsBridge> _turnTlsBridges = [];
    private readonly CloudIceTransport _cloudIce;
    private int _peer;
    private int _track;
    private int _audioTrack;
    private int _eventsChannel;
    private ScreenViewVideoRtpTime _videoRtpTime;
    private bool _trackOpen;
    private bool _audioTrackOpen;
    private bool _eventsOpen;
    private bool _transportConnected;
    private bool _disposed;
    private int _transportStopped;
    private int _audioTrackStopped;

    public ScreenViewWebRtcPeer(ScreenViewPeerConfiguration? peerConfiguration = null)
        : this(peerConfiguration, static endpoint => new TurnTlsBridge(endpoint))
    {
    }

    internal ScreenViewWebRtcPeer(
        ScreenViewPeerConfiguration? peerConfiguration,
        Func<TurnTlsEndpoint, ITurnTlsBridge> createTurnTlsBridge)
    {
        ArgumentNullException.ThrowIfNull(createTurnTlsBridge);
        _descriptionCallback = OnDescription;
        _stateCallback = OnState;
        _gatheringCallback = OnGathering;
        _openCallback = OnOpen;
        _closedCallback = OnClosed;
        _errorCallback = OnError;
        _pliCallback = OnPictureLoss;
        _selfHandle = GCHandle.Alloc(this, GCHandleType.Normal);
        nint pointer = GCHandle.ToIntPtr(_selfHandle);
        try
        {
            _cloudIce = new CloudIceTransport(peerConfiguration?.IceServerUris ?? [], peerConfiguration?.RelayOnly == true,
                peerConfiguration?.DiscoveryUri, createTurnTlsBridge, _turnTlsBridges, _offer, CompleteOffer, peerConfiguration?.LateCandidate);
            using var iceServers = new NativeIceServerList(_cloudIce.Servers);
            var configuration = new LibDataChannelNative.Configuration
            {
                IceServers = iceServers.Pointer,
                IceServersCount = iceServers.Count,
                CertificateType = LibDataChannelNative.CertificateType.Ecdsa,
                IceTransportPolicy = peerConfiguration?.RelayOnly == true
                    ? LibDataChannelNative.TransportPolicy.Relay
                    : LibDataChannelNative.TransportPolicy.All,
                EnableIceTcp = _cloudIce.HasTurn ? (byte)1 : (byte)0,
                DisableAutoNegotiation = 1,
                ForceMediaTransport = 1,
                Mtu = 1280
            };
            _peer = EnsureCreated(LibDataChannelNative.rtcCreatePeerConnection(in configuration), "create the WebRTC peer");
            LibDataChannelNative.rtcSetUserPointer(_peer, pointer);
            EnsureSuccess(_cloudIce.Listen(_peer, peerConfiguration?.TurnExpiresAt, StopTransport), "watch for usable media routes");
            EnsureSuccess(LibDataChannelNative.rtcSetLocalDescriptionCallback(_peer, _descriptionCallback), "listen for the WebRTC offer");
            EnsureSuccess(LibDataChannelNative.rtcSetStateChangeCallback(_peer, _stateCallback), "listen for WebRTC state changes");
            EnsureSuccess(LibDataChannelNative.rtcSetGatheringStateChangeCallback(_peer, _gatheringCallback), "listen for WebRTC candidate gathering");

            using var mid = new Utf8String("0");
            using var name = new Utf8String("screen-video");
            using var stream = new Utf8String("voltura-screen");
            using var trackId = new Utf8String("screen-video");
            using var profile = new Utf8String(H264FormatParameters);
            uint ssrc = RandomUInt32();
            if (ssrc == 0) ssrc = 1;
            var trackInitialization = new LibDataChannelNative.TrackInit
            {
                Direction = LibDataChannelNative.Direction.SendOnly,
                Codec = LibDataChannelNative.Codec.H264,
                PayloadType = H264PayloadType,
                Ssrc = ssrc,
                Mid = mid.Pointer,
                Name = name.Pointer,
                Msid = stream.Pointer,
                TrackId = trackId.Pointer,
                Profile = profile.Pointer
            };
            _track = EnsureCreated(LibDataChannelNative.rtcAddTrackEx(_peer, in trackInitialization), "create the WebRTC video track");
            LibDataChannelNative.rtcSetUserPointer(_track, pointer);
            EnsureSuccess(LibDataChannelNative.rtcSetOpenCallback(_track, _openCallback), "listen for the video track");
            EnsureSuccess(LibDataChannelNative.rtcSetClosedCallback(_track, _closedCallback), "listen for video track closure");
            EnsureSuccess(LibDataChannelNative.rtcSetErrorCallback(_track, _errorCallback), "listen for video track errors");

            using var cname = new Utf8String("voltura-air");
            _videoRtpTime = new(RandomUInt32());
            var packetizerInitialization = new LibDataChannelNative.PacketizerInit
            {
                Ssrc = ssrc,
                Cname = cname.Pointer,
                PayloadType = H264PayloadType,
                ClockRate = ScreenViewVideoRtpTime.ClockRate,
                SequenceNumber = (ushort)RandomNumberGenerator.GetInt32(ushort.MaxValue + 1),
                Timestamp = _videoRtpTime.Timestamp,
                MaxFragmentSize = 1200,
                NalSeparator = LibDataChannelNative.NalUnitSeparator.StartSequence
            };
            EnsureSuccess(LibDataChannelNative.rtcSetH264Packetizer(_track, in packetizerInitialization), "configure H.264 packetization");
            EnsureSuccess(LibDataChannelNative.rtcChainRtcpSrReporter(_track), "configure WebRTC sender reports");
            EnsureSuccess(LibDataChannelNative.rtcChainRtcpNackResponder(_track, MaximumStoredRtpPackets), "configure WebRTC retransmission");
            EnsureSuccess(LibDataChannelNative.rtcChainPliHandler(_track, _pliCallback), "listen for keyframe requests");
            // Optional. The command channel still carries decoder health without REMB.
            _ = LibDataChannelNative.rtcChainRembHandler(_track, ReceiverBitrateCallback);

            using var audioMid = new Utf8String("1");
            using var audioName = new Utf8String("screen-audio");
            using var audioTrackId = new Utf8String("screen-audio");
            using var audioProfile = new Utf8String("sprop-stereo=1");
            uint audioSsrc;
            do { audioSsrc = RandomUInt32(); } while (audioSsrc == 0 || audioSsrc == ssrc);
            var audioInitialization = new LibDataChannelNative.TrackInit
            {
                Direction = LibDataChannelNative.Direction.SendOnly,
                Codec = LibDataChannelNative.Codec.Opus,
                PayloadType = OpusPayloadType,
                Ssrc = audioSsrc,
                Mid = audioMid.Pointer,
                Name = audioName.Pointer,
                Msid = stream.Pointer,
                TrackId = audioTrackId.Pointer,
                Profile = audioProfile.Pointer
            };
            _audioTrack = EnsureCreated(LibDataChannelNative.rtcAddTrackEx(_peer, in audioInitialization), "create the WebRTC audio track");
            LibDataChannelNative.rtcSetUserPointer(_audioTrack, pointer);
            EnsureSuccess(LibDataChannelNative.rtcSetOpenCallback(_audioTrack, _openCallback), "listen for the audio track");
            EnsureSuccess(LibDataChannelNative.rtcSetClosedCallback(_audioTrack, _closedCallback), "listen for audio track closure");
            EnsureSuccess(LibDataChannelNative.rtcSetErrorCallback(_audioTrack, _errorCallback), "listen for audio track errors");

            uint audioTimestamp = RandomUInt32();
            var audioPacketizerInitialization = new LibDataChannelNative.PacketizerInit
            {
                Ssrc = audioSsrc,
                Cname = cname.Pointer,
                PayloadType = OpusPayloadType,
                ClockRate = OpusClockRate,
                SequenceNumber = (ushort)RandomNumberGenerator.GetInt32(ushort.MaxValue + 1),
                Timestamp = audioTimestamp,
                MaxFragmentSize = 1200
            };
            EnsureSuccess(LibDataChannelNative.rtcSetOpusPacketizer(_audioTrack, in audioPacketizerInitialization), "configure Opus packetization");
            EnsureSuccess(LibDataChannelNative.rtcChainRtcpSrReporter(_audioTrack), "configure audio WebRTC sender reports");
            EnsureSuccess(LibDataChannelNative.rtcChainRtcpNackResponder(_audioTrack, 64), "configure audio WebRTC retransmission");

            _eventsChannel = EnsureCreated(LibDataChannelNative.rtcCreateDataChannel(_peer, "screen-events"), "create the screen event channel");
            LibDataChannelNative.rtcSetUserPointer(_eventsChannel, pointer);
            EnsureSuccess(LibDataChannelNative.rtcSetOpenCallback(_eventsChannel, _openCallback), "listen for the screen event channel");
            EnsureSuccess(LibDataChannelNative.rtcSetClosedCallback(_eventsChannel, _closedCallback), "listen for screen event channel closure");
            EnsureSuccess(LibDataChannelNative.rtcSetErrorCallback(_eventsChannel, _errorCallback), "listen for screen event channel errors");
            if (peerConfiguration?.ConfirmReplacementPicture == true)
                EnsureSuccess(LibDataChannelNative.rtcSetMessageCallback(_eventsChannel, PictureCallback), "confirm replacement video");
        }
        catch
        {
            Dispose();
            throw;
        }
    }

    public event EventHandler? Stopped;
    public event EventHandler? AudioStopped;
    public event EventHandler? KeyFrameRequested;

    public Task Connected => _connected.Task;
    public bool TransportStopped => Volatile.Read(ref _transportStopped) != 0;
    public bool AudioTrackStopped => Volatile.Read(ref _audioTrackStopped) != 0;
    public bool ReplacementPictureReceived => Volatile.Read(ref _replacementPictureReceived);

    public async Task<string> CreateOfferAsync(CancellationToken cancellationToken)
    {
        ObjectDisposedException.ThrowIf(_disposed, this);
        EnsureSuccess(LibDataChannelNative.rtcSetLocalDescription(_peer, "offer"), "create the WebRTC offer");
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        timeout.CancelAfter(OfferTimeout);
        return await _cloudIce.WaitAsync(_offer, timeout.Token).ConfigureAwait(false);
    }

    public void ApplyAnswer(string answerSdp)
    {
        ObjectDisposedException.ThrowIf(_disposed, this);
        if (string.IsNullOrWhiteSpace(answerSdp) ||
            answerSdp.Length > ScreenViewProtocol.MaxSdpLength ||
            !answerSdp.StartsWith("v=0", StringComparison.Ordinal) ||
            !HasExpectedMedia(answerSdp, "recvonly") || !_cloudIce.Accepts(answerSdp))
        {
            throw new ScreenViewWebRtcException("The browser answer did not contain the expected Screen media.");
        }
        EnsureSuccess(LibDataChannelNative.rtcSetRemoteDescription(_peer, answerSdp, "answer"), "apply the WebRTC answer");
        _cloudIce.LateCandidate?.Answered();
    }

    public void ObserveVideoIdle()
    {
        lock (_gate)
        {
            _videoRtpTime = _videoRtpTime.ForIdle(TimeProvider.System.GetTimestamp());
        }
    }

    public bool TrySendH264(ReadOnlySpan<byte> accessUnit, int framesPerSecond)
    {
        if (accessUnit.Length == 0 || framesPerSecond is < 1 or > 60) return false;
        lock (_gate)
        {
            if (_disposed || TransportStopped || !_trackOpen || !_cloudIce.AllowsSend ||
                LibDataChannelNative.rtcGetBufferedAmount(_track) > 1_000_000) return false;
            ScreenViewVideoRtpTime next = _videoRtpTime.ForFrame(TimeProvider.System.GetTimestamp());
            EnsureSuccess(LibDataChannelNative.rtcSetTrackRtpTimestamp(_track, next.Timestamp), "set the screen video timestamp");
            int result = LibDataChannelNative.rtcSendMessage(_track, accessUnit, accessUnit.Length);
            if (result < 0) return false;
            _videoRtpTime = next;
            return true;
        }
    }

    public bool TryAddRemoteCandidate(string candidate, string mid)
    {
        lock (_gate)
        {
            return !_disposed && !TransportStopped && LibDataChannelNative.rtcAddRemoteCandidate(_peer, candidate, mid) >= 0;
        }
    }

    public bool TrySendEvent(byte[] eventBytes)
    {
        ArgumentNullException.ThrowIfNull(eventBytes);
        if (eventBytes.Length == 0 || eventBytes.Length > MaximumEventBytes) return false;
        lock (_gate)
        {
            return !_disposed &&
                !TransportStopped &&
                _eventsChannel > 0 &&
                _eventsOpen &&
                _cloudIce.AllowsSend &&
                LibDataChannelNative.rtcGetBufferedAmount(_eventsChannel) <= 128 * 1024 &&
                LibDataChannelNative.rtcSendMessage(_eventsChannel, eventBytes, eventBytes.Length) >= 0;
        }
    }

    public bool TrySendOpus(ReadOnlySpan<byte> packet, uint rtpTimestamp)
    {
        if (packet.Length == 0 || packet.Length > 1275) return false;
        lock (_gate)
        {
            if (_disposed || TransportStopped || !_audioTrackOpen || !_cloudIce.AllowsSend ||
                LibDataChannelNative.rtcGetBufferedAmount(_audioTrack) > 64 * 1024) return false;
            EnsureSuccess(LibDataChannelNative.rtcSetTrackRtpTimestamp(_audioTrack, rtpTimestamp), "set the screen audio timestamp");
            return LibDataChannelNative.rtcSendMessage(_audioTrack, packet, packet.Length) >= 0;
        }
    }

    public void Dispose()
    {
        int eventsChannel;
        int audioTrack;
        int track;
        int peer;
        lock (_gate)
        {
            if (_disposed) return;
            _disposed = true;
            _connected.TrySetCanceled();
            _offer.TrySetCanceled();
            eventsChannel = _eventsChannel;
            audioTrack = _audioTrack;
            track = _track;
            peer = _peer;
            _eventsChannel = 0;
            _audioTrack = 0;
            _track = 0;
            _peer = 0;
            _eventsOpen = false;
            _audioTrackOpen = false;
            _trackOpen = false;
        }
        if (eventsChannel > 0) _ = LibDataChannelNative.rtcDeleteDataChannel(eventsChannel);
        if (audioTrack > 0) _ = LibDataChannelNative.rtcDeleteTrack(audioTrack);
        if (track > 0) _ = LibDataChannelNative.rtcDeleteTrack(track);
        _cloudIce?.Dispose();
        if (peer > 0)
        {
            _ = LibDataChannelNative.rtcClosePeerConnection(peer);
            _ = LibDataChannelNative.rtcDeletePeerConnection(peer);
        }
        if (_selfHandle.IsAllocated) _selfHandle.Free();
        foreach (ITurnTlsBridge bridge in _turnTlsBridges) bridge.Dispose();
        _turnTlsBridges.Clear();
    }

    private void CompleteOffer(bool final = true)
    {
        if (_offer.Task.IsCompleted) return;
        if (!_cloudIce.AllowsDirect && _turnTlsBridges.Any(bridge => bridge.FailureCode is not null))
        {
            _offer.TrySetException(new ScreenViewWebRtcException("The TURN TLS connection failed."));
            return;
        }
        string? sdp = CloudIceTransport.ReadDescription(_peer);
        if (sdp is null || !HasExpectedMedia(sdp, "sendonly"))
        {
            if (final) _offer.TrySetException(new ScreenViewWebRtcException("The generated WebRTC offer was invalid."));
            return;
        }
        _cloudIce.Publish(_offer, sdp, final);
    }

    private static ScreenViewWebRtcPeer? From(nint pointer) =>
        pointer == 0 ? null : GCHandle.FromIntPtr(pointer).Target as ScreenViewWebRtcPeer;

    private static void OnDescription(int peer, nint sdp, nint type, nint pointer)
    {
        _ = peer;
        _ = sdp;
        _ = type;
        _ = pointer;
    }

    private static void OnState(int peer, LibDataChannelNative.PeerState state, nint pointer)
    {
        _ = peer;
        ScreenViewWebRtcPeer? owner = From(pointer);
        if (owner is null) return;
        if (state == LibDataChannelNative.PeerState.Connected)
        {
            lock (owner._gate)
            {
                owner._transportConnected = true;
                owner.TryCompleteConnected();
            }
        }
        else if (ShouldStopForPeerState(state))
        {
            owner.StopTransport();
        }
    }

    internal static bool ShouldStopForPeerState(LibDataChannelNative.PeerState state) =>
        state is LibDataChannelNative.PeerState.Failed or LibDataChannelNative.PeerState.Closed;

    private static void OnGathering(int peer, LibDataChannelNative.GatheringState state, nint pointer)
    {
        _ = peer;
        if (state == LibDataChannelNative.GatheringState.Complete) From(pointer)?.CompleteOffer();
    }

    // The authenticated replacement peer can confirm only its own picture.
    // Never dispatch commands or allocate from untrusted channel input.
    private static void OnReplacementPicture(int id, nint message, int size, nint pointer)
    {
        if (size == 1 && message != 0 && Marshal.ReadByte(message) == 8 &&
            From(pointer) is { } owner && id == owner._eventsChannel)
            Volatile.Write(ref owner._replacementPictureReceived, true);
    }

    private static void OnOpen(int id, nint pointer)
    {
        ScreenViewWebRtcPeer? owner = From(pointer);
        if (owner is null) return;
        lock (owner._gate)
        {
            if (id == owner._track) owner._trackOpen = true;
            if (id == owner._audioTrack && !owner.AudioTrackStopped) owner._audioTrackOpen = true;
            if (id == owner._eventsChannel) owner._eventsOpen = true;
            owner.TryCompleteConnected();
        }
    }

    private static void OnClosed(int id, nint pointer)
    {
        From(pointer)?.StopMedia(id);
    }

    private static void OnError(int id, nint message, nint pointer)
    {
        _ = message;
        From(pointer)?.StopMedia(id);
    }

    private void StopMedia(int id)
    {
        bool audioStopped;
        lock (_gate)
        {
            if (_disposed) return;
            audioStopped = id == _audioTrack;
            if (audioStopped)
            {
                if (_audioTrackStopped != 0) return;
                Volatile.Write(ref _audioTrackStopped, 1);
                _audioTrackOpen = false;
            }
            else if (id == _track) _trackOpen = false;
            else if (id == _eventsChannel) _eventsOpen = false;
            else return;
        }
        if (audioStopped) AudioStopped?.Invoke(this, EventArgs.Empty);
        else StopTransport();
    }

    private void StopTransport()
    {
        if (Interlocked.Exchange(ref _transportStopped, 1) != 0) return;
        _connected.TrySetException(new ScreenViewWebRtcException("The WebRTC screen connection stopped."));
        Stopped?.Invoke(this, EventArgs.Empty);
    }

    public int TakeReceiverBitrate() => Interlocked.Exchange(ref _receiverBitrate, 0);

    private static void OnReceiverBitrate(int track, uint bitrate, nint pointer)
    {
        if (From(pointer) is { } owner && track == Volatile.Read(ref owner._track))
            Volatile.Write(ref owner._receiverBitrate, (int)Math.Min(int.MaxValue, bitrate));
    }

    private static void OnPictureLoss(int track, nint pointer)
    {
        ScreenViewDevelopmentTrace.PictureLoss();
        _ = track;
        ScreenViewWebRtcPeer? owner = From(pointer);
        owner?.KeyFrameRequested?.Invoke(owner, EventArgs.Empty);
    }

    private static int EnsureCreated(int result, string operation)
    {
        if (result < 0) throw new ScreenViewWebRtcException($"Could not {operation} (native error {result}).");
        return result;
    }

    private static void EnsureSuccess(int result, string operation)
    {
        if (result < 0) throw new ScreenViewWebRtcException($"Could not {operation} (native error {result}).");
    }

    private static uint RandomUInt32() => BitConverter.ToUInt32(RandomNumberGenerator.GetBytes(sizeof(uint)));

    private void TryCompleteConnected()
    {
        if (_transportConnected && _trackOpen && _eventsOpen) _connected.TrySetResult();
    }

    internal static bool HasExpectedMedia(string sdp, string direction)
    {
        string[] lines = sdp.Split('\n', StringSplitOptions.TrimEntries | StringSplitOptions.RemoveEmptyEntries);
        var sections = new List<(string Kind, List<string> Lines)>();
        foreach (string line in lines)
        {
            if (line.StartsWith("m=", StringComparison.Ordinal))
            {
                string kind = line[2..].Split(' ', 2)[0];
                sections.Add((kind, [line]));
            }
            else if (sections.Count > 0)
            {
                sections[^1].Lines.Add(line);
            }
        }

        (string Kind, List<string> Lines)[] video = [.. sections.Where(section => section.Kind == "video")];
        (string Kind, List<string> Lines)[] audio = [.. sections.Where(section => section.Kind == "audio")];
        (string Kind, List<string> Lines)[] application = [.. sections.Where(section => section.Kind == "application")];
        return sections.Count == 3 && video.Length == 1 && audio.Length == 1 && application.Length == 1 &&
            HasExactCodec(video[0], H264PayloadType.ToString(System.Globalization.CultureInfo.InvariantCulture), "H264/90000", direction) &&
            HasExactCodec(audio[0], OpusPayloadType.ToString(System.Globalization.CultureInfo.InvariantCulture), "opus/48000/2", direction) &&
            HasExpectedDataChannel(application[0]);
    }

    private static bool HasExactCodec(
        (string Kind, List<string> Lines) section,
        string payloadType,
        string codec,
        string direction)
    {
        string[] media = section.Lines[0].Split(' ', StringSplitOptions.RemoveEmptyEntries);
        if (media.Length != 4 || media[1] == "0" || !media[3].Equals(payloadType, StringComparison.Ordinal)) return false;
        string[] mappings = [.. section.Lines.Where(line => line.StartsWith("a=rtpmap:", StringComparison.Ordinal))];
        string[] directions = [.. section.Lines.Where(static line =>
            line is "a=sendrecv" or "a=sendonly" or "a=recvonly" or "a=inactive")];
        string prefix = $"a=rtpmap:{payloadType} ";
        return mappings.Length == 1 && mappings[0].StartsWith(prefix, StringComparison.Ordinal) &&
            mappings[0][prefix.Length..].Equals(codec, StringComparison.OrdinalIgnoreCase) &&
            directions.Length == 1 && directions[0].Equals($"a={direction}", StringComparison.Ordinal);
    }

    private static bool HasExpectedDataChannel((string Kind, List<string> Lines) section)
    {
        string[] media = section.Lines[0].Split(' ', StringSplitOptions.RemoveEmptyEntries);
        return media.Length == 4 &&
            media[1] != "0" &&
            media[2].Equals("UDP/DTLS/SCTP", StringComparison.OrdinalIgnoreCase) &&
            media[3].Equals("webrtc-datachannel", StringComparison.OrdinalIgnoreCase);
    }

}


internal static class ScreenViewProtocol
{
    internal const int MaxSdpLength = 32 * 1024;
}

internal sealed class ScreenViewWebRtcException(string message, Exception? innerException = null) : Exception(message, innerException);
