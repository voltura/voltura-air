using VolturaAir.Host.Features.PhoneWebcam;

namespace VolturaAir.Host.Tests;

public sealed class PhoneWebcamAudioTargetTests
{
    [Theory]
    [InlineData((int)PhoneWebcamAudioTargetState.Ready, 0)]
    [InlineData((int)PhoneWebcamAudioTargetState.InstalledButUnavailable, 10)]
    [InlineData((int)PhoneWebcamAudioTargetState.NotInstalled, 20)]
    [InlineData((int)PhoneWebcamAudioTargetState.DetectionFailed, 30)]
    public async Task InstallerProbeMapsEveryBoundedDetectorResult(int state, int expected) =>
        Assert.Equal(expected, await Program.GetPhoneMicrophoneStatusExitCodeAsync(
            () => Task.FromResult((PhoneWebcamAudioTargetState)state),
            TimeSpan.FromSeconds(1)));

    [Fact]
    public async Task InstallerProbeTimesOutAsDetectionFailure()
    {
        var pending = new TaskCompletionSource<PhoneWebcamAudioTargetState>(TaskCreationOptions.RunContinuationsAsynchronously);

        int result = await Program.GetPhoneMicrophoneStatusExitCodeAsync(
            () => pending.Task,
            TimeSpan.FromMilliseconds(10));

        Assert.Equal(30, result);
    }

    [Fact]
    public void ResolvesTheExactActiveBaseCableEndpoint()
    {
        PhoneWebcamAudioTargetStatus status = PhoneWebcamAudioTarget.Classify([
            new("disabled", false, "CABLE Input (VB-Audio Virtual Cable)", "VB-Audio Virtual Cable"),
            new("ready", true, "Renamed by user", "VB-Audio Virtual Cable")]);

        Assert.Equal(PhoneWebcamAudioTargetState.Ready, status.State);
        Assert.Equal("ready", status.EndpointId);
    }

    [Fact]
    public void DistinguishesUnavailableFromAbsent()
    {
        Assert.Equal(
            PhoneWebcamAudioTargetState.InstalledButUnavailable,
            PhoneWebcamAudioTarget.Classify([
                new("disabled", false, "CABLE Input (VB-Audio Virtual Cable)", "VB-Audio Virtual Cable")]).State);
        Assert.Equal(
            PhoneWebcamAudioTargetState.NotInstalled,
            PhoneWebcamAudioTarget.Classify([
                new("speakers", true, "Speakers", "Audio device")]).State);
    }

    [Fact]
    public void RecognizesTheBaseCableCaptureEndpointForAudioTesting()
    {
        Assert.True(PhoneWebcamAudioTarget.IsBaseCableIdentity(
            "CABLE Output (VB-Audio Virtual Cable)",
            "VB-Audio Virtual Cable"));
        Assert.False(PhoneWebcamAudioTarget.IsBaseCableIdentity("Microphone", "USB audio device"));
    }

    [Theory]
    [InlineData("CABLE Output (VB-Audio Virtual Cable)", "", true)]
    [InlineData("CABLE Input (2- VB-Audio Virtual Cable)", "", true)]
    [InlineData("CABLE In 16ch (VB-Audio Virtual Cable)", "", true)]
    [InlineData("Renamed", "2- VB-Audio Virtual Cable", true)]
    [InlineData("Virtual Cable Test Tool", "Proxy for VB-Audio Virtual Cable", false)]
    [InlineData("CABLE Input (VB-Audio Virtual Cable A)", "VB-Audio Virtual Cable A", false)]
    [InlineData("CABLE Input copy (VB-Audio Virtual Cable)", "", false)]
    public void RequiresTheExactBaseCableModel(string endpoint, string device, bool expected) =>
        Assert.Equal(expected, PhoneWebcamAudioTarget.IsBaseCableIdentity(endpoint, device));

    [Fact]
    public void SkipsActiveCableWithoutAnOpenableId()
    {
        PhoneWebcamAudioTargetStatus status = PhoneWebcamAudioTarget.Classify([
            new(" ", true, "CABLE Input (VB-Audio Virtual Cable)", "VB-Audio Virtual Cable"),
            new("ready", true, "Renamed by user", "VB-Audio Virtual Cable")]);

        Assert.True(status.IsReady);
        Assert.Equal("ready", status.EndpointId);
    }

    [Theory]
    [InlineData("CABLE Input (VB-Audio Virtual Cable)")]
    [InlineData("Renamed by user")]
    public void PrefersStandardInputWhenTheDriverAlsoExposesA16ChannelInput(string preferredName)
    {
        PhoneWebcamAudioTargetStatus status = PhoneWebcamAudioTarget.Classify([
            new("16-channel", true, "CABLE In 16ch (VB-Audio Virtual Cable)", "VB-Audio Virtual Cable"),
            new("standard", true, preferredName, "VB-Audio Virtual Cable")]);

        Assert.Equal("standard", status.EndpointId);
    }

    [Fact]
    public void EnumerationFailureIsNotReportedAsAbsence()
    {
        var target = new PhoneWebcamAudioTarget(static () => throw new InvalidOperationException("Injected failure."));

        Assert.Equal(PhoneWebcamAudioTargetState.DetectionFailed, target.Refresh().State);
    }

    [Fact]
    public async Task OlderOverlappingRefreshCannotOverwriteNewerResult()
    {
        using var firstStarted = new ManualResetEventSlim();
        using var releaseFirst = new ManualResetEventSlim();
        int calls = 0;
        var target = new PhoneWebcamAudioTarget(() =>
        {
            if (Interlocked.Increment(ref calls) != 1) return [];
            firstStarted.Set();
            Assert.True(releaseFirst.Wait(TimeSpan.FromSeconds(5)));
            return [new PhoneWebcamAudioEndpoint(
                "ready",
                true,
                "CABLE Input (VB-Audio Virtual Cable)",
                "VB-Audio Virtual Cable")];
        });

        Task<PhoneWebcamAudioTargetStatus> older = Task.Run(target.Refresh);
        Assert.True(firstStarted.Wait(TimeSpan.FromSeconds(5)));
        PhoneWebcamAudioTargetStatus newer = await Task.Run(target.Refresh);
        releaseFirst.Set();

        Assert.Equal(PhoneWebcamAudioTargetState.NotInstalled, newer.State);
        Assert.Equal(PhoneWebcamAudioTargetState.NotInstalled, (await older).State);
        Assert.Equal(PhoneWebcamAudioTargetState.NotInstalled, target.Status.State);
    }

    [Fact]
    public async Task FeatureRefreshTimesOutAndDiscardsTheLateDetectorResult()
    {
        using var started = new ManualResetEventSlim();
        using var release = new ManualResetEventSlim();
        int calls = 0;
        var target = new PhoneWebcamAudioTarget(() =>
        {
            Interlocked.Increment(ref calls);
            started.Set();
            Assert.True(release.Wait(TimeSpan.FromSeconds(5)));
            return [new PhoneWebcamAudioEndpoint(
                "ready",
                true,
                "CABLE Input (VB-Audio Virtual Cable)",
                "VB-Audio Virtual Cable")];
        });
        await using var feature = new PhoneWebcamFeature(
            new InstalledSetup(),
            audioTarget: target,
            audioTargetRefreshTimeout: TimeSpan.FromMilliseconds(20));

        try
        {
            Task<PhoneWebcamAudioTargetStatus> refresh = feature.RefreshAudioTargetAsync();
            Assert.True(started.Wait(TimeSpan.FromSeconds(5)));
            Assert.Equal(PhoneWebcamAudioTargetState.DetectionFailed, (await refresh).State);
            Assert.Equal(
                PhoneWebcamAudioTargetState.DetectionFailed,
                (await feature.RefreshAudioTargetAsync()).State);
            Assert.Equal(1, Volatile.Read(ref calls));
        }
        finally
        {
            release.Set();
        }

        await Task.Delay(50);
        Assert.Equal(PhoneWebcamAudioTargetState.DetectionFailed, feature.AudioTargetStatus.State);
    }

    [Fact]
    public async Task CancelingOneRefreshWaiterDoesNotDiscardTheSharedDetection()
    {
        using var started = new ManualResetEventSlim();
        using var release = new ManualResetEventSlim();
        using var cancellation = new CancellationTokenSource();
        int calls = 0;
        var target = new PhoneWebcamAudioTarget(() =>
        {
            Interlocked.Increment(ref calls);
            started.Set();
            Assert.True(release.Wait(TimeSpan.FromSeconds(5)));
            return [new PhoneWebcamAudioEndpoint("ready", true, "CABLE Input", "VB-Audio Virtual Cable")];
        });
        await using var feature = new PhoneWebcamFeature(new InstalledSetup(), audioTarget: target);

        Task<PhoneWebcamAudioTargetStatus> canceled = feature.RefreshAudioTargetAsync(cancellation.Token);
        try
        {
            Assert.True(started.Wait(TimeSpan.FromSeconds(5)));
            Task<PhoneWebcamAudioTargetStatus> retained = feature.RefreshAudioTargetAsync();
            await cancellation.CancelAsync();
            await Assert.ThrowsAnyAsync<OperationCanceledException>(() => canceled);
            release.Set();

            Assert.True((await retained).IsReady);
            Assert.True(feature.AudioTargetStatus.IsReady);
            Assert.Equal(1, Volatile.Read(ref calls));
        }
        finally
        {
            release.Set();
        }
    }

    [Fact]
    public async Task EndpointDisappearingBeforeOpenPublishesCapabilityChange()
    {
        int enumeration = 0;
        var target = new PhoneWebcamAudioTarget(() => ++enumeration == 1
            ? [new PhoneWebcamAudioEndpoint("ready", true, "CABLE Input (VB-Audio Virtual Cable)", "VB-Audio Virtual Cable")]
            : []);
        await using var feature = new PhoneWebcamFeature(new InstalledSetup(), audioTarget: target);
        int changes = 0;
        feature.StatusChanged += (_, _) => changes++;
        Assert.True(target.Refresh().IsReady);
        changes = 0;

        Assert.Throws<InvalidOperationException>(() => target.OpenReadyEndpoint());

        Assert.Equal(PhoneWebcamAudioTargetState.NotInstalled, feature.AudioTargetStatus.State);
        Assert.Equal(1, changes);
    }

    [Fact]
    public async Task OpenBoundaryFailureClearsReadyCapability()
    {
        var target = new PhoneWebcamAudioTarget(
            () => [new PhoneWebcamAudioEndpoint("ready", true, "CABLE Input (VB-Audio Virtual Cable)", "VB-Audio Virtual Cable")],
            static _ => throw new InvalidOperationException("Injected open failure."));
        await using var feature = new PhoneWebcamFeature(new InstalledSetup(), audioTarget: target);
        int changes = 0;
        feature.StatusChanged += (_, _) => changes++;
        Assert.True(target.Refresh().IsReady);
        changes = 0;

        Assert.Throws<InvalidOperationException>(() => target.OpenReadyEndpoint());

        Assert.Equal(PhoneWebcamAudioTargetState.DetectionFailed, feature.AudioTargetStatus.State);
        Assert.Equal(1, changes);
    }

    [Theory]
    [InlineData(0)]
    [InlineData(2049)]
    [InlineData(65536)]
    public void RejectsOversizedAudioRtpBeforeNativeCopy(int size) =>
        Assert.Null(PhoneWebcamWebRtcPeer.CopyAudioRtpPacket(nint.Zero, size));

    [Theory]
    [InlineData("m=video 9 UDP/TLS/RTP/SAVPF 102\na=rtpmap:102 H264/90000\na=sendonly\n", false, true)]
    [InlineData("m=video 9 UDP/TLS/RTP/SAVPF 102\na=rtpmap:102 H264/90000\na=sendonly\nm=audio 9 UDP/TLS/RTP/SAVPF 111\na=rtpmap:111 opus/48000/2\na=sendonly\n", true, true)]
    [InlineData("m=video 9 UDP/TLS/RTP/SAVPF 102\na=rtpmap:102 H264/90000\na=sendonly\nm=audio 9 UDP/TLS/RTP/SAVPF 111\na=rtpmap:111 opus/48000/2\na=sendonly\n", false, false)]
    [InlineData("m=video 9 UDP/TLS/RTP/SAVPF 102 96\na=rtpmap:102 H264/90000\na=rtpmap:96 VP8/90000\na=sendonly\n", false, false)]
    [InlineData("m=video 9 UDP/TLS/RTP/SAVPF 102\na=rtpmap:102 H264/90000\na=sendonly\nm=audio 9 UDP/TLS/RTP/SAVPF 111 0\na=rtpmap:111 opus/48000/2\na=rtpmap:0 PCMU/8000\na=sendonly\n", true, false)]
    [InlineData("m=video 9 UDP/TLS/RTP/SAVPF 96\na=rtpmap:102 H264/90000\na=sendonly\n", false, false)]
    [InlineData("m=video 9 UDP/TLS/RTP/SAVPF 102\na=rtpmap:102 H264/90000\na=sendonly\nm=audio 0 UDP/TLS/RTP/SAVPF 111\na=rtpmap:111 opus/48000/2\na=sendonly\n", true, false)]
    [InlineData("m=video 9 UDP/TLS/RTP/SAVPF 102\na=rtpmap:102 H264/90000\na=sendonly\nm=audio 9 UDP/TLS/RTP/SAVPF 111\na=rtpmap:111 opus/48000/2\na=inactive\n", true, false)]
    [InlineData("m=video 9 UDP/TLS/RTP/SAVPF 102\na=rtpmap:102 H264/90000\na=sendonly\na=inactive\n", false, false)]
    [InlineData("m=video 9 UDP/TLS/RTP/SAVPF 102\na=rtpmap:102 H264/90000\na=sendonly\na=recvonly\n", false, false)]
    [InlineData("m=video 9 UDP/TLS/RTP/SAVPF 102\na=rtpmap:102 H264/90000\na=sendonly\nm=video 9 UDP/TLS/RTP/SAVPF 102\na=rtpmap:102 H264/90000\na=sendonly\n", false, false)]
    public void RequiresExactRequestedMedia(string sdp, bool useMicrophone, bool expected) =>
        Assert.Equal(expected, PhoneWebcamWebRtcPeer.HasExpectedMedia(sdp, useMicrophone));

    [Theory]
    [InlineData("m=video 9 UDP/TLS/RTP/SAVPF 102\na=ssrc:10 cname:video\nm=audio 9 UDP/TLS/RTP/SAVPF 111\na=ssrc:20 cname:audio\n", true, true)]
    [InlineData("m=video 9 UDP/TLS/RTP/SAVPF 102\na=ssrc:10 cname:video\na=ssrc:10 msid:stream video\nm=audio 9 UDP/TLS/RTP/SAVPF 111\na=ssrc:20 cname:audio\na=ssrc:20 msid:stream audio\n", true, true)]
    [InlineData("m=video 9 UDP/TLS/RTP/SAVPF 102\na=ssrc:10 cname:video\nm=audio 9 UDP/TLS/RTP/SAVPF 111\na=ssrc:10 cname:audio\n", true, false)]
    [InlineData("m=video 9 UDP/TLS/RTP/SAVPF 102\na=ssrc:0 cname:video\nm=audio 9 UDP/TLS/RTP/SAVPF 111\na=ssrc:20 cname:audio\n", true, false)]
    [InlineData("m=video 9 UDP/TLS/RTP/SAVPF 102\na=ssrc:10 cname:video\n", false, true)]
    public void RequiresOneDistinctNonzeroSsrcPerBundledMediaSection(string sdp, bool useMicrophone, bool expected) =>
        Assert.Equal(expected, PhoneWebcamWebRtcPeer.HasDistinctMediaSsrcs(sdp, useMicrophone));

    [Fact]
    public void OpeningFailureForAnOldEndpointLeavesTheReplacementReady()
    {
        int enumerations = 0;
        var target = new PhoneWebcamAudioTarget(
            () => [CableEndpoint(++enumerations == 1 ? "old" : "replacement")],
            static _ => throw new InvalidOperationException("Old endpoint disappeared."));

        Assert.Throws<InvalidOperationException>(() => target.OpenReadyEndpoint());

        Assert.Equal("replacement", target.Status.EndpointId);
        Assert.True(target.Status.IsReady);
    }

    [Fact]
    public async Task OlderOpenFailureCannotOverwriteAConcurrentRefresh()
    {
        using var releaseOpen = new ManualResetEventSlim();
        var opening = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        int enumerations = 0;
        var target = new PhoneWebcamAudioTarget(
            () => [CableEndpoint(Interlocked.Increment(ref enumerations) == 1 ? "old" : "current")],
            _ =>
            {
                opening.TrySetResult();
                Assert.True(releaseOpen.Wait(TimeSpan.FromSeconds(5)));
                throw new InvalidOperationException("Old endpoint disappeared.");
            });
        Task<InvalidOperationException> failedOpen = Task.Run(() =>
            Assert.Throws<InvalidOperationException>(() => target.OpenReadyEndpoint()));
        try
        {
            await opening.Task.WaitAsync(TimeSpan.FromSeconds(5));
            Assert.Equal("current", target.Refresh().EndpointId);
        }
        finally
        {
            releaseOpen.Set();
        }

        await failedOpen;
        Assert.Equal("current", target.Status.EndpointId);
        Assert.True(target.Status.IsReady);
        Assert.Equal(2, Volatile.Read(ref enumerations));
    }

    private static PhoneWebcamAudioEndpoint CableEndpoint(string id) =>
        new(id, true, "CABLE Input (VB-Audio Virtual Cable)", "VB-Audio Virtual Cable");

    private sealed class InstalledSetup : IPhoneWebcamSetup
    {
        private static readonly PhoneWebcamFeatureStatus Installed = new(PhoneWebcamFeatureState.Installed, "Installed.");
        public Task<PhoneWebcamFeatureStatus> GetStatusAsync(CancellationToken cancellationToken) => Task.FromResult(Installed);
        public Task<PhoneWebcamFeatureStatus> InstallAsync(CancellationToken cancellationToken) => Task.FromResult(Installed);
        public Task<PhoneWebcamFeatureStatus> RemoveAsync(CancellationToken cancellationToken) => Task.FromResult(Installed);
    }
}
