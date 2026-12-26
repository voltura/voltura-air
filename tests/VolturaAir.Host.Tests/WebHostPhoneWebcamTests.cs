using System.Net.WebSockets;
using System.IO.Pipes;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Threading.Channels;
using VolturaAir.Host.Features.PhoneWebcam;

namespace VolturaAir.Host.Tests;

[Collection(AppPermissionSettingsCollection.Name)]
public sealed class WebHostPhoneWebcamTests : WebHostServiceTestBase
{
    [Fact]
    public void HighRelayCeilingDoesNotExtendThePublishedPhoneWebcamQualityEnum()
    {
        Assert.Null(PhoneWebcamCoordinator.ToWireRelayQuality(RelayScreenQuality.High));
        Assert.Equal(RelayScreenQuality.Standard, PhoneWebcamCoordinator.ToWireRelayQuality(RelayScreenQuality.Standard));
        Assert.Equal(RelayScreenQuality.DataSaver, PhoneWebcamCoordinator.ToWireRelayQuality(RelayScreenQuality.DataSaver));
    }

    [Fact]
    public async Task FramePipeStartupFailureDisablesCapabilityAndSessionAdmission()
    {
        HostPermissionSet originalPermissions = AppPermissionSettings.Load();
        try
        {
            AppPermissionSettings.Save(originalPermissions with { AllowPhoneWebcam = true });
            await using var feature = new PhoneWebcamFeature(
                new SuccessfulPhoneWebcamSetup(),
                static () => new PhoneWebcamFramePipeServer(
                    static () => throw new IOException("Injected initial pipe bind failure.")));
            PhoneWebcamFeatureStatus failed = await feature.EnableAsync();
            Assert.True(failed.HasError);
            Assert.False(failed.IsInstalled);
            var peerFactory = new QueuePhoneWebcamPeerFactory();
            await using var fixture = await WebHostFixture.StartAsync(
                phoneWebcamFeature: feature,
                phoneWebcamPeerFactory: peerFactory);
            using var reconnectKey = new PairingTestKey();
            using WebSocket control = await ConnectAsync(fixture.WebHost);
            await PairAsync(control, fixture.Manager, reconnectKey);

            JsonElement status = await SendUntilTypeAsync(control, new { type = "status.get" }, "status");
            JsonElement capability = status.GetProperty("capabilities").GetProperty("phoneWebcam");
            Assert.False(capability.GetProperty("enabled").GetBoolean());
            Assert.False(capability.GetProperty("canUse").GetBoolean());

            const string operationId = "pipe-failure-start";
            string transcript = PhoneWebcamCoordinator.StartTranscript("client-webcam", operationId, 1920, 1080, 30, false);
            JsonElement start = await SendUntilTypeAsync(control, new
            {
                type = "phone.webcam.start",
                operationId,
                captureWidth = 1920,
                captureHeight = 1080,
                captureFps = 30,
                useMicrophone = false,
                clientSignature = reconnectKey.SignPayload(transcript)
            }, "phone.webcam.start.result");
            Assert.False(start.GetProperty("succeeded").GetBoolean());
            Assert.Equal("permission-denied", start.GetProperty("code").GetString());
            Assert.Equal(0, peerFactory.CreateCount);
        }
        finally
        {
            AppPermissionSettings.Save(originalPermissions);
        }
    }

    [Fact]
    public Task PairedDeviceNegotiatesVideoOnlySessionAndStopDisposesThePeer() =>
        AirEndurance.RunAsync("Webcam", ExerciseWebcamAsync);

    private static async Task ExerciseWebcamAsync()
    {
        HostPermissionSet originalPermissions = AppPermissionSettings.Load();
        try
        {
            AppPermissionSettings.Save(originalPermissions with { AllowPhoneWebcam = true });
            var peer = new FakePhoneWebcamPeer();
            await using var fixture = await WebHostFixture.StartAsync(
                phoneWebcamFeature: new InstalledPhoneWebcamFeature(),
                phoneWebcamPeerFactory: new FakePhoneWebcamPeerFactory(peer));
            using var reconnectKey = new PairingTestKey();
            using WebSocket control = await ConnectAsync(fixture.WebHost);
            await PairAsync(control, fixture.Manager, reconnectKey);

            JsonElement status = await SendUntilTypeAsync(control, new { type = "status.get" }, "status");
            JsonElement capability = status.GetProperty("capabilities").GetProperty("phoneWebcam");
            Assert.True(capability.GetProperty("enabled").GetBoolean());
            Assert.True(capability.GetProperty("permissionGranted").GetBoolean());
            Assert.True(capability.GetProperty("canUse").GetBoolean());
            Assert.False(capability.GetProperty("microphoneAvailable").GetBoolean());

            const string operationId = "webcam-start-1";
            string startTranscript = PhoneWebcamCoordinator.StartTranscript("client-webcam", operationId, 1920, 1080, 30, false);
            JsonElement start = await SendUntilTypeAsync(control, new
            {
                type = "phone.webcam.start",
                operationId,
                captureWidth = 1920,
                captureHeight = 1080,
                captureFps = 30,
                useMicrophone = false,
                clientSignature = reconnectKey.SignPayload(startTranscript)
            }, "phone.webcam.start.result");
            Assert.True(start.GetProperty("succeeded").GetBoolean());
            Assert.Equal(FakePhoneWebcamPeer.Offer, start.GetProperty("offerSdp").GetString());

            string offerHash = HashSdp(FakePhoneWebcamPeer.Offer);
            string answerHash = HashSdp(FakePhoneWebcamPeer.Answer);
            string answerTranscript = PhoneWebcamCoordinator.AnswerTranscript("client-webcam", operationId, offerHash, answerHash);
            JsonElement answer = await SendUntilTypeAsync(control, new
            {
                type = "phone.webcam.answer",
                operationId,
                answerSdp = FakePhoneWebcamPeer.Answer,
                clientSignature = reconnectKey.SignPayload(answerTranscript)
            }, "phone.webcam.answer.result");
            Assert.True(answer.GetProperty("succeeded").GetBoolean());
            Assert.Equal(FakePhoneWebcamPeer.Answer, peer.AppliedAnswer);

            JsonElement stopped = await SendUntilTypeAsync(control, new
            {
                type = "phone.webcam.stop",
                operationId = "webcam-stop-1"
            }, "phone.webcam.stop.result");
            Assert.True(stopped.GetProperty("succeeded").GetBoolean());
            Assert.True(peer.Disposed);

            JsonElement statusAfterStop = await SendUntilTypeAsync(control, new { type = "status.get" }, "status");
            Assert.True(statusAfterStop.GetProperty("connected").GetBoolean());
            Assert.True(statusAfterStop.GetProperty("capabilities").GetProperty("phoneWebcam").GetProperty("canUse").GetBoolean());
        }
        finally
        {
            AppPermissionSettings.Save(originalPermissions);
        }
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task StartupTransportFailureAllowsThePhoneToRetry(bool stoppedBeforeSubscription)
    {
        HostPermissionSet originalPermissions = AppPermissionSettings.Load();
        try
        {
            AppPermissionSettings.Save(originalPermissions with { AllowPhoneWebcam = true });
            var failedPeer = new FakePhoneWebcamPeer(
                stopWhenSubscribed: !stoppedBeforeSubscription, transportStopped: stoppedBeforeSubscription);
            var replacementPeer = new FakePhoneWebcamPeer();
            await using var feature = CreateInstalledFeature();
            await using var fixture = await WebHostFixture.StartAsync(
                phoneWebcamFeature: feature,
                phoneWebcamPeerFactory: new QueuePhoneWebcamPeerFactory(failedPeer, replacementPeer));
            using var reconnectKey = new PairingTestKey();
            using WebSocket control = await ConnectAsync(fixture.WebHost);
            await PairAsync(control, fixture.Manager, reconnectKey);

            const string operationId = "webcam-startup-failure";
            JsonElement start = await StartAsync(control, reconnectKey, operationId);
            Assert.Equal("connecting", feature.Activity.State);
            string offerHash = HashSdp(start.GetProperty("offerSdp").GetString()!);
            JsonElement answer = await SendUntilTypeAsync(control, new
            {
                type = "phone.webcam.answer",
                operationId,
                answerSdp = FakePhoneWebcamPeer.Answer,
                clientSignature = reconnectKey.SignPayload(PhoneWebcamCoordinator.AnswerTranscript(
                    "client-webcam", operationId, offerHash, HashSdp(FakePhoneWebcamPeer.Answer)))
            }, "phone.webcam.answer.result");

            Assert.False(answer.GetProperty("succeeded").GetBoolean());
            Assert.Equal("offer-expired", answer.GetProperty("code").GetString());
            Assert.True(failedPeer.Disposed);
            Assert.Equal("idle", feature.Activity.State);
            Assert.True((await StartAsync(control, reconnectKey, "webcam-after-startup-failure"))
                .GetProperty("succeeded").GetBoolean());
        }
        finally
        {
            AppPermissionSettings.Save(originalPermissions);
        }
    }

    [Fact]
    public async Task StopKeepsTheAuthenticatedControlPathResponsiveWhileMediaCleanupCompletes()
    {
        HostPermissionSet originalPermissions = AppPermissionSettings.Load();
        var disposeEntered = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var releaseDispose = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        try
        {
            AppPermissionSettings.Save(originalPermissions with { AllowPhoneWebcam = true });
            var peer = new FakePhoneWebcamPeer(dispose: async () =>
            {
                disposeEntered.TrySetResult();
                await releaseDispose.Task;
            });
            var replacement = new FakePhoneWebcamPeer();
            var factory = new QueuePhoneWebcamPeerFactory(peer, replacement);
            await using var fixture = await WebHostFixture.StartAsync(
                phoneWebcamFeature: new InstalledPhoneWebcamFeature(),
                phoneWebcamPeerFactory: factory);
            using var reconnectKey = new PairingTestKey();
            using WebSocket control = await ConnectAsync(fixture.WebHost);
            await PairAsync(control, fixture.Manager, reconnectKey);
            await CompleteSessionAsync(control, reconnectKey, "webcam-nonblocking-stop");

            await SendAsync(control, new
            {
                type = "phone.webcam.stop",
                operationId = "webcam-nonblocking-stop-request"
            });
            await disposeEntered.Task.WaitAsync(TimeSpan.FromSeconds(2));
            await SendAsync(control, CreateStartRequest(reconnectKey, "webcam-replacement"));

            JsonElement status = await SendUntilTypeAsync(control, new { type = "status.get" }, "status");
            Assert.True(status.GetProperty("connected").GetBoolean());
            Assert.False(peer.Disposed);
            Assert.Equal(1, factory.CreateCount);

            releaseDispose.TrySetResult();
            JsonElement stopped = await ReceiveUntilTypeAsync(control, "phone.webcam.stop.result");
            Assert.True(stopped.GetProperty("succeeded").GetBoolean());
            Assert.True(peer.Disposed);
            JsonElement started = await ReceiveUntilTypeAsync(control, "phone.webcam.start.result");
            Assert.True(started.GetProperty("succeeded").GetBoolean());
            Assert.Equal("webcam-replacement", started.GetProperty("operationId").GetString());
            await AnswerSessionAsync(control, reconnectKey, "webcam-replacement", started);
            Assert.False(replacement.Disposed);
        }
        finally
        {
            releaseDispose.TrySetResult();
            AppPermissionSettings.Save(originalPermissions);
        }
    }

    [Fact]
    public async Task TheFirstKeyFrameCanArriveWhileThePeerAppliesTheAnswer()
    {
        AppPermissionSettings.Save(AppPermissionSettings.Load() with { AllowPhoneWebcam = true });
        const uint firstTimestamp = 123;
        byte[] keyframe = PhoneWebcamFeatureTests.ReadAccessUnit("chromium-bear-320x192-baseline-keyframe.h264.b64");
        FakePhoneWebcamPeer? peer = null;
        peer = new FakePhoneWebcamPeer(applyAnswer: _ => peer!.CaptureReceiver()(keyframe, firstTimestamp, false));
        var feature = new InstalledPhoneWebcamFeature();
        await using var fixture = await WebHostFixture.StartAsync(
            phoneWebcamFeature: feature, phoneWebcamPeerFactory: new FakePhoneWebcamPeerFactory(peer));
        using var key = new PairingTestKey();
        using WebSocket control = await ConnectAsync(fixture.WebHost);
        await PairAsync(control, fixture.Manager, key);

        const string operationId = "first-key-frame-during-answer";
        await CompleteSessionAsync(control, key, operationId);
        using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(5));
        Assert.Equal((ulong)firstTimestamp, await feature.PublishedVideo.Reader.ReadAsync(deadline.Token));

        peer.Stop();
        peer.Stop();
        JsonElement ended = await ReceiveUntilTypeAsync(control, "phone.webcam.ended");
        Assert.Equal(operationId, ended.GetProperty("operationId").GetString());
        Assert.Equal("transport-lost", ended.GetProperty("reason").GetString());
        Assert.True(peer.Disposed);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task AResultThatCannotReachTheSocketReleasesItsWebcamOperation(bool answering)
    {
        AppPermissionSettings.Save(AppPermissionSettings.Load() with { AllowPhoneWebcam = true });
        using var store = new TempPairingStore();
        using var identity = ScreenViewHostIdentity.CreateEphemeral();
        var manager = new PairingManager(store.Store, identity);
        using var key = new PairingTestKey();
        const string clientId = "client-webcam";
        const string operationId = "webcam-result-no-recipient";
        Assert.True(manager.AcceptPairing(clientId, "Test phone", manager.CreatePairingToken(),
            reconnectPublicKey: key.PublicKey).Accepted);
        var feature = new InstalledPhoneWebcamFeature();
        var status = new HostStatusPayloadFactory(manager, null!, null!, null!, null!, null!, null!, null!,
            null!, null!, null!, null!, null!, null!, null!, getPhoneWebcamStatus: () => feature.Status);
        var peer = new FakePhoneWebcamPeer();
        var coordinator = new PhoneWebcamCoordinator(manager, status, feature, new QueuePhoneWebcamPeerFactory(peer));
        using var transport = new WebSocketTransport();
        await using var handler = new PhoneWebcamCommandHandler(
            coordinator, transport, _ => Task.FromResult<RelayTurnConfiguration?>(null), new RecordingAppLog());
        using WebSocket socket = WebSocket.CreateFromStream(Stream.Null, true, null, Timeout.InfiniteTimeSpan);
        var terminal = new TaskCompletionSource<PhoneWebcamActivityChangedEventArgs>(TaskCreationOptions.RunContinuationsAsynchronously);
        coordinator.Ended += (_, args) => terminal.TrySetResult(args);
        string signature = key.SignPayload(PhoneWebcamCoordinator.StartTranscript(clientId, operationId, 1920, 1080, 30, false));

        // The registry can retire the socket before its outstanding start or answer result is written.
        long? previousGeneration = null;
        if (answering)
        {
            PhoneWebcamStartResult offer = await coordinator.StartAsync(socket, clientId, operationId, 1920, 1080, 30, false,
                signature, null, CancellationToken.None);
            Assert.True(offer.Succeeded);
            previousGeneration = offer.SessionGeneration;
            Assert.NotNull(previousGeneration);
            signature = key.SignPayload(PhoneWebcamCoordinator.AnswerTranscript(clientId, operationId,
                HashSdp(offer.OfferSdp!), HashSdp(FakePhoneWebcamPeer.Answer)));
            await handler.AnswerAsync(socket, clientId, operationId, FakePhoneWebcamPeer.Answer, signature, CancellationToken.None);
        }
        else
        {
            await handler.StartAsync(socket, clientId, operationId, 1920, 1080, 30, false, signature, CancellationToken.None);
        }

        PhoneWebcamActivityChangedEventArgs ended = await terminal.Task.WaitAsync(TimeSpan.FromSeconds(5));
        Assert.Equal(operationId, ended.OperationId);
        Assert.Equal("connection-lost", ended.State);
        Assert.True(peer.Disposed);

        signature = key.SignPayload(PhoneWebcamCoordinator.StartTranscript(clientId, operationId, 1920, 1080, 30, false));
        Assert.True((await coordinator.StartAsync(socket, clientId, operationId, 1920, 1080, 30, false,
            signature, null, CancellationToken.None)).Succeeded);
        if (previousGeneration is { } retired)
            Assert.False(await coordinator.StopAsync(clientId, "connection-lost", socket, retired));
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task LosingTheFramePipeDuringNegotiationRejectsTheOperation(bool duringAnswer)
    {
        AppPermissionSettings.Save(AppPermissionSettings.Load() with { AllowPhoneWebcam = true });
        var feature = new InstalledPhoneWebcamFeature();
        var unavailable = new PhoneWebcamFeatureStatus(PhoneWebcamFeatureState.Removing, "Removing.");
        var peer = new FakePhoneWebcamPeer(
            createOffer: _ =>
            {
                if (!duringAnswer) feature.Status = unavailable;
                return Task.FromResult(FakePhoneWebcamPeer.Offer);
            },
            applyAnswer: _ => feature.Status = unavailable);
        await using var fixture = await WebHostFixture.StartAsync(
            phoneWebcamFeature: feature, phoneWebcamPeerFactory: new FakePhoneWebcamPeerFactory(peer));
        using var key = new PairingTestKey();
        using WebSocket control = await ConnectAsync(fixture.WebHost);
        await PairAsync(control, fixture.Manager, key);

        const string operationId = "webcam-removal-during-negotiation";
        JsonElement result = await StartAsync(control, key, operationId);
        if (duringAnswer)
        {
            string offerHash = HashSdp(result.GetProperty("offerSdp").GetString()!);
            result = await SendUntilTypeAsync(control, new
            {
                type = "phone.webcam.answer",
                operationId,
                answerSdp = FakePhoneWebcamPeer.Answer,
                clientSignature = key.SignPayload(PhoneWebcamCoordinator.AnswerTranscript(
                    "client-webcam", operationId, offerHash, HashSdp(FakePhoneWebcamPeer.Answer)))
            }, "phone.webcam.answer.result");
        }

        Assert.False(result.GetProperty("succeeded").GetBoolean());
        Assert.Equal("permission-denied", result.GetProperty("code").GetString());
        Assert.True(peer.Disposed);
    }

    [Fact]
    public void DecodeReceiptsCoalesceAndResetCadenceOnRotationAndStalls()
    {
        var clock = new WebcamTimeProvider();
        var samples = new PhoneWebcamDecodeReceipts();
        Assert.Null(samples.Sample(clock, long.MinValue));
        samples.NoteFrame(1920, 1080);
        Assert.Equal(new PhoneWebcamReceipt(1920, 1080, null, false), samples.Sample(clock, clock.GetTimestamp()));
        for (int i = 0; i < 17; i++) samples.NoteFrame(1920, 1080);
        clock.AdvanceTimestamp(TimeSpan.FromSeconds(1));
        Assert.Null(samples.Sample(clock, clock.GetTimestamp()));
        clock.AdvanceTimestamp(TimeSpan.FromSeconds(1));
        Assert.Equal(new PhoneWebcamReceipt(1920, 1080, 8.5, false), samples.Sample(clock, clock.GetTimestamp()));

        samples.NoteFrame(720, 1280);
        long lastFrame = clock.GetTimestamp();
        Assert.Equal(new PhoneWebcamReceipt(720, 1280, null, false), samples.Sample(clock, lastFrame));
        clock.AdvanceTimestamp(TimeSpan.FromSeconds(3));
        Assert.Equal(new PhoneWebcamReceipt(720, 1280, null, true), samples.Sample(clock, lastFrame));
        samples.NoteFrame(720, 1280);
        Assert.Equal(new PhoneWebcamReceipt(720, 1280, null, false), samples.Sample(clock, clock.GetTimestamp()));
    }

    [Fact]
    public async Task WindowsReportsActualDecodedSizeAndStallOnlyAfterSignedOptIn()
    {
        AppPermissionSettings.Save(AppPermissionSettings.Load() with { AllowPhoneWebcam = true });
        var time = new WebcamTimeProvider();
        var peer = new FakePhoneWebcamPeer();
        var feature = new InstalledPhoneWebcamFeature();
        await using var fixture = await WebHostFixture.StartAsync(
            phoneWebcamFeature: feature, phoneWebcamPeerFactory: new FakePhoneWebcamPeerFactory(peer),
            phoneWebcamTimeProvider: time);
        using var key = new PairingTestKey();
        using WebSocket control = await ConnectAsync(fixture.WebHost);
        await PairAsync(control, fixture.Manager, key);
        JsonElement status = await SendUntilTypeAsync(control, new { type = "status.get" }, "status");
        Assert.True(status.GetProperty("capabilities").GetProperty("phoneWebcam").GetProperty("decodeReceipts").GetBoolean());
        const string operationId = "webcam-receipts";
        const string transcript = "VolturaAir phone-webcam:start:v2:client-webcam:webcam-receipts:1920:1080:30:false";
        var request = new
        {
            type = "phone.webcam.start",
            operationId,
            captureWidth = 1920,
            captureHeight = 1080,
            captureFps = 30,
            useMicrophone = false,
            decodeReceipts = true,
            clientSignature = key.SignPayload(transcript)
        };
        JsonElement invalid = await SendUntilTypeAsync(control, request, "phone.webcam.start.result");
        Assert.Equal("invalid-proof", invalid.GetProperty("code").GetString());
        JsonElement start = await SendUntilTypeAsync(control,
            request with { clientSignature = key.SignPayload(transcript + ":decode-receipts") }, "phone.webcam.start.result");
        await AnswerSessionAsync(control, key, operationId, start);
        using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(5));
        byte[] frame = PhoneWebcamFeatureTests.ReadAccessUnit("chromium-bear-320x192-baseline-keyframe.h264.b64");
        peer.CaptureReceiver()(frame, 200, false);
        Assert.Equal(200UL, await feature.PublishedVideo.Reader.ReadAsync(deadline.Token));
        time.Advance(TimeSpan.FromSeconds(1));
        JsonElement first = await ReceiveUntilTypeAsync(control, "phone.webcam.received").WaitAsync(deadline.Token);
        Assert.Equal(operationId, first.GetProperty("operationId").GetString());
        Assert.Equal(320, first.GetProperty("width").GetInt32());
        Assert.Equal(192, first.GetProperty("height").GetInt32());
        Assert.False(first.TryGetProperty("fps", out _));
        Assert.False(first.GetProperty("stalled").GetBoolean());
        time.Advance(TimeSpan.FromSeconds(3));
        JsonElement stalled = await ReceiveUntilTypeAsync(control, "phone.webcam.received").WaitAsync(deadline.Token);
        Assert.True(stalled.GetProperty("stalled").GetBoolean());
        Assert.False(stalled.TryGetProperty("fps", out _));
    }

    [Fact]
    public async Task SilentVideoRequestsAKeyFrameAndEndsOnlyIfDecodedFramesDoNotReturn()
    {
        AppPermissionSettings.Save(AppPermissionSettings.Load() with { AllowPhoneWebcam = true });
        var time = new WebcamTimeProvider();
        var peer = new FakePhoneWebcamPeer();
        var feature = new InstalledPhoneWebcamFeature();
        var log = new RecordingAppLog();
        await using var fixture = await WebHostFixture.StartAsync(
            appLog: log,
            phoneWebcamFeature: feature, phoneWebcamPeerFactory: new FakePhoneWebcamPeerFactory(peer),
            phoneWebcamTimeProvider: time);
        using var key = new PairingTestKey();
        using WebSocket control = await ConnectAsync(fixture.WebHost);
        await PairAsync(control, fixture.Manager, key);
        await CompleteSessionAsync(control, key, "silent-webcam");
        using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(5));
        await time.TimerReady.Task.WaitAsync(deadline.Token);

        time.Advance(TimeSpan.FromSeconds(1));
        await peer.KeyFrameRequested.Reader.ReadAsync(deadline.Token);
        byte[] frame = PhoneWebcamFeatureTests.ReadAccessUnit("chromium-bear-320x192-baseline-keyframe.h264.b64");
        peer.CaptureReceiver()(frame, 200, false);
        Assert.Equal(200UL, await feature.PublishedVideo.Reader.ReadAsync(deadline.Token));

        time.Advance(TimeSpan.FromSeconds(15));
        await peer.KeyFrameRequested.Reader.ReadAsync(deadline.Token);
        Assert.False(peer.Disposed);
        peer.CaptureReceiver()(frame, 300, false);
        Assert.Equal(300UL, await feature.PublishedVideo.Reader.ReadAsync(deadline.Token));

        time.Advance(TimeSpan.FromSeconds(18));
        JsonElement ended = await ReceiveUntilTypeAsync(control, "phone.webcam.ended");
        Assert.Equal("silent-webcam", ended.GetProperty("operationId").GetString());
        Assert.Equal("decoder-failed", ended.GetProperty("reason").GetString());
        Assert.True(peer.Disposed);
        Assert.Contains(log.Entries, entry => entry is
        {
            Event: "phone_webcam",
            Action: "ended",
            Code: "decoder-failed",
            ClientId: null,
            Detail: null
        });
        await WaitUntilAsync(() => time.TimerDisposed);
    }

    [Theory]
    [InlineData(false, false)]
    [InlineData(true, false)]
    [InlineData(false, true)]
    public async Task OnlyRepeatedIsolatedCopiesOfTheSameKeyFrameFailToResetVideoIdle(
        bool continuous, bool changingPicture)
    {
        AppPermissionSettings.Save(AppPermissionSettings.Load() with { AllowPhoneWebcam = true });
        var time = new WebcamTimeProvider();
        var peer = new FakePhoneWebcamPeer();
        var feature = new InstalledPhoneWebcamFeature();
        await using var fixture = await WebHostFixture.StartAsync(
            phoneWebcamFeature: feature, phoneWebcamPeerFactory: new FakePhoneWebcamPeerFactory(peer),
            phoneWebcamTimeProvider: time);
        using var key = new PairingTestKey();
        using WebSocket control = await ConnectAsync(fixture.WebHost);
        await PairAsync(control, fixture.Manager, key);
        await CompleteSessionAsync(control, key, "webcam-recovery");
        using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(8));
        await time.TimerReady.Task.WaitAsync(deadline.Token);

        byte[] still = PhoneWebcamFeatureTests.ReadAccessUnit("chromium-bear-320x192-baseline-keyframe.h264.b64");
        byte[] changed = PhoneWebcamFeatureTests.ReadAccessUnit("chromium-bear-320x192-baseline-frame-1.h264.b64");
        // A frozen camera can answer a request with the cached picture at a new RTP time.
        for (uint i = 1; i <= 4; i++)
        {
            time.Advance(TimeSpan.FromSeconds(5));
            await peer.KeyFrameRequested.Reader.ReadAsync(deadline.Token);
            uint timestamp = i * 450_000;
            peer.CaptureReceiver()(changingPicture && i == 3 ? changed : still, timestamp, false);
            Assert.Equal(timestamp, await feature.PublishedVideo.Reader.ReadAsync(deadline.Token));
            if (continuous)
            {
                peer.CaptureReceiver()(still, timestamp + 3_000, false);
                Assert.Equal(timestamp + 3_000, await feature.PublishedVideo.Reader.ReadAsync(deadline.Token));
            }
        }

        time.Advance(TimeSpan.FromSeconds(3));
        if (continuous || changingPicture)
        {
            await peer.KeyFrameRequested.Reader.ReadAsync(deadline.Token);
            Assert.False(peer.Disposed);
            time.Advance(TimeSpan.FromSeconds(18));
        }
        JsonElement ended = await ReceiveUntilTypeAsync(control, "phone.webcam.ended").WaitAsync(deadline.Token);
        Assert.Equal("decoder-failed", ended.GetProperty("reason").GetString());
        Assert.True(peer.Disposed);
    }

    [Fact]
    public async Task OfferTimeoutDisposesThePeerAndReleasesTheProducerSlot()
    {
        AppPermissionSettings.Save(AppPermissionSettings.Load() with { AllowPhoneWebcam = true });
        var timedOut = new FakePhoneWebcamPeer(createOffer: _ => Task.FromException<string>(new TimeoutException()));
        var replacement = new FakePhoneWebcamPeer();
        await using var fixture = await WebHostFixture.StartAsync(
            phoneWebcamFeature: new InstalledPhoneWebcamFeature(),
            phoneWebcamPeerFactory: new QueuePhoneWebcamPeerFactory(timedOut, replacement));
        using var key = new PairingTestKey();
        using WebSocket control = await ConnectAsync(fixture.WebHost);
        await PairAsync(control, fixture.Manager, key);

        JsonElement failed = await StartAsync(control, key, "slow-offer");
        Assert.False(failed.GetProperty("succeeded").GetBoolean());
        Assert.Equal("webrtc-unavailable", failed.GetProperty("code").GetString());
        Assert.True(timedOut.Disposed);
        await CompleteSessionAsync(control, key, "after-slow-offer");
        Assert.False(replacement.Disposed);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task OfferExpiryUsesElapsedTimeEvenWhenTheSystemClockChanges(bool delayPastDeadline)
    {
        AppPermissionSettings.Save(AppPermissionSettings.Load() with { AllowPhoneWebcam = true });
        var time = new WebcamTimeProvider();
        var peer = new FakePhoneWebcamPeer();
        await using var fixture = await WebHostFixture.StartAsync(
            phoneWebcamFeature: new InstalledPhoneWebcamFeature(),
            phoneWebcamPeerFactory: new FakePhoneWebcamPeerFactory(peer),
            phoneWebcamTimeProvider: time);
        using var key = new PairingTestKey();
        using WebSocket control = await ConnectAsync(fixture.WebHost);
        await PairAsync(control, fixture.Manager, key);

        const string operationId = "offer-across-clock-change";
        JsonElement start = await StartAsync(control, key, operationId);
        string offerHash = HashSdp(start.GetProperty("offerSdp").GetString()!);
        time.UtcOffset = TimeSpan.FromHours(delayPastDeadline ? -1 : 1);
        if (delayPastDeadline)
            time.AdvanceTimestamp(TimeSpan.FromSeconds(21));
        JsonElement answer = await SendUntilTypeAsync(control, new
        {
            type = "phone.webcam.answer",
            operationId,
            answerSdp = FakePhoneWebcamPeer.Answer,
            clientSignature = key.SignPayload(PhoneWebcamCoordinator.AnswerTranscript(
                "client-webcam", operationId, offerHash, HashSdp(FakePhoneWebcamPeer.Answer)))
        }, "phone.webcam.answer.result");

        Assert.Equal(!delayPastDeadline, answer.GetProperty("succeeded").GetBoolean());
        Assert.Equal(delayPastDeadline, peer.Disposed);
    }

    [Fact]
    public async Task UnexpectedAnswerFailureDisposesThePeerAndAllowsRetry()
    {
        AppPermissionSettings.Save(AppPermissionSettings.Load() with { AllowPhoneWebcam = true });
        var broken = new FakePhoneWebcamPeer(applyAnswer: _ => throw new EntryPointNotFoundException("Injected native error."));
        var replacement = new FakePhoneWebcamPeer();
        await using var fixture = await WebHostFixture.StartAsync(
            phoneWebcamFeature: new InstalledPhoneWebcamFeature(),
            phoneWebcamPeerFactory: new QueuePhoneWebcamPeerFactory(broken, replacement));
        using var key = new PairingTestKey();
        using WebSocket control = await ConnectAsync(fixture.WebHost);
        await PairAsync(control, fixture.Manager, key);

        const string operationId = "unexpected-answer-failure";
        JsonElement start = await StartAsync(control, key, operationId);
        string offerHash = HashSdp(start.GetProperty("offerSdp").GetString()!);
        JsonElement answer = await SendUntilTypeAsync(control, new
        {
            type = "phone.webcam.answer",
            operationId,
            answerSdp = FakePhoneWebcamPeer.Answer,
            clientSignature = key.SignPayload(PhoneWebcamCoordinator.AnswerTranscript(
                "client-webcam", operationId, offerHash, HashSdp(FakePhoneWebcamPeer.Answer)))
        }, "phone.webcam.answer.result");

        Assert.Equal("webrtc-unavailable", answer.GetProperty("code").GetString());
        Assert.True(broken.Disposed);
        await CompleteSessionAsync(control, key, "after-unexpected-answer-failure");
        Assert.False(replacement.Disposed);
    }

    [Fact]
    public async Task FailingActivityNotificationDoesNotReserveAnOfferThePhoneNeverReceived()
    {
        AppPermissionSettings.Save(AppPermissionSettings.Load() with { AllowPhoneWebcam = true });
        var first = new FakePhoneWebcamPeer();
        var replacement = new FakePhoneWebcamPeer();
        await using var feature = CreateInstalledFeature();
        await using var fixture = await WebHostFixture.StartAsync(
            phoneWebcamFeature: feature,
            phoneWebcamPeerFactory: new QueuePhoneWebcamPeerFactory(first, replacement));
        using var key = new PairingTestKey();
        using WebSocket control = await ConnectAsync(fixture.WebHost);
        await PairAsync(control, fixture.Manager, key);
        fixture.WebHost.PhoneWebcamActivityChanged += FailNotification;
        try
        {
            JsonElement failed = await StartAsync(control, key, "notification-failed");
            Assert.False(failed.GetProperty("succeeded").GetBoolean());
            Assert.Equal("webrtc-unavailable", failed.GetProperty("code").GetString());
            Assert.True(first.Disposed);
            Assert.Equal("idle", feature.Activity.State);
        }
        finally
        {
            fixture.WebHost.PhoneWebcamActivityChanged -= FailNotification;
        }

        await CompleteSessionAsync(control, key, "after-notification-failed");
        Assert.False(replacement.Disposed);

        static void FailNotification(object? sender, PhoneWebcamActivityChangedEventArgs args) =>
            throw new InvalidOperationException("Injected activity notification failure.");
    }

    [Fact]
    public async Task RevokingPermissionCancelsOfferCreationBeforeDisposingItsPeer()
    {
        AppPermissionSettings.Save(AppPermissionSettings.Load() with { AllowPhoneWebcam = true });
        var creationStarted = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var tokenCanceled = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var releaseCreation = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var peer = new FakePhoneWebcamPeer(createOffer: async cancellationToken =>
        {
            using var registration = cancellationToken.Register(() => tokenCanceled.TrySetResult());
            creationStarted.TrySetResult();
            await releaseCreation.Task;
            return FakePhoneWebcamPeer.Offer;
        });
        await using var fixture = await WebHostFixture.StartAsync(
            phoneWebcamFeature: new InstalledPhoneWebcamFeature(),
            phoneWebcamPeerFactory: new FakePhoneWebcamPeerFactory(peer));
        using var key = new PairingTestKey();
        using WebSocket control = await ConnectAsync(fixture.WebHost);
        try
        {
            await PairAsync(control, fixture.Manager, key);
            await SendAsync(control, CreateStartRequest(key, "revoked-during-offer"));
            using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(5));
            await creationStarted.Task.WaitAsync(deadline.Token);
            fixture.Manager.SetDevicePermission("client-webcam", DevicePermissionKind.PhoneWebcam, false);
            await tokenCanceled.Task.WaitAsync(deadline.Token);
            Assert.False(peer.Disposed);

            releaseCreation.TrySetResult();
            JsonElement failed = await ReceiveUntilTypeAsync(control, "phone.webcam.start.result");
            Assert.False(failed.GetProperty("succeeded").GetBoolean());
            Assert.True(peer.Disposed);
        }
        finally
        {
            releaseCreation.TrySetResult();
        }
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task ThrowingCancellationCallbackCannotInterruptPeerRetirement(bool hostStop)
    {
        AppPermissionSettings.Save(AppPermissionSettings.Load() with { AllowPhoneWebcam = true });
        var entered = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var held = new TaskCompletionSource<string>(TaskCreationOptions.RunContinuationsAsynchronously);
        var callbackFailed = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var broken = new FakePhoneWebcamPeer(createOffer: async cancellationToken =>
        {
            Task<string> wait = held.Task.WaitAsync(cancellationToken);
            using var registered = cancellationToken.Register(() =>
            {
                callbackFailed.TrySetResult();
                throw new InvalidOperationException("Injected cancellation callback failure.");
            });
            entered.TrySetResult();
            return await wait;
        });
        var replacement = new FakePhoneWebcamPeer();
        await using var fixture = await WebHostFixture.StartAsync(
            phoneWebcamFeature: new InstalledPhoneWebcamFeature(),
            phoneWebcamPeerFactory: new QueuePhoneWebcamPeerFactory(broken, replacement));
        using var key = new PairingTestKey();
        using WebSocket control = await ConnectAsync(fixture.WebHost);
        try
        {
            await PairAsync(control, fixture.Manager, key);
            await SendAsync(control, CreateStartRequest(key, "webcam-cancellation-failure"));
            await entered.Task.WaitAsync(TimeSpan.FromSeconds(5));
            if (hostStop)
            {
                await fixture.WebHost.StopPhoneWebcamFromHostAsync("client-webcam").WaitAsync(TimeSpan.FromSeconds(5));
                Assert.False((await ReceiveUntilTypeAsync(control, "phone.webcam.start.result")).GetProperty("succeeded").GetBoolean());
            }
            else
            {
                JsonElement stop = await SendUntilTypeAsync(control, new
                {
                    type = "phone.webcam.stop",
                    operationId = "webcam-cancel-stop"
                }, "phone.webcam.stop.result");
                Assert.True(stop.GetProperty("succeeded").GetBoolean());
            }

            Assert.True(callbackFailed.Task.IsCompletedSuccessfully);
            Assert.True(broken.Disposed);
            await CompleteSessionAsync(control, key, "webcam-after-cancellation-failure");
            Assert.False(replacement.Disposed);
        }
        finally
        {
            held.TrySetResult(FakePhoneWebcamPeer.Offer);
        }
    }

    [Fact]
    public async Task PermissionRevocationStopsTheActiveSession()
    {
        HostPermissionSet originalPermissions = AppPermissionSettings.Load();
        try
        {
            AppPermissionSettings.Save(originalPermissions with { AllowPhoneWebcam = true });
            var peer = new FakePhoneWebcamPeer();
            await using var fixture = await WebHostFixture.StartAsync(
                phoneWebcamFeature: new InstalledPhoneWebcamFeature(),
                phoneWebcamPeerFactory: new FakePhoneWebcamPeerFactory(peer));
            using var reconnectKey = new PairingTestKey();
            using WebSocket control = await ConnectAsync(fixture.WebHost);
            await PairAsync(control, fixture.Manager, reconnectKey);
            const string operationId = "webcam-revoke-1";
            JsonElement start = await SendUntilTypeAsync(control, new
            {
                type = "phone.webcam.start",
                operationId,
                captureWidth = 1920,
                captureHeight = 1080,
                captureFps = 30,
                useMicrophone = false,
                clientSignature = reconnectKey.SignPayload(PhoneWebcamCoordinator.StartTranscript("client-webcam", operationId, 1920, 1080, 30, false))
            }, "phone.webcam.start.result");
            string offerHash = HashSdp(start.GetProperty("offerSdp").GetString()!);
            _ = await SendUntilTypeAsync(control, new
            {
                type = "phone.webcam.answer",
                operationId,
                answerSdp = FakePhoneWebcamPeer.Answer,
                clientSignature = reconnectKey.SignPayload(PhoneWebcamCoordinator.AnswerTranscript("client-webcam", operationId, offerHash, HashSdp(FakePhoneWebcamPeer.Answer)))
            }, "phone.webcam.answer.result");

            fixture.Manager.SetDevicePermission("client-webcam", DevicePermissionKind.PhoneWebcam, false);
            JsonElement ended = await ReceiveUntilTypeAsync(control, "phone.webcam.ended");
            Assert.Equal("permission-revoked", ended.GetProperty("reason").GetString());
            Assert.True(peer.Disposed);
        }
        finally
        {
            AppPermissionSettings.Save(originalPermissions);
        }
    }

    [Fact]
    public async Task InvalidStartProofIsRejectedBeforeCreatingNativeWebRtcState()
    {
        HostPermissionSet originalPermissions = AppPermissionSettings.Load();
        try
        {
            AppPermissionSettings.Save(originalPermissions with { AllowPhoneWebcam = true });
            var factory = new QueuePhoneWebcamPeerFactory();
            await using var fixture = await WebHostFixture.StartAsync(
                phoneWebcamFeature: new InstalledPhoneWebcamFeature(),
                phoneWebcamPeerFactory: factory);
            using var reconnectKey = new PairingTestKey();
            using WebSocket control = await ConnectAsync(fixture.WebHost);
            await PairAsync(control, fixture.Manager, reconnectKey);

            JsonElement result = await SendUntilTypeAsync(control, new
            {
                type = "phone.webcam.start",
                operationId = "webcam-invalid-proof",
                captureWidth = 1920,
                captureHeight = 1080,
                captureFps = 30,
                useMicrophone = false,
                clientSignature = "invalid"
            }, "phone.webcam.start.result");

            Assert.False(result.GetProperty("succeeded").GetBoolean());
            Assert.Equal("invalid-proof", result.GetProperty("code").GetString());
            Assert.Equal(0, factory.CreateCount);
        }
        finally
        {
            AppPermissionSettings.Save(originalPermissions);
        }
    }

    [Fact]
    public async Task SecondStartIsRejectedWithoutReplacingTheOriginalPendingSession()
    {
        HostPermissionSet originalPermissions = AppPermissionSettings.Load();
        try
        {
            AppPermissionSettings.Save(originalPermissions with { AllowPhoneWebcam = true });
            var firstPeer = new FakePhoneWebcamPeer();
            var factory = new QueuePhoneWebcamPeerFactory(firstPeer);
            await using var fixture = await WebHostFixture.StartAsync(
                phoneWebcamFeature: new InstalledPhoneWebcamFeature(),
                phoneWebcamPeerFactory: factory);
            using var reconnectKey = new PairingTestKey();
            using WebSocket control = await ConnectAsync(fixture.WebHost);
            await PairAsync(control, fixture.Manager, reconnectKey);

            JsonElement first = await StartAsync(control, reconnectKey, "webcam-first");
            JsonElement second = await StartAsync(control, reconnectKey, "webcam-second");

            Assert.True(first.GetProperty("succeeded").GetBoolean());
            Assert.False(second.GetProperty("succeeded").GetBoolean());
            Assert.Equal("busy", second.GetProperty("code").GetString());
            Assert.False(firstPeer.Disposed);
            Assert.Equal(1, factory.CreateCount);
        }
        finally
        {
            AppPermissionSettings.Save(originalPermissions);
        }
    }

    [Fact]
    public async Task InvalidAnswerProofDisposesThePendingNativePeer()
    {
        HostPermissionSet originalPermissions = AppPermissionSettings.Load();
        try
        {
            AppPermissionSettings.Save(originalPermissions with { AllowPhoneWebcam = true });
            var peer = new FakePhoneWebcamPeer();
            await using var feature = CreateInstalledFeature();
            await using var fixture = await WebHostFixture.StartAsync(
                phoneWebcamFeature: feature,
                phoneWebcamPeerFactory: new FakePhoneWebcamPeerFactory(peer));
            using var reconnectKey = new PairingTestKey();
            using WebSocket control = await ConnectAsync(fixture.WebHost);
            await PairAsync(control, fixture.Manager, reconnectKey);
            const string operationId = "webcam-invalid-answer-proof";
            JsonElement started = await StartAsync(control, reconnectKey, operationId);
            Assert.True(started.GetProperty("succeeded").GetBoolean());
            Assert.Equal("connecting", feature.Activity.State);

            JsonElement answer = await SendUntilTypeAsync(control, new
            {
                type = "phone.webcam.answer",
                operationId,
                answerSdp = FakePhoneWebcamPeer.Answer,
                clientSignature = "invalid"
            }, "phone.webcam.answer.result");

            Assert.False(answer.GetProperty("succeeded").GetBoolean());
            Assert.Equal("invalid-proof", answer.GetProperty("code").GetString());
            Assert.True(peer.Disposed);
            Assert.Equal("idle", feature.Activity.State);
        }
        finally
        {
            AppPermissionSettings.Save(originalPermissions);
        }
    }

    [Fact]
    public async Task DisconnectingAnOlderSocketDoesNotStopTheNewerOwnedSession()
    {
        HostPermissionSet originalPermissions = AppPermissionSettings.Load();
        try
        {
            AppPermissionSettings.Save(originalPermissions with { AllowPhoneWebcam = true });
            var peer = new FakePhoneWebcamPeer();
            await using var fixture = await WebHostFixture.StartAsync(
                phoneWebcamFeature: new InstalledPhoneWebcamFeature(),
                phoneWebcamPeerFactory: new FakePhoneWebcamPeerFactory(peer));
            using var reconnectKey = new PairingTestKey();
            using WebSocket older = await ConnectAsync(fixture.WebHost);
            await PairAsync(older, fixture.Manager, reconnectKey);
            using WebSocket newer = await ConnectAsync(fixture.WebHost);
            await ReconnectAsync(newer, reconnectKey);

            const string operationId = "webcam-newer-socket";
            JsonElement start = await StartAsync(newer, reconnectKey, operationId);
            string offerHash = HashSdp(start.GetProperty("offerSdp").GetString()!);
            JsonElement answer = await SendUntilTypeAsync(newer, new
            {
                type = "phone.webcam.answer",
                operationId,
                answerSdp = FakePhoneWebcamPeer.Answer,
                clientSignature = reconnectKey.SignPayload(PhoneWebcamCoordinator.AnswerTranscript(
                    "client-webcam",
                    operationId,
                    offerHash,
                    HashSdp(FakePhoneWebcamPeer.Answer)))
            }, "phone.webcam.answer.result");
            Assert.True(answer.GetProperty("succeeded").GetBoolean());

            await older.CloseAsync(WebSocketCloseStatus.NormalClosure, "older socket closed", CancellationToken.None);
            await Task.Delay(100);
            Assert.False(peer.Disposed);

            JsonElement stopped = await SendUntilTypeAsync(newer, new
            {
                type = "phone.webcam.stop",
                operationId = "webcam-newer-stop"
            }, "phone.webcam.stop.result");
            Assert.True(stopped.GetProperty("succeeded").GetBoolean());
            Assert.True(peer.Disposed);
        }
        finally
        {
            AppPermissionSettings.Save(originalPermissions);
        }
    }

    [Fact]
    public async Task PermissionStopDuringAnswerWaitsForNativePeerUseToFinish()
    {
        HostPermissionSet originalPermissions = AppPermissionSettings.Load();
        using var applyEntered = new ManualResetEventSlim();
        using var continueApply = new ManualResetEventSlim();
        try
        {
            AppPermissionSettings.Save(originalPermissions with { AllowPhoneWebcam = true });
            var peer = new FakePhoneWebcamPeer(applyAnswer: _ =>
            {
                applyEntered.Set();
                continueApply.Wait(TimeSpan.FromSeconds(5));
            });
            await using var fixture = await WebHostFixture.StartAsync(
                phoneWebcamFeature: new InstalledPhoneWebcamFeature(),
                phoneWebcamPeerFactory: new FakePhoneWebcamPeerFactory(peer));
            using var reconnectKey = new PairingTestKey();
            using WebSocket control = await ConnectAsync(fixture.WebHost);
            await PairAsync(control, fixture.Manager, reconnectKey);
            const string operationId = "webcam-answer-race";
            JsonElement start = await StartAsync(control, reconnectKey, operationId);
            string offerHash = HashSdp(start.GetProperty("offerSdp").GetString()!);
            await SendAsync(control, new
            {
                type = "phone.webcam.answer",
                operationId,
                answerSdp = FakePhoneWebcamPeer.Answer,
                clientSignature = reconnectKey.SignPayload(PhoneWebcamCoordinator.AnswerTranscript(
                    "client-webcam", operationId, offerHash, HashSdp(FakePhoneWebcamPeer.Answer)))
            });
            Assert.True(applyEntered.Wait(TimeSpan.FromSeconds(2)));

            JsonElement status = await SendUntilTypeAsync(control, new { type = "status.get" }, "status");
            Assert.True(status.GetProperty("connected").GetBoolean());
            fixture.Manager.SetDevicePermission("client-webcam", DevicePermissionKind.PhoneWebcam, false);
            Task secondStop = fixture.WebHost.StopPhoneWebcamFromHostAsync("client-webcam");
            Assert.False(secondStop.IsCompleted);
            Assert.False(peer.Disposed);
            continueApply.Set();

            JsonElement answer = await ReceiveUntilTypeAsync(control, "phone.webcam.answer.result");
            Assert.False(answer.GetProperty("succeeded").GetBoolean());
            await secondStop.WaitAsync(TimeSpan.FromSeconds(2));
            Assert.True(peer.Disposed);
        }
        finally
        {
            continueApply.Set();
            AppPermissionSettings.Save(originalPermissions);
        }
    }

    [Fact]
    public async Task DelayedOldTerminalEventIsCorrelatedAndCannotTargetTheReplacementOperation()
    {
        HostPermissionSet originalPermissions = AppPermissionSettings.Load();
        var releaseOldDispose = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        int stopThread = 0;
        int stopReturned = 0;
        bool disposedInline = false;
        try
        {
            AppPermissionSettings.Save(originalPermissions with { AllowPhoneWebcam = true });
            var oldPeer = new FakePhoneWebcamPeer(dispose: async () =>
            {
                disposedInline = Environment.CurrentManagedThreadId == stopThread && Volatile.Read(ref stopReturned) == 0;
                await releaseOldDispose.Task;
            });
            var newPeer = new FakePhoneWebcamPeer();
            await using var feature = CreateInstalledFeature();
            await using var fixture = await WebHostFixture.StartAsync(
                phoneWebcamFeature: feature,
                phoneWebcamPeerFactory: new QueuePhoneWebcamPeerFactory(oldPeer, newPeer));
            using var reconnectKey = new PairingTestKey();
            using WebSocket control = await ConnectAsync(fixture.WebHost);
            await PairAsync(control, fixture.Manager, reconnectKey);
            await CompleteSessionAsync(control, reconnectKey, "webcam-old");

            stopThread = Environment.CurrentManagedThreadId;
            oldPeer.Stop();
            Volatile.Write(ref stopReturned, 1);
            Assert.Equal("transport-lost", feature.Activity.State);
            await CompleteSessionAsync(control, reconnectKey, "webcam-new");
            string replacementActivity = feature.Activity.State;
            Assert.Equal("connecting", replacementActivity);
            releaseOldDispose.TrySetResult();

            JsonElement ended = await ReceiveUntilTypeAsync(control, "phone.webcam.ended");
            Assert.Equal("webcam-old", ended.GetProperty("operationId").GetString());
            Assert.False(disposedInline);
            Assert.False(newPeer.Disposed);
            Assert.Equal(replacementActivity, feature.Activity.State);
        }
        finally
        {
            releaseOldDispose.TrySetResult();
            AppPermissionSettings.Save(originalPermissions);
        }
    }

    [Fact]
    public async Task RetiredReceiveCallbacksCannotPublishVideoWhileTheOldPeerCloses()
    {
        AppPermissionSettings.Save(AppPermissionSettings.Load() with { AllowPhoneWebcam = true });
        var releaseOldDispose = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var oldPeer = new FakePhoneWebcamPeer(dispose: async () => await releaseOldDispose.Task);
        var newPeer = new FakePhoneWebcamPeer();
        var feature = new InstalledPhoneWebcamFeature();
        await using var fixture = await WebHostFixture.StartAsync(
            phoneWebcamFeature: feature,
            phoneWebcamPeerFactory: new QueuePhoneWebcamPeerFactory(oldPeer, newPeer));
        using var key = new PairingTestKey();
        using WebSocket control = await ConnectAsync(fixture.WebHost);
        try
        {
            await PairAsync(control, fixture.Manager, key);
            await CompleteSessionAsync(control, key, "retiring-video");
            Action<ReadOnlySpan<byte>, uint, bool> receiveLate = oldPeer.CaptureReceiver();
            byte[] frame = PhoneWebcamFeatureTests.ReadAccessUnit("chromium-bear-320x192-baseline-keyframe.h264.b64");
            receiveLate(frame, 100, false);
            using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(5));
            Assert.Equal(100UL, await feature.PublishedVideo.Reader.ReadAsync(deadline.Token));

            oldPeer.Stop();
            receiveLate(frame, 200, false);
            await CompleteSessionAsync(control, key, "replacement-video");
            newPeer.CaptureReceiver()(frame, 300, false);
            Assert.Equal(300UL, await feature.PublishedVideo.Reader.ReadAsync(deadline.Token));
            releaseOldDispose.TrySetResult();
            JsonElement ended = await ReceiveUntilTypeAsync(control, "phone.webcam.ended");
            Assert.Equal("retiring-video", ended.GetProperty("operationId").GetString());
            Assert.False(feature.PublishedVideo.Reader.TryRead(out _));
        }
        finally
        {
            releaseOldDispose.TrySetResult();
        }
    }

    [Fact]
    public async Task PeerDisposalFailureStillReportsTheTerminalEventAndAllowsReplacement()
    {
        AppPermissionSettings.Save(AppPermissionSettings.Load() with { AllowPhoneWebcam = true });
        var oldPeer = new FakePhoneWebcamPeer(dispose: () => ValueTask.FromException(new IOException("Injected peer cleanup failure.")));
        var newPeer = new FakePhoneWebcamPeer();
        await using var fixture = await WebHostFixture.StartAsync(
            phoneWebcamFeature: new InstalledPhoneWebcamFeature(),
            phoneWebcamPeerFactory: new QueuePhoneWebcamPeerFactory(oldPeer, newPeer));
        using var key = new PairingTestKey();
        using WebSocket control = await ConnectAsync(fixture.WebHost);
        await PairAsync(control, fixture.Manager, key);
        await CompleteSessionAsync(control, key, "broken-peer-cleanup");
        oldPeer.Stop();
        JsonElement ended = await ReceiveUntilTypeAsync(control, "phone.webcam.ended");
        Assert.Equal("broken-peer-cleanup", ended.GetProperty("operationId").GetString());
        Assert.Equal("transport-lost", ended.GetProperty("reason").GetString());
        await CompleteSessionAsync(control, key, "after-cleanup-failure");
        Assert.False(newPeer.Disposed);
    }

    [Fact]
    public async Task RemovalRejectsNewSessionsBeforeWaitingForNativeCleanup()
    {
        HostPermissionSet originalPermissions = AppPermissionSettings.Load();
        var setup = new BlockingRemovalPhoneWebcamSetup();
        try
        {
            AppPermissionSettings.Save(originalPermissions with { AllowPhoneWebcam = true });
            await using var feature = CreateInstalledFeature(setup);
            var peerFactory = new QueuePhoneWebcamPeerFactory();
            await using var fixture = await WebHostFixture.StartAsync(
                phoneWebcamFeature: feature,
                phoneWebcamPeerFactory: peerFactory);
            using var reconnectKey = new PairingTestKey();
            using WebSocket control = await ConnectAsync(fixture.WebHost);
            await PairAsync(control, fixture.Manager, reconnectKey);

            Task<PhoneWebcamFeatureStatus> removal = feature.RemoveAsync();
            await setup.RemoveEntered.Task.WaitAsync(TimeSpan.FromSeconds(2));
            JsonElement start = await StartAsync(control, reconnectKey, "webcam-during-remove");

            Assert.False(start.GetProperty("succeeded").GetBoolean());
            Assert.Equal("permission-denied", start.GetProperty("code").GetString());
            Assert.Equal(0, peerFactory.CreateCount);
            setup.CompleteRemove();
            Assert.Equal(PhoneWebcamFeatureState.NotInstalled, (await removal).State);
        }
        finally
        {
            setup.CompleteRemove();
            AppPermissionSettings.Save(originalPermissions);
        }
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task StopAllWaitsForPeerAlreadyRetiring(bool active)
    {
        AppPermissionSettings.Save(AppPermissionSettings.Load() with { AllowPhoneWebcam = true });
        using var store = new TempPairingStore();
        using var identity = ScreenViewHostIdentity.CreateEphemeral();
        var manager = new PairingManager(store.Store, identity);
        using var key = new PairingTestKey();
        const string clientId = "client-webcam";
        const string operationId = "retiring-webcam";
        Assert.True(manager.AcceptPairing(clientId, "Test phone", manager.CreatePairingToken(),
            reconnectPublicKey: key.PublicKey).Accepted);
        var feature = new InstalledPhoneWebcamFeature();
        var status = new HostStatusPayloadFactory(manager, null!, null!, null!, null!, null!, null!, null!,
            null!, null!, null!, null!, null!, null!, null!, getPhoneWebcamStatus: () => feature.Status);
        var disposalEntered = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var releaseDispose = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var peer = new FakePhoneWebcamPeer(dispose: async () =>
        {
            disposalEntered.TrySetResult();
            await releaseDispose.Task;
        });
        await using var coordinator = new PhoneWebcamCoordinator(manager, status, feature, new FakePhoneWebcamPeerFactory(peer));
        var owner = new object();
        string signature = key.SignPayload(PhoneWebcamCoordinator.StartTranscript(clientId, operationId, 1920, 1080, 30, false));
        PhoneWebcamStartResult offer = await coordinator.StartAsync(owner, clientId, operationId, 1920, 1080, 30, false,
            signature, null, CancellationToken.None);
        Assert.True(offer.Succeeded);
        if (active)
        {
            signature = key.SignPayload(PhoneWebcamCoordinator.AnswerTranscript(clientId, operationId,
                HashSdp(offer.OfferSdp!), HashSdp(FakePhoneWebcamPeer.Answer)));
            Assert.True((await coordinator.CompleteAnswerAsync(owner, clientId, operationId, FakePhoneWebcamPeer.Answer, signature)).Succeeded);
        }

        try
        {
            Task firstStop = coordinator.StopAsync(clientId);
            await disposalEntered.Task.WaitAsync(TimeSpan.FromSeconds(2));

            Task stopAll = coordinator.StopAllAsync("host-stopped");
            Assert.False(stopAll.IsCompleted);

            releaseDispose.TrySetResult();
            await Task.WhenAll(firstStop, stopAll).WaitAsync(TimeSpan.FromSeconds(2));
            Assert.True(peer.Disposed);
        }
        finally
        {
            releaseDispose.TrySetResult();
        }
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task OnlyMicrophoneOffersWaitForThePreviousAudioDeviceToRetire(bool replacementUsesMicrophone)
    {
        AppPermissionSettings.Save(AppPermissionSettings.Load() with { AllowPhoneWebcam = true });
        using var store = new TempPairingStore();
        using var identity = ScreenViewHostIdentity.CreateEphemeral();
        var manager = new PairingManager(store.Store, identity);
        using var key = new PairingTestKey();
        const string clientId = "client-webcam";
        Assert.True(manager.AcceptPairing(clientId, "Test phone", manager.CreatePairingToken(),
            reconnectPublicKey: key.PublicKey).Accepted);
        var feature = new InstalledPhoneWebcamFeature();
        var status = new HostStatusPayloadFactory(manager, null!, null!, null!, null!, null!, null!, null!,
            null!, null!, null!, null!, null!, null!, null!, getPhoneWebcamStatus: () => feature.Status);
        var audioTarget = new PhoneWebcamAudioTarget(() => [new("cable", true, "CABLE Input", "VB-Audio Virtual Cable")]);
        Assert.True(audioTarget.Refresh().IsReady);
        var releaseAudio = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var audioRetiring = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var releasePeer = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var oldPeer = new FakePhoneWebcamPeer(dispose: async () => await releasePeer.Task);
        var devices = new WebcamMicrophoneDevices(() =>
        {
            audioRetiring.TrySetResult();
            return new ValueTask(releaseAudio.Task);
        });
        await using var coordinator = new PhoneWebcamCoordinator(manager, status, feature,
            new QueuePhoneWebcamPeerFactory(oldPeer), audioTarget, audioDevices: devices);
        var owner = new object();
        const string first = "first-microphone";
        const string second = "replacement-webcam";
        Assert.True((await Answer(first, await Start(first, true))).Succeeded);
        Assert.Equal(1, devices.Opened);
        Task retiring = coordinator.StopAsync(clientId);
        try
        {
            await audioRetiring.Task.WaitAsync(TimeSpan.FromSeconds(5));
            Task<PhoneWebcamStartResult> next = Start(second, replacementUsesMicrophone);
            if (replacementUsesMicrophone)
            {
                Assert.False(next.IsCompleted);
                Assert.Equal(1, devices.Opened);
                releaseAudio.TrySetResult();
            }

            Assert.True((await Answer(second, await next.WaitAsync(TimeSpan.FromSeconds(5)))).Succeeded);
            Assert.Equal(replacementUsesMicrophone ? 2 : 1, devices.Opened);
            Assert.False(oldPeer.Disposed);
            if (!replacementUsesMicrophone)
                Assert.False(releaseAudio.Task.IsCompleted);
        }
        finally
        {
            releaseAudio.TrySetResult();
            releasePeer.TrySetResult();
        }
        await retiring.WaitAsync(TimeSpan.FromSeconds(5));

        Task<PhoneWebcamStartResult> Start(string operationId, bool microphone) =>
            coordinator.StartAsync(owner, clientId, operationId, 1920, 1080, 30, microphone,
                key.SignPayload(PhoneWebcamCoordinator.StartTranscript(clientId, operationId, 1920, 1080, 30, microphone)),
                null, CancellationToken.None);

        Task<PhoneWebcamOperationResult> Answer(string operationId, PhoneWebcamStartResult offer)
        {
            Assert.True(offer.Succeeded);
            return coordinator.CompleteAnswerAsync(owner, clientId, operationId, FakePhoneWebcamPeer.Answer,
                key.SignPayload(PhoneWebcamCoordinator.AnswerTranscript(clientId, operationId,
                    HashSdp(offer.OfferSdp!), HashSdp(FakePhoneWebcamPeer.Answer))));
        }
    }

    [Fact]
    public async Task ARefusedAnswerFromAnOldSocketCannotStopTheCurrentSession()
    {
        AppPermissionSettings.Save(AppPermissionSettings.Load() with { AllowPhoneWebcam = true });
        using var store = new TempPairingStore();
        using var identity = ScreenViewHostIdentity.CreateEphemeral();
        var manager = new PairingManager(store.Store, identity);
        using var key = new PairingTestKey();
        const string clientId = "client-webcam";
        Assert.True(manager.AcceptPairing(clientId, "Test phone", manager.CreatePairingToken(),
            reconnectPublicKey: key.PublicKey).Accepted);
        var feature = new InstalledPhoneWebcamFeature();
        var unavailable = new PhoneWebcamFeatureStatus(PhoneWebcamFeatureState.Removing, "Removing.");
        int denyNextStatus = 0;
        var status = new HostStatusPayloadFactory(manager, null!, null!, null!, null!, null!, null!, null!,
            null!, null!, null!, null!, null!, null!, null!, getPhoneWebcamStatus: () =>
                Interlocked.Exchange(ref denyNextStatus, 0) == 1 ? unavailable : feature.Status);
        var peer = new FakePhoneWebcamPeer();
        await using var coordinator = new PhoneWebcamCoordinator(manager, status, feature, new FakePhoneWebcamPeerFactory(peer));
        var owner = new object();
        const string operationId = "current-webcam";
        PhoneWebcamStartResult offer = await coordinator.StartAsync(owner, clientId, operationId, 1920, 1080, 30, false,
            key.SignPayload(PhoneWebcamCoordinator.StartTranscript(clientId, operationId, 1920, 1080, 30, false)),
            null, CancellationToken.None);
        Assert.True(offer.Succeeded);
        Assert.True((await coordinator.CompleteAnswerAsync(owner, clientId, operationId, FakePhoneWebcamPeer.Answer,
            key.SignPayload(PhoneWebcamCoordinator.AnswerTranscript(clientId, operationId,
                HashSdp(offer.OfferSdp!), HashSdp(FakePhoneWebcamPeer.Answer))))).Succeeded);

        Volatile.Write(ref denyNextStatus, 1);
        PhoneWebcamOperationResult oldResult = await coordinator.CompleteAnswerAsync(
            new object(), clientId, "old-webcam", FakePhoneWebcamPeer.Answer, "unused-proof");
        Assert.Equal("permission-denied", oldResult.Code);
        Assert.False(peer.Disposed);
    }

    private static object CreateStartRequest(PairingTestKey reconnectKey, string operationId) =>
        new
        {
            type = "phone.webcam.start",
            operationId,
            captureWidth = 1920,
            captureHeight = 1080,
            captureFps = 30,
            useMicrophone = false,
            clientSignature = reconnectKey.SignPayload(PhoneWebcamCoordinator.StartTranscript("client-webcam", operationId, 1920, 1080, 30, false))
        };

    private static Task<JsonElement> StartAsync(WebSocket control, PairingTestKey reconnectKey, string operationId) =>
        SendUntilTypeAsync(control, CreateStartRequest(reconnectKey, operationId), "phone.webcam.start.result");

    private static async Task CompleteSessionAsync(WebSocket control, PairingTestKey reconnectKey, string operationId)
    {
        JsonElement start = await StartAsync(control, reconnectKey, operationId);
        await AnswerSessionAsync(control, reconnectKey, operationId, start);
    }

    private static async Task AnswerSessionAsync(WebSocket control, PairingTestKey reconnectKey, string operationId, JsonElement start)
    {
        string offerHash = HashSdp(start.GetProperty("offerSdp").GetString()!);
        JsonElement answer = await SendUntilTypeAsync(control, new
        {
            type = "phone.webcam.answer",
            operationId,
            answerSdp = FakePhoneWebcamPeer.Answer,
            clientSignature = reconnectKey.SignPayload(PhoneWebcamCoordinator.AnswerTranscript(
                "client-webcam", operationId, offerHash, HashSdp(FakePhoneWebcamPeer.Answer)))
        }, "phone.webcam.answer.result");
        Assert.True(answer.GetProperty("succeeded").GetBoolean());
    }

    private static async Task WaitUntilAsync(Func<bool> condition)
    {
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(2));
        while (!condition())
        {
            await Task.Delay(10, timeout.Token);
        }
    }

    private static async Task PairAsync(WebSocket control, PairingManager manager, PairingTestKey key)
    {
        JsonElement accepted = await SendAndReceiveAsync(control, new
        {
            type = "pair.hello",
            clientId = "client-webcam",
            deviceName = "Webcam test phone",
            pairToken = manager.CreatePairingToken(),
            reconnectPublicKey = key.PublicKey
        });
        Assert.Equal("pair.accepted", accepted.GetProperty("type").GetString());
        manager.SetDevicePermissionOverrides(
            "client-webcam",
            DeviceAccessProfiles.ToCompleteOverrides(AppPermissionSettings.Load()));
        using var status = JsonDocument.Parse(await ReceiveTextAsync(control));
        Assert.Equal("status", status.RootElement.GetProperty("type").GetString());
    }

    private static async Task ReconnectAsync(WebSocket control, PairingTestKey key)
    {
        JsonElement challenge = await SendAndReceiveAsync(control, new
        {
            type = "pair.hello",
            clientId = "client-webcam",
            deviceName = "Webcam test phone"
        });
        Assert.Equal("pair.challenge", challenge.GetProperty("type").GetString());
        JsonElement accepted = await SendAndReceiveAsync(control, new
        {
            type = "pair.proof",
            clientId = "client-webcam",
            signature = key.SignReconnectChallenge("client-webcam", challenge.GetProperty("challenge").GetString()!)
        });
        Assert.Equal("pair.accepted", accepted.GetProperty("type").GetString());
    }

    private static async Task<JsonElement> SendUntilTypeAsync(WebSocket socket, object payload, string expectedType)
    {
        await SendAsync(socket, payload);
        return await ReceiveUntilTypeAsync(socket, expectedType);
    }

    private static async Task<JsonElement> ReceiveUntilTypeAsync(WebSocket socket, string expectedType)
    {
        for (int attempt = 0; attempt < 8; attempt++)
        {
            using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(2));
            string text = await ReceiveTextAsync(socket, timeout.Token);
            using var document = JsonDocument.Parse(text);
            if (document.RootElement.GetProperty("type").GetString() == expectedType)
            {
                return document.RootElement.Clone();
            }
        }
        throw new InvalidOperationException($"The host did not send {expectedType}.");
    }

    private static string HashSdp(string sdp) =>
        ScreenViewHostIdentity.Base64Url(SHA256.HashData(Encoding.UTF8.GetBytes(sdp)));

    private sealed class InstalledPhoneWebcamFeature : IPhoneWebcamFeature
    {
        internal Channel<ulong> PublishedVideo { get; } = Channel.CreateBounded<ulong>(4);
        public void Publish(PhoneWebcamFrame frame)
        {
            using (frame)
            {
                PublishedVideo.Writer.TryWrite(frame.SourceTimestamp90Khz);
            }
        }
        public PhoneWebcamFeatureStatus Status { get; set; } = new(PhoneWebcamFeatureState.Installed, "Installed.");
        public PhoneWebcamActivity Activity { get; } = new("idle");
        public event EventHandler? ActivityChanged { add { } remove { } }
        public event EventHandler? StatusChanged { add { } remove { } }
        public Task<PhoneWebcamFeatureStatus> EnableAsync(CancellationToken cancellationToken = default) => Task.FromResult(Status);
        public Task<PhoneWebcamFeatureStatus> RemoveAsync(CancellationToken cancellationToken = default) => Task.FromResult(Status);
    }

    private sealed class WebcamMicrophoneDevices(Func<ValueTask> retireFirst) : IPhoneWebcamAudioDeviceFactory
    {
        private int _opened;
        internal int Opened => Volatile.Read(ref _opened);

        public Task<IPhoneWebcamAudioPlayer> CreateCablePlayerAsync(
            IPhoneWebcamAudioTarget target, NAudio.Wave.IWaveProvider source) =>
            Task.FromResult<IPhoneWebcamAudioPlayer>(new Player(Interlocked.Increment(ref _opened) == 1 ? retireFirst : null));

        public Task<IPhoneWebcamAudioRecorder> CreateCableRecorderAsync() => throw new NotSupportedException();

        public Task<IPhoneWebcamAudioPlayer> CreateDefaultPlayerAsync(NAudio.Wave.IWaveProvider source) =>
            throw new NotSupportedException();

        private sealed class Player(Func<ValueTask>? retire) : IPhoneWebcamAudioPlayer
        {
            public event EventHandler<PhoneWebcamAudioStoppedEventArgs>? Stopped { add { } remove { } }
            public void Play() { }
            public void Stop() { }
            public ValueTask DisposeAsync() => retire?.Invoke() ?? ValueTask.CompletedTask;
        }
    }

    private sealed class SuccessfulPhoneWebcamSetup : IPhoneWebcamSetup
    {
        private static readonly PhoneWebcamFeatureStatus Installed = new(
            PhoneWebcamFeatureState.Installed,
            "Installed.");

        public Task<PhoneWebcamFeatureStatus> GetStatusAsync(CancellationToken cancellationToken) => Task.FromResult(Installed);
        public Task<PhoneWebcamFeatureStatus> InstallAsync(CancellationToken cancellationToken) => Task.FromResult(Installed);
        public Task<PhoneWebcamFeatureStatus> RemoveAsync(CancellationToken cancellationToken) => Task.FromResult(Installed);
    }

    private static PhoneWebcamFeature CreateInstalledFeature(IPhoneWebcamSetup? setup = null)
    {
        string pipeName = $"voltura-air-webcam-test-{Guid.NewGuid():N}";
        var feature = new PhoneWebcamFeature(
            setup ?? new SuccessfulPhoneWebcamSetup(),
            () => new PhoneWebcamFramePipeServer(() => new NamedPipeServerStream(
                pipeName,
                PipeDirection.InOut,
                1,
                PipeTransmissionMode.Byte,
                PipeOptions.Asynchronous)));
        PhoneWebcamFeatureStatus status = feature.EnableAsync().GetAwaiter().GetResult();
        Assert.True(status.IsInstalled);
        return feature;
    }

    private sealed class BlockingRemovalPhoneWebcamSetup : IPhoneWebcamSetup
    {
        private readonly TaskCompletionSource _removeCompleted = new(TaskCreationOptions.RunContinuationsAsynchronously);
        internal TaskCompletionSource RemoveEntered { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);

        public Task<PhoneWebcamFeatureStatus> GetStatusAsync(CancellationToken cancellationToken) =>
            Task.FromResult(new PhoneWebcamFeatureStatus(PhoneWebcamFeatureState.Installed, "Installed."));

        public Task<PhoneWebcamFeatureStatus> InstallAsync(CancellationToken cancellationToken) =>
            Task.FromResult(new PhoneWebcamFeatureStatus(PhoneWebcamFeatureState.Installed, "Installed."));

        public async Task<PhoneWebcamFeatureStatus> RemoveAsync(CancellationToken cancellationToken)
        {
            RemoveEntered.TrySetResult();
            await _removeCompleted.Task.WaitAsync(cancellationToken);
            return new PhoneWebcamFeatureStatus(PhoneWebcamFeatureState.NotInstalled, "Not installed.");
        }

        internal void CompleteRemove() => _removeCompleted.TrySetResult();
    }

    private sealed class FakePhoneWebcamPeerFactory(FakePhoneWebcamPeer peer) : IPhoneWebcamWebRtcPeerFactory
    {
        public IPhoneWebcamWebRtcPeer Create(RelayTurnConfiguration? relay) => peer;
    }

    private sealed class QueuePhoneWebcamPeerFactory(params FakePhoneWebcamPeer[] peers) : IPhoneWebcamWebRtcPeerFactory
    {
        private readonly Queue<FakePhoneWebcamPeer> _peers = new(peers);
        internal int CreateCount { get; private set; }

        public IPhoneWebcamWebRtcPeer Create(RelayTurnConfiguration? relay)
        {
            CreateCount++;
            return _peers.Count > 0 ? _peers.Dequeue() : new FakePhoneWebcamPeer();
        }
    }

    private sealed class FakePhoneWebcamPeer(
        Action<string>? applyAnswer = null,
        Func<ValueTask>? dispose = null,
        bool stopWhenSubscribed = false,
        Func<CancellationToken, Task<string>>? createOffer = null,
        bool transportStopped = false) : IPhoneWebcamWebRtcPeer
    {
        internal const string Offer = "v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\na=rtpmap:96 H264/90000\r\n";
        internal const string Answer = "v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\na=rtpmap:96 H264/90000\r\n";
        public event Action<ReadOnlySpan<byte>, uint, bool>? AccessUnitReceived;
        internal Action<ReadOnlySpan<byte>, uint, bool> CaptureReceiver() =>
            AccessUnitReceived ?? throw new InvalidOperationException("The video receiver has not been subscribed.");
        private EventHandler? _stopped;
        public event EventHandler? Stopped
        {
            add
            {
                _stopped += value;
                if (stopWhenSubscribed) value?.Invoke(this, EventArgs.Empty);
            }
            remove => _stopped -= value;
        }
        public Task TrackOpen => Task.CompletedTask;
        public bool TransportStopped => transportStopped;
        internal Channel<bool> KeyFrameRequested { get; } = Channel.CreateBounded<bool>(1);
        internal bool Disposed { get; private set; }
        internal string? AppliedAnswer { get; private set; }
        public Task<string> CreateOfferAsync(CancellationToken cancellationToken) =>
            createOffer?.Invoke(cancellationToken) ?? Task.FromResult(Offer);
        public void ApplyAnswer(string answerSdp) { applyAnswer?.Invoke(answerSdp); AppliedAnswer = answerSdp; }
        public void RequestKeyFrame() => KeyFrameRequested.Writer.TryWrite(true);
        internal void Stop() => _stopped?.Invoke(this, EventArgs.Empty);
        public async ValueTask DisposeAsync()
        {
            if (dispose is not null)
            {
                await dispose();
            }
            Disposed = true;
        }
    }

    private sealed class WebcamTimeProvider : TimeProvider
    {
        private long _timestamp;
        private ManualTimer? _timer;
        internal TaskCompletionSource TimerReady { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        internal bool TimerDisposed => _timer?.Disposed == true;
        public override long TimestampFrequency => TimeSpan.TicksPerSecond;
        public override long GetTimestamp() => Interlocked.Read(ref _timestamp);
        public override DateTimeOffset GetUtcNow() => base.GetUtcNow() + UtcOffset;
        internal TimeSpan UtcOffset { get; set; }

        public override ITimer CreateTimer(TimerCallback callback, object? state, TimeSpan dueTime, TimeSpan period)
        {
            var timer = new ManualTimer(callback, state);
            _timer = timer;
            TimerReady.TrySetResult();
            return timer;
        }

        internal void AdvanceTimestamp(TimeSpan time) => Interlocked.Add(ref _timestamp, time.Ticks);

        internal void Advance(TimeSpan time)
        {
            AdvanceTimestamp(time);
            _timer?.Tick();
        }

        private sealed class ManualTimer(TimerCallback callback, object? state) : ITimer
        {
            private int _disposed;
            internal bool Disposed => Volatile.Read(ref _disposed) != 0;
            internal void Tick() { if (!Disposed) callback(state); }
            public bool Change(TimeSpan dueTime, TimeSpan period) => !Disposed;
            public void Dispose() => Volatile.Write(ref _disposed, 1);
            public ValueTask DisposeAsync() { Dispose(); return ValueTask.CompletedTask; }
        }
    }
}
