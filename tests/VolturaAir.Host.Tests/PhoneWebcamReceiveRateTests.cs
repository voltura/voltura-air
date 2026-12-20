using VolturaAir.Host.Features.PhoneWebcam;

namespace VolturaAir.Host.Tests;

public sealed class PhoneWebcamReceiveRateTests
{
    [Theory]
    [InlineData(PhoneWebcamReceiveRate.DirectMaximumBitrate, 4000)]
    [InlineData(8_000_000, 2666)]
    [InlineData(4_000_000, 1333)]
    [InlineData(2_000_000, 666)]
    public void StartEstimateIsOptionalAndScalesWithTheSenderCeiling(int ceiling, int kbps)
    {
        Assert.Equal($"profile-level-id=42e028;packetization-mode=1;level-asymmetry-allowed=1;x-google-start-bitrate={kbps}",
            PhoneWebcamWebRtcPeer.VideoProfile(ceiling));
    }

    [Theory]
    [InlineData("a=rtcp-fb:102 goog-remb\r\n", true)]
    [InlineData("a=rtcp-fb:* goog-remb\n", true)]
    [InlineData("a=rtcp-fb:102 nack\r\n", false)]
    [InlineData("a=rtcp-fb:103 goog-remb\r\n", false)]
    [InlineData("a=rtcp-fb:102 goog-remb-more\r\n", false)]
    [InlineData("m=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=rtcp-fb:* goog-remb\r\n", false)]
    public void OnlyNegotiatedVideoFeedbackEnablesRateControl(string feedback, bool expected)
    {
        const string video = "v=0\r\na=rtcp-fb:* goog-remb\r\nm=video 9 UDP/TLS/RTP/SAVPF 102\r\n";
        Assert.Equal(expected, PhoneWebcamWebRtcPeer.SupportsBitrateFeedback(video + feedback));
    }

    [Theory]
    [InlineData(6, false, 0)]
    [InlineData(2, true, 0)]
    [InlineData(3, true, 867_000)]
    [InlineData(4097, true, 0)]
    public void RequiresBothSustainedPacketLossAndDamagedVideo(int missing, bool damaged, int expected)
    {
        var stream = new Stream();
        Assert.Equal(expected, stream.Window(missing, damaged));
    }

    [Fact]
    public void ReorderedPacketsAcrossSequenceWrapDoNotReduceQuality()
    {
        var rate = new PhoneWebcamReceiveRate(2_000_000);
        for (int i = 0; i <= 50; i++)
        {
            int offset = i is >= 2 and <= 49 ? i ^ 1 : i;
            Assert.Equal(0, rate.Observe(unchecked((ushort)(65532 + offset)), 1000, i == 5, i * 8));
        }
    }

    [Fact]
    public void CutsAreSpacedAndRecoveryIsPacedAndCappedAtTheOriginalBudget()
    {
        var stream = new Stream();
        Assert.Equal(867_000, stream.Window(6, true));
        Assert.Equal(0, stream.Window(6, true));
        Assert.Equal(0, stream.Window(6, true));
        Assert.Equal(736_950, stream.Window(6, true));
        for (int i = 0; i < 9; i++) Assert.Equal(0, stream.Window());
        int limit = stream.Window();
        Assert.Equal(829_068, limit);
        while (limit < 2_000_000)
        {
            for (int i = 0; i < 3; i++) Assert.Equal(0, stream.Window(bytes: 1200));
            int next = stream.Window(bytes: 1200);
            Assert.Equal(Math.Min(2_000_000, limit + limit / 4), next);
            limit = next;
        }
        for (int i = 0; i < 6; i++) Assert.Equal(0, stream.Window());
    }

    [Fact]
    public void FailedProbeBacksOffAndIdleWindowsDoNotIncreaseTheRate()
    {
        var stream = new Stream();
        Assert.Equal(867_000, stream.Window(6, true));
        for (int i = 0; i < 9; i++) Assert.Equal(0, stream.Window());
        Assert.Equal(975_375, stream.Window());
        Assert.Equal(300_000, stream.Window(6, true, bytes: 100));
        for (int i = 0; i < 34; i++) Assert.Equal(0, stream.Window());
        Assert.Equal(0, stream.Window(bytes: 50));
        Assert.Equal(337_500, stream.Window());
    }

    private sealed class Stream
    {
        private readonly PhoneWebcamReceiveRate _rate = new(2_000_000);
        private ushort _sequence;
        private int _time;

        public int Window(int missing = 0, bool damaged = false, int bytes = 1000)
        {
            int result = 0;
            for (int i = _time == 0 ? 0 : 1; i <= 50; i++)
            {
                if (i == 20) _sequence += (ushort)missing;
                result = _rate.Observe(_sequence++, bytes, damaged && i == 20, _time + 8 * i);
                if (i != 50) Assert.Equal(0, result);
            }
            _time += 400;
            return result;
        }
    }
}
