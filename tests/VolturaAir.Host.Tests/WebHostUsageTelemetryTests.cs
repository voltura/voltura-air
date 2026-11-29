using VolturaAir.Host.Features.UsageTelemetry;

namespace VolturaAir.Host.Tests;

[Collection(AppPermissionSettingsCollection.Name)]
public sealed class WebHostUsageTelemetryTests : WebHostServiceTestBase
{
    [Theory]
    [InlineData((int)UsageConnectionMethod.StandardLocal, false, DeviceConnectionMethod.StandardLocal)]
    [InlineData((int)UsageConnectionMethod.StandardLocal, true, DeviceConnectionMethod.StandardLocal)]
    [InlineData((int)UsageConnectionMethod.EnhancedDirect, false, DeviceConnectionMethod.EnhancedDirect)]
    [InlineData((int)UsageConnectionMethod.EnhancedDirect, true, DeviceConnectionMethod.DebugDirect)]
    [InlineData((int)UsageConnectionMethod.Relay, false, DeviceConnectionMethod.CloudRelay)]
    [InlineData((int)UsageConnectionMethod.Relay, true, DeviceConnectionMethod.CloudRelay)]
    public void DeviceConnectionMethodUsesTransportAndExistingDevelopmentHostState(
        int transportValue,
        bool developmentHost,
        DeviceConnectionMethod expected)
    {
        Assert.Equal(
            expected,
            WebSocketSessionHandler.ResolveDeviceConnectionMethod(
                (UsageConnectionMethod)transportValue,
                developmentHost));
    }

    [Fact]
    public async Task AuthenticatedSessionRecordsItsTransportAndEachFeatureContextOnce()
    {
        var recorder = new RecordingUsageTelemetry();
        await using var fixture = await WebHostFixture.StartAsync(usageTelemetry: recorder);
        using var key = new PairingTestKey();
        using var socket = await ConnectAsync(fixture.WebHost);
        var clientId = $"client-{Guid.NewGuid():N}";

        var accepted = await SendAndReceiveAsync(socket, new
        {
            type = "pair.hello",
            clientId,
            deviceName = "Phone",
            pairToken = fixture.Manager.CreatePairingToken(),
            reconnectPublicKey = key.PublicKey
        });
        Assert.Equal("pair.accepted", accepted.GetProperty("type").GetString());

        await SendAsync(socket, new { type = "pointer.move", dx = 1, dy = 1, inputContext = "trackpad" });
        await SendAsync(socket, new { type = "pointer.move", dx = 2, dy = 2, inputContext = "trackpad" });
        await SendAsync(socket, new { type = "keyboard.text", text = "never recorded", inputContext = "dictation" });
        await SendAsync(socket, new { type = "keyboard.special", key = "MediaPlayPause", inputContext = "media-controls" });
        await SendAsync(socket, new { type = "keyboard.special", key = "Enter" });
        var pong = await SendAndReceiveAsync(socket, new { type = "health.ping" });

        Assert.Equal("health.pong", pong.GetProperty("type").GetString());
        Assert.Equal([UsageConnectionMethod.StandardLocal], recorder.Connections);
        Assert.Equal([UsageFeature.Trackpad, UsageFeature.Dictation, UsageFeature.MediaControls], recorder.Features);
    }

    [Fact]
    public async Task DisabledRecorderIsNeverCalled()
    {
        var recorder = new RecordingUsageTelemetry { IsEnabled = false };
        await using var fixture = await WebHostFixture.StartAsync(usageTelemetry: recorder);
        using var key = new PairingTestKey();
        using var socket = await ConnectAsync(fixture.WebHost);

        _ = await SendAndReceiveAsync(socket, new
        {
            type = "pair.hello",
            clientId = $"client-{Guid.NewGuid():N}",
            deviceName = "Phone",
            pairToken = fixture.Manager.CreatePairingToken(),
            reconnectPublicKey = key.PublicKey
        });
        await SendAsync(socket, new { type = "pointer.move", dx = 1, dy = 1, inputContext = "gyro-mouse" });
        _ = await SendAndReceiveAsync(socket, new { type = "health.ping" });

        Assert.Empty(recorder.Connections);
        Assert.Empty(recorder.Features);
    }

    [Fact]
    public async Task DisableImmediatelyResetsTheLiveSessionAndReenableRecordsAFeatureOnceAgain()
    {
        var recorder = new RecordingUsageTelemetry();
        await using var fixture = await WebHostFixture.StartAsync(usageTelemetry: recorder);
        using var key = new PairingTestKey();
        using var socket = await ConnectAsync(fixture.WebHost);

        _ = await SendAndReceiveAsync(socket, new
        {
            type = "pair.hello",
            clientId = $"client-{Guid.NewGuid():N}",
            deviceName = "Phone",
            pairToken = fixture.Manager.CreatePairingToken(),
            reconnectPublicKey = key.PublicKey
        });
        await SendAsync(socket, new { type = "pointer.move", dx = 1, dy = 1, inputContext = "trackpad" });
        _ = await SendAndReceiveAsync(socket, new { type = "health.ping" });

        var stateBeforeDisable = recorder.ReadSessionState();
        Assert.NotEqual(0, stateBeforeDisable.Generation);
        Assert.NotEqual(0, stateBeforeDisable.Features);

        recorder.SetEnabled(false);
        var stateAfterDisable = recorder.ReadSessionState();
        Assert.Equal(0, stateAfterDisable.Generation);
        Assert.Equal(0, stateAfterDisable.Features);
        await SendAsync(socket, new { type = "pointer.move", dx = 2, dy = 2, inputContext = "trackpad" });
        _ = await SendAndReceiveAsync(socket, new { type = "health.ping" });
        recorder.SetEnabled(true);
        await SendAsync(socket, new { type = "pointer.move", dx = 3, dy = 3, inputContext = "trackpad" });
        await SendAsync(socket, new { type = "pointer.move", dx = 4, dy = 4, inputContext = "trackpad" });
        _ = await SendAndReceiveAsync(socket, new { type = "health.ping" });

        Assert.Equal([UsageFeature.Trackpad, UsageFeature.Trackpad], recorder.Features);
    }

    [Fact]
    public async Task CommandCapturedBeforeIdentityRotationCannotRecordIntoTheReplacementGeneration()
    {
        var recorder = new RecordingUsageTelemetry();
        await using var fixture = await WebHostFixture.StartAsync(usageTelemetry: recorder);
        using var key = new PairingTestKey();
        using var socket = await ConnectAsync(fixture.WebHost);

        _ = await SendAndReceiveAsync(socket, new
        {
            type = "pair.hello",
            clientId = $"client-{Guid.NewGuid():N}",
            deviceName = "Phone",
            pairToken = fixture.Manager.CreatePairingToken(),
            reconnectPublicKey = key.PublicKey
        });
        recorder.PauseNextTokenCapture();
        await SendAsync(socket, new { type = "pointer.move", dx = 1, dy = 1, inputContext = "trackpad" });
        await recorder.WaitForPausedCaptureAsync();

        recorder.SetEnabled(false);
        recorder.SetEnabled(true);
        recorder.ReleaseTokenCapture();
        _ = await SendAndReceiveAsync(socket, new { type = "health.ping" });

        Assert.Empty(recorder.Features);

        await SendAsync(socket, new { type = "pointer.move", dx = 2, dy = 2, inputContext = "trackpad" });
        _ = await SendAndReceiveAsync(socket, new { type = "health.ping" });

        Assert.Equal([UsageFeature.Trackpad], recorder.Features);
    }

    [Fact]
    public async Task AuthenticationCapturedBeforeIdentityRotationCannotRecordIntoTheReplacementGeneration()
    {
        var recorder = new RecordingUsageTelemetry();
        await using var fixture = await WebHostFixture.StartAsync(usageTelemetry: recorder);
        using var firstKey = new PairingTestKey();
        using var firstSocket = await ConnectAsync(fixture.WebHost);
        recorder.PauseNextTokenCapture();

        var firstAcceptedTask = SendAndReceiveAsync(firstSocket, new
        {
            type = "pair.hello",
            clientId = $"client-{Guid.NewGuid():N}",
            deviceName = "Phone",
            pairToken = fixture.Manager.CreatePairingToken(),
            reconnectPublicKey = firstKey.PublicKey
        });
        await recorder.WaitForPausedCaptureAsync();
        recorder.SetEnabled(false);
        recorder.SetEnabled(true);
        recorder.ReleaseTokenCapture();

        var firstAccepted = await firstAcceptedTask;
        Assert.Equal("pair.accepted", firstAccepted.GetProperty("type").GetString());
        Assert.Empty(recorder.Connections);

        using var secondKey = new PairingTestKey();
        using var secondSocket = await ConnectAsync(fixture.WebHost);
        var secondAccepted = await SendAndReceiveAsync(secondSocket, new
        {
            type = "pair.hello",
            clientId = $"client-{Guid.NewGuid():N}",
            deviceName = "Phone",
            pairToken = fixture.Manager.CreatePairingToken(),
            reconnectPublicKey = secondKey.PublicKey
        });

        Assert.Equal("pair.accepted", secondAccepted.GetProperty("type").GetString());
        Assert.Equal([UsageConnectionMethod.StandardLocal], recorder.Connections);
    }

    [Fact]
    public async Task AuthorizedMediaUseIsCountedWithoutDependingOnTheDownstreamAudioOutcome()
    {
        var recorder = new RecordingUsageTelemetry();
        await using var fixture = await WebHostFixture.StartAsync(
            audioController: new UnavailableAudioController(),
            usageTelemetry: recorder);
        using var key = new PairingTestKey();
        using var socket = await ConnectAsync(fixture.WebHost);

        _ = await SendAndReceiveAsync(socket, new
        {
            type = "pair.hello",
            clientId = $"client-{Guid.NewGuid():N}",
            deviceName = "Phone",
            pairToken = fixture.Manager.CreatePairingToken(),
            reconnectPublicKey = key.PublicKey
        });
        await SendAsync(socket, new { type = "audio.mute.toggle", inputContext = "media-controls" });
        _ = await SendAndReceiveAsync(socket, new { type = "health.ping" });

        Assert.Equal([UsageFeature.MediaControls], recorder.Features);
    }

    private sealed class UnavailableAudioController : ISystemAudioController
    {
        public AudioState GetState() => throw new InvalidOperationException("Unavailable");

        public AudioState ToggleMute() => throw new InvalidOperationException("Unavailable");

        public AudioState SetVolume(int volume) => throw new InvalidOperationException("Unavailable");
    }
}
