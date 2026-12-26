namespace VolturaAir.Host.Tests;

public sealed class ScreenViewWebRtcTests
{
    [Fact]
    public void RentedVideoOnlyExposesTheEncodedBytesAndRetiresOnce()
    {
        byte[] source = [0, 0, 0, 2, 0x61, 0xff];
        bool lengthPrefixed = false;
        using var frame = new ScreenViewEncodedFrame(source.Length, 1920, 1080, 30);
        ScreenViewHardwareH264Encoder.NormalizeToAnnexB(source, frame.WritableBytes, ref lengthPrefixed);
        Assert.Equal([0, 0, 0, 1, 0x61, 0xff], frame.Bytes.ToArray());
        byte[] header = Enumerable.Repeat((byte)0xab, 4096).ToArray();
        frame.ReplacePrefix(0, header);
        Assert.Equal(header, frame.Bytes[..header.Length].ToArray());
        Assert.Equal([0, 0, 0, 1, 0x61, 0xff], frame.Bytes[header.Length..].ToArray());
        frame.ReplacePrefix(header.Length, [1]);
        Assert.Equal([1, 0, 0, 0, 1, 0x61, 0xff], frame.Bytes.ToArray());
        Assert.Throws<ArgumentOutOfRangeException>(() => frame.ReplacePrefix(8, []));
        frame.Dispose();
        frame.Dispose();
        Assert.Throws<ObjectDisposedException>(() => frame.Bytes.Length);
    }

    [Fact]
    public void VideoRtpTimeAdvancesFromTheLastAcceptedSend()
    {
        // A failed send leaves the accepted snapshot in place.
        long frequency = TimeProvider.System.TimestampFrequency;
        var accepted = new ScreenViewVideoRtpTime(9_000).ForFrame(0);
        ScreenViewVideoRtpTime dropped = accepted.ForFrame(frequency / 10);
        ScreenViewVideoRtpTime next = accepted.ForFrame(frequency / 5);

        Assert.Equal(18_000u, dropped.Timestamp);
        Assert.Equal(27_000u, next.Timestamp);
        Assert.Equal(9_000u, accepted.Timestamp);
        Assert.Equal(0, accepted.SentAt);
    }

    [Fact]
    public void Uneven60FpsSendsStayInTimeWithTheAudioClock()
    {
        long frequency = TimeProvider.System.TimestampFrequency;
        var clock = new ScreenViewVideoRtpTime(0).ForFrame(0);
        for (int i = 1; i <= 600; i++)
        {
            // One slow encode followed by a short interval, every three frames.
            long now = frequency * i / 60 + (i % 3 == 2 ? frequency * 9 / 1000 : 0);
            var next = clock.ForFrame(now);
            Assert.InRange(next.Timestamp - clock.Timestamp, 1500u, 2400u);
            clock = next;
        }
        Assert.InRange(clock.Timestamp, 900_000u, 901_500u);
        var settled = clock.ForFrame(10 * frequency + frequency / 10);
        Assert.Equal(909_000u, settled.Timestamp);
    }

    [Fact]
    public void IdleDesktopKeepsVideoInTimeWithAudioWithoutSendingDuplicates()
    {
        long frequency = TimeProvider.System.TimestampFrequency;
        var initial = new ScreenViewVideoRtpTime(100);
        Assert.Equal(initial, initial.ForIdle(frequency));
        var clock = initial.ForFrame(0);
        for (int i = 1; i <= 235; i++)
            clock = clock.ForIdle(frequency * i / 100);
        var resumed = clock.ForFrame(frequency * 235 / 100);
        Assert.Equal(211_600u, resumed.Timestamp);
        Assert.Equal(214_600u, resumed.ForFrame(frequency * 235 / 100 + frequency / 30).Timestamp);
    }

    [Fact]
    public void IdlePollAfterSuspensionDoesNotTurnTheOutageIntoVideoTime()
    {
        long frequency = TimeProvider.System.TimestampFrequency;
        var accepted = new ScreenViewVideoRtpTime(42, 0);
        var delayed = accepted.ForIdle(frequency * 5);
        Assert.Equal(accepted, delayed);
        Assert.Equal(90_042u, delayed.ForFrame(frequency * 5).Timestamp);
    }

    [Fact]
    public void VideoRtpTimeWrapsWithinTheExistingClockBounds()
    {
        long frequency = TimeProvider.System.TimestampFrequency;
        var accepted = new ScreenViewVideoRtpTime(uint.MaxValue - 100, 0);

        Assert.Equal(1_399u, accepted.ForFrame(0).Timestamp);
        Assert.Equal(89_899u, accepted.ForFrame(frequency * 2).Timestamp);
    }

    [Theory]
    [InlineData((int)LibDataChannelNative.PeerState.New, false)]
    [InlineData((int)LibDataChannelNative.PeerState.Connecting, false)]
    [InlineData((int)LibDataChannelNative.PeerState.Connected, false)]
    [InlineData((int)LibDataChannelNative.PeerState.Disconnected, false)]
    [InlineData((int)LibDataChannelNative.PeerState.Failed, true)]
    [InlineData((int)LibDataChannelNative.PeerState.Closed, true)]
    public void TransientDisconnectDoesNotStopTheScreenPeer(int state, bool shouldStop)
    {
        Assert.Equal(
            shouldStop,
            ScreenViewWebRtcPeer.ShouldStopForPeerState((LibDataChannelNative.PeerState)state));
    }

    [Fact]
    public void BundledPeerAcceptsTheOfficialRelayConfiguration()
    {
        if (!OperatingSystem.IsWindows()) return;

        using var peer = new ScreenViewWebRtcPeer(new ScreenViewPeerConfiguration(
        [
            "turns:user:credential@turn.cloudflare.com:443?transport=tcp",
            "turn:user:credential@turn.cloudflare.com:3478?transport=udp"
        ], RelayOnly: true), _ => new FakeTurnTlsBridge());
    }

    [Fact]
    public async Task BundledPeerGeneratesTheExactTwoTrackOffer()
    {
        if (!OperatingSystem.IsWindows()) return;

        using var peer = new ScreenViewWebRtcPeer();
        string offer = await peer.CreateOfferAsync(TestContext.Current.CancellationToken);

        Assert.True(ScreenViewWebRtcPeer.HasExpectedMedia(offer, "sendonly"));
        Assert.Contains("a=fmtp:111 sprop-stereo=1", offer.Split('\n', StringSplitOptions.TrimEntries));
    }

    [Fact]
    public void AdvertisesABaselineLevelThatSupportsTheMaximum4k60Stream()
    {
        Assert.Contains("profile-level-id=42e034", ScreenViewWebRtcPeer.H264FormatParameters, StringComparison.Ordinal);
    }

    [Fact]
    public void RequiresExactlyH264VideoAndStereoOpusAudio()
    {
        const string offer = "v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 102\r\na=rtpmap:102 H264/90000\r\na=sendonly\r\n" +
            "m=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=rtpmap:111 opus/48000/2\r\na=sendonly\r\n" +
            "m=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n";

        Assert.True(ScreenViewWebRtcPeer.HasExpectedMedia(offer, "sendonly"));
        Assert.False(ScreenViewWebRtcPeer.HasExpectedMedia(offer.Replace("opus/48000/2", "PCMU/8000", StringComparison.Ordinal), "sendonly"));
        Assert.False(ScreenViewWebRtcPeer.HasExpectedMedia(offer.Replace("a=sendonly", "a=recvonly", StringComparison.Ordinal), "sendonly"));
        Assert.False(ScreenViewWebRtcPeer.HasExpectedMedia(offer.Replace("m=application 9", "m=application 0", StringComparison.Ordinal), "sendonly"));
        Assert.False(ScreenViewWebRtcPeer.HasExpectedMedia(offer.Replace("UDP/DTLS/SCTP", "UDP/TLS/RTP/SAVPF", StringComparison.Ordinal), "sendonly"));
        Assert.False(ScreenViewWebRtcPeer.HasExpectedMedia(offer.Replace("webrtc-datachannel", "5000", StringComparison.Ordinal), "sendonly"));
    }

    [Fact]
    public void ConvertsAvcParameterSetsToTheAnnexBFormatUsedByTheRtpPacketizer()
    {
        byte[] configuration =
        [
            1, 0x42, 0xe0, 0x1f, 0xff,
            0xe1, 0, 3, 0x67, 0x42, 0xe0,
            1, 0, 2, 0x68, 0xce
        ];

        byte[] annexB = ScreenViewHardwareH264Encoder.ReadParameterSets(configuration);

        Assert.Equal([0, 0, 0, 1, 0x67, 0x42, 0xe0, 0, 0, 0, 1, 0x68, 0xce], annexB);
        Assert.Equal((true, true, false), ScreenViewHardwareH264Encoder.InspectAnnexB(annexB));
    }

    [Fact]
    public void NativeAnnexBSequenceHeadersAreKeptOnlyWhenBothParameterSetsArePresent()
    {
        byte[] complete = [0, 0, 0, 1, 0x67, 0x42, 0xe0, 0, 0, 1, 0x68, 0xce];

        Assert.Equal(complete, ScreenViewHardwareH264Encoder.ReadParameterSets(complete));
        Assert.Empty(ScreenViewHardwareH264Encoder.ReadParameterSets(complete.AsSpan(0, 7)));
    }

    [Fact]
    public void RecoveryKeyframeCanReuseParameterSetsEmittedInBandByTheActiveEncoder()
    {
        byte[] sequence = [0, 0, 0, 1, 0x67, 0x42, 0xe0];
        byte[] picture = [0, 0, 1, 0x68, 0xce];
        byte[] idr = [0, 0, 0, 1, 0x65, 1, 2];
        byte[] first = [.. sequence, .. picture, .. idr];
        byte[] current = [];

        using var frame = new ScreenViewEncodedFrame(first.Length, 1920, 1080, 30) { IsKeyFrame = true };
        first.CopyTo(frame.WritableBytes);
        ScreenViewHardwareH264Encoder.ApplyKeyFrameParameters(frame, true, true, ref current);
        Assert.Equal(first, frame.Bytes.ToArray());
        Assert.Equal([.. sequence, .. picture], current);

        using var recovery = new ScreenViewEncodedFrame(idr.Length, 1920, 1080, 30) { IsKeyFrame = true };
        idr.CopyTo(recovery.WritableBytes);
        byte[] otherProfile = [];
        ScreenViewHardwareH264Encoder.ApplyKeyFrameParameters(recovery, false, false, ref otherProfile);
        Assert.Equal(idr, recovery.Bytes.ToArray());
        ScreenViewHardwareH264Encoder.ApplyKeyFrameParameters(recovery, false, false, ref current);
        Assert.Equal(first, recovery.Bytes.ToArray());
        Assert.Empty(otherProfile);
    }

    private static byte[] NormalizeToAnnexB(ReadOnlySpan<byte> source, ref bool lengthPrefixed)
    {
        byte[] destination = new byte[source.Length];
        ScreenViewHardwareH264Encoder.NormalizeToAnnexB(source, destination, ref lengthPrefixed);
        return destination;
    }

    [Fact]
    public void DetectsKeyframesInBothAnnexBAndLengthPrefixedAccessUnits()
    {
        bool lengthPrefixed = false;
        Assert.True(ScreenViewHardwareH264Encoder.InspectAnnexB([0, 0, 0, 1, 0x65, 1, 2]).KeyFrame);
        Assert.True(ScreenViewHardwareH264Encoder.InspectAnnexB(
            NormalizeToAnnexB([0, 0, 0, 3, 0x65, 1, 2], ref lengthPrefixed)).KeyFrame);
        Assert.False(ScreenViewHardwareH264Encoder.InspectAnnexB([0, 0, 0, 1, 0x61, 1, 2]).KeyFrame);
    }

    [Fact]
    public void AmbiguousNalLengthDoesNotInventRecoveryKeyframe()
    {
        bool lengthPrefixed = false;
        byte[] ambiguous = [0, 0, 1, 0x65, .. Enumerable.Repeat((byte)0x61, 357)];
        Assert.Equal(ambiguous, NormalizeToAnnexB(ambiguous, ref lengthPrefixed));
        Assert.False(lengthPrefixed);
        NormalizeToAnnexB([0, 0, 0, 2, 0x61, 1], ref lengthPrefixed);
        byte[] converted = NormalizeToAnnexB(ambiguous, ref lengthPrefixed);
        Assert.Equal([0, 0, 0, 1, .. ambiguous[4..]], converted);
        Assert.False(ScreenViewHardwareH264Encoder.InspectAnnexB(converted).KeyFrame);
    }

    [Fact]
    public void DetectsNalHeadersAcrossMixedPrefixesAndTruncatedBoundaries()
    {
        byte[] mixed = [0, 0, 1, 0x67, 9, 0, 0, 0, 1, 0x68, 8, 0, 0, 1, 0x65];
        Assert.Equal((true, true, true), ScreenViewHardwareH264Encoder.InspectAnnexB(mixed));
        Assert.Equal((false, false, false), ScreenViewHardwareH264Encoder.InspectAnnexB([0, 0, 1]));
        Assert.Equal((false, false, false), ScreenViewHardwareH264Encoder.InspectAnnexB([0, 0, 0, 1]));
        Assert.Equal((false, false, false), ScreenViewHardwareH264Encoder.InspectAnnexB([0, 0, 1, 0x61, 0, 0, 1]));
    }

    [Fact]
    public void NormalizesLengthPrefixedEncoderOutputBeforeRtpPacketization()
    {
        bool lengthPrefixed = false;
        Assert.Equal(
            [0, 0, 0, 1, 0x65, 1, 2, 0, 0, 0, 1, 0x61],
            NormalizeToAnnexB([0, 0, 0, 3, 0x65, 1, 2, 0, 0, 0, 1, 0x61], ref lengthPrefixed));
        Assert.Throws<ScreenViewCaptureException>(() =>
            NormalizeToAnnexB([0, 0, 0, 8, 0x65], ref lengthPrefixed));
    }

    [Fact]
    public void NormalizationOwnsItsOutputAndPreservesCompressedPayloadBytes()
    {
        bool lengthPrefixed = false;
        byte[] source = [0, 0, 0, 3, 0x65, 1, 2, 0, 0, 0, 2, 0x61, 0xff];
        byte[] original = source.ToArray();
        byte[] normalized = NormalizeToAnnexB(source, ref lengthPrefixed);

        Assert.Equal(original, source);
        Assert.Equal([0, 0, 0, 1, 0x65, 1, 2, 0, 0, 0, 1, 0x61, 0xff], normalized);
        byte[] annexB = normalized.ToArray();
        bool native = false;
        byte[] copied = NormalizeToAnnexB(annexB, ref native);
        Array.Clear(annexB);
        Assert.Equal(normalized, copied);
        Assert.Throws<ScreenViewCaptureException>(() => NormalizeToAnnexB([], ref lengthPrefixed));
        Assert.Throws<ScreenViewCaptureException>(() => NormalizeToAnnexB([.. original, 0], ref lengthPrefixed));
        Assert.Throws<ScreenViewCaptureException>(() => NormalizeToAnnexB([.. original, 0, 0, 0, 0], ref lengthPrefixed));
    }

    [Fact]
    public void HardwareEncoderSelectionContinuesAfterActivationAndConfigurationFailures()
    {
        var rejected = new FakeEncoderCandidate();
        var selected = new FakeEncoderCandidate();
        int configured = 0;

        FakeEncoderCandidate result = ScreenViewHardwareH264Encoder.SelectFirstCompatible(
            [
                () => throw new InvalidOperationException("activation failed"),
                () => rejected,
                () => selected
            ],
            candidate =>
            {
                configured++;
                if (ReferenceEquals(candidate, rejected))
                    throw new InvalidOperationException("configuration failed");
            },
            lastFailure => new InvalidOperationException("No encoder was compatible.", lastFailure));

        Assert.Same(selected, result);
        Assert.True(rejected.Disposed);
        Assert.False(selected.Disposed);
        Assert.Equal(2, configured);
    }

    [Fact]
    public void UnexpectedConfigurationFailureStillDisposesTheCandidate()
    {
        var rejected = new FakeEncoderCandidate();

        Assert.Throws<IOException>(() => ScreenViewHardwareH264Encoder.SelectFirstCompatible(
            [() => rejected],
            _ => throw new IOException("configuration failed"),
            ex => new InvalidOperationException("No encoder was compatible.", ex)));

        Assert.True(rejected.Disposed);
    }

    private sealed class FakeEncoderCandidate : IDisposable
    {
        public bool Disposed { get; private set; }
        public void Dispose() => Disposed = true;
    }

    private sealed class FakeTurnTlsBridge : ITurnTlsBridge
    {
        public Task Completion => Task.CompletedTask;
        public string LocalIceServerUri => "turn:user:credential@127.0.0.1:41234?transport=udp";
        public string? FailureCode => null;
        public void Dispose()
        {
        }
    }
}
