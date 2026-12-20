namespace VolturaAir.Host.Tests;

public sealed class ScreenViewReceiverBitrateTests
{
    private static readonly ScreenViewSource Display = new("display-1", "Display 1", 1920, 1080, true);
    private static readonly ScreenViewReceiverQuality Healthy = new(1920, 1080, 30, 60, 0, 0, 0);
    private static readonly ScreenViewReceiverQuality Unhealthy = new(1920, 1080, 10, 10, 10, 1, 25);

    [Theory]
    [InlineData(7_500_000, 30)] // The estimate stayed flat but the decoder fell behind.
    [InlineData(6_870_000, 30)]
    [InlineData(2_400_000, 7)]
    public void AFailedTrialRestoresConfirmedPlaybackUnlessCapacityCollapsed(int estimate, int fps)
    {
        var controller = new ScreenViewQualityController(Display, DirectScreenQualityMode.Automatic);
        var now = DateTimeOffset.UtcNow;
        controller.ReportReceiverQuality(Healthy, now);
        for (int seconds = 0; seconds < 6; seconds += 2)
        {
            for (int n = 0; n < 60; n++)
                controller.ReportFrameSent(32_000, now.AddSeconds(seconds).AddMilliseconds(n * 33));
            controller.ReportReceiverBitrate(7_500_000, now.AddSeconds(seconds + 2));
            controller.ReportReceiverQuality(Healthy, now.AddSeconds(seconds + 2));
        }
        Assert.Equal(60, controller.Current.FramesPerSecond);
        // The first pictures after increasing the rate can already be late.
        // This does not invalidate the delivery evidence from before the trial.
        for (int n = 0; n < 60; n++)
            controller.ReportFrameSent(32_000, now.AddMilliseconds(6000 + n * 16));
        Assert.False(controller.ReportReceiverQuality(Healthy with { FramesDecoded = 4 }, now.AddSeconds(7)));
        Assert.False(controller.ReportReceiverBitrate(estimate, now.AddSeconds(7)));
        Assert.True(controller.ReportReceiverBitrate(estimate, now.AddMilliseconds(7200)));
        Assert.Equal(fps, controller.Current.FramesPerSecond);
    }

    [Fact]
    public void AFlatEstimateCannotStrandARecoveredConnectionAtTheLowestBitrate()
    {
        var controller = new ScreenViewQualityController(Display with { Width = 3840, Height = 2160 },
            DirectScreenQualityMode.Automatic);
        var now = DateTimeOffset.UtcNow;
        controller.ReportReceiverBitrate(2_450_000, now);
        Assert.True(controller.ReportReceiverBitrate(2_450_000, now.AddMilliseconds(200)));
        for (int seconds = 2; seconds <= 20; seconds += 2)
        {
            controller.ReportReceiverBitrate(2_450_000, now.AddSeconds(seconds));
            Assert.Equal(seconds == 20, controller.ReportReceiverQuality(Healthy, now.AddSeconds(seconds)));
        }
        Assert.Equal(4_000_000, controller.Current.TargetBitrate);
    }

    [Theory]
    [InlineData(9_000_000, 6_600_000, 5)] // Queued pictures need room to drain.
    [InlineData(7_000_000, 6_600_000, 7)] // The same estimate previously delivered every picture.
    [InlineData(10_000_000, 8_000_000, 7)] // Still enough for the previous profile.
    [InlineData(9_000_000, 0, 7)] // No current estimate.
    public void FailedRateIncreaseOnlyDrainsWhenCapacityHasFallenBelowTheLastWorkingProfile(
        int before, int during, int expectedFps)
    {
        var controller = new ScreenViewQualityController(Display with { Width = 3840, Height = 2160 },
            DirectScreenQualityMode.Automatic);
        var now = DateTimeOffset.UtcNow;
        controller.ReportReceiverBitrate(8_000_000, now);
        Assert.True(controller.ReportReceiverBitrate(8_000_000, now.AddMilliseconds(200)));
        Assert.Equal(7, controller.Current.FramesPerSecond);
        for (int seconds = 2; seconds <= 12; seconds += 2)
        {
            bool trial = seconds > 8;
            int sent = trial ? 20 : 14;
            for (int n = 0; n < sent; n++)
                controller.ReportFrameSent(130_000, now.AddSeconds(seconds - 2).AddMilliseconds(n * 2000 / sent));
            controller.ReportReceiverBitrate(trial ? during : before, now.AddSeconds(seconds));
            controller.ReportReceiverQuality(new(3840, 2160, 7, 14, 0, 0, 0), now.AddSeconds(seconds));
            if (seconds is 8 or 10) Assert.Equal(10, controller.Current.FramesPerSecond);
        }
        Assert.Equal(expectedFps, controller.Current.FramesPerSecond);
    }

    [Theory]
    [InlineData(7, 8, 1_872_000)]
    [InlineData(8, 8, 1_872_000)]
    [InlineData(8, 12, 3_872_000)]
    [InlineData(10, 10, 5_333_333)]
    public void FiveFpsTrialUsesActualDeliveryEvenWhenTheEstimateStaysFlat(int first, int second, int expected)
    {
        var controller = new ScreenViewQualityController(Display with { Width = 3840, Height = 2160 },
            DirectScreenQualityMode.Automatic, reservedBitrate: ScreenViewSystemAudioCapture.TransportAllowance);
        var now = DateTimeOffset.UtcNow;
        controller.ReportReceiverBitrate(2_450_000, now);
        Assert.True(controller.ReportReceiverBitrate(2_450_000, now.AddMilliseconds(200)));

        now = now.AddMilliseconds(200);
        // Chrome may keep its old estimate even after all pictures arrive.
        // On a link that is still limited, a deficit of just two pictures
        // per report adds another second of delay every five seconds.
        for (int seconds = 2; seconds <= 26; seconds += 2)
        {
            for (int frame = 0; frame < 10; frame++)
                controller.ReportFrameSent(48_000, now.AddSeconds(seconds - 2).AddMilliseconds(frame * 200));
            controller.ReportReceiverBitrate(2_450_000, now.AddSeconds(seconds));
            int decoded = seconds switch { 22 => first, 24 => second, _ => 10 };
            controller.ReportReceiverQuality(new(3840, 2160, 5, decoded, 0, 0, 0), now.AddSeconds(seconds));
            if (seconds == 18) Assert.Equal(1_872_000, controller.Current.TargetBitrate);
            if (seconds is 20 or 22) Assert.Equal(3_872_000, controller.Current.TargetBitrate);
        }
        Assert.Equal(expected, controller.Current.TargetBitrate);
    }

    [Fact]
    public void SharpBandwidthDropSkipsUnaffordableProfilesAndPreservesTheReadabilityFloor()
    {
        var controller = new ScreenViewQualityController(Display, DirectScreenQualityMode.Automatic,
            reservedBitrate: ScreenViewSystemAudioCapture.TransportAllowance);
        var now = DateTimeOffset.UtcNow;
        Assert.False(controller.ReportReceiverBitrate(2_720_000, now));
        Assert.False(controller.ReportReceiverBitrate(2_720_000, now.AddMilliseconds(10)));
        Assert.True(controller.ReportReceiverBitrate(2_720_000, now.AddMilliseconds(200)));
        Assert.Equal(new ScreenViewCaptureProfile(1920, 1080, 7), controller.Current.CaptureProfile);
        Assert.False(controller.ReportReceiverBitrate(2_720_000, now.AddSeconds(1)));
        Assert.False(controller.ReportReceiverQuality(Healthy, now.AddSeconds(2)));
        Assert.True(controller.ReportReceiverQuality(Healthy, now.AddSeconds(8)));
        Assert.Equal(10, controller.Current.FramesPerSecond);
    }

    [Fact]
    public void BriefOrStaleBandwidthReportsCannotChangeTheProfile()
    {
        var controller = new ScreenViewQualityController(Display, DirectScreenQualityMode.Automatic);
        var start = controller.Current;
        var now = DateTimeOffset.UtcNow;
        Assert.False(controller.ReportReceiverBitrate(2_400_000, now));
        Assert.False(controller.ReportReceiverBitrate(6_000_000, now.AddMilliseconds(200)));
        Assert.False(controller.ReportReceiverBitrate(2_400_000, now.AddSeconds(1)));
        Assert.False(controller.ReportReceiverBitrate(2_400_000, now.AddSeconds(4)));
        Assert.False(controller.ReportReceiverBitrate(0, now.AddSeconds(5)));
        Assert.False(controller.ReportReceiverBitrate(int.MaxValue, now.AddSeconds(6)));
        Assert.Equal(start, controller.Current);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public void ConsecutiveRecoveriesCountHealthyPlaybackDuringTheTrial(bool uninterrupted)
    {
        var controller = new ScreenViewQualityController(Display, DirectScreenQualityMode.Automatic);
        var now = DateTimeOffset.UtcNow;
        Assert.False(controller.ReportReceiverBitrate(2_720_000, now));
        Assert.True(controller.ReportReceiverBitrate(2_720_000, now.AddMilliseconds(200)));
        Assert.Equal(10, controller.Current.FramesPerSecond);

        for (int seconds = 2; seconds <= 16; seconds += 2)
        {
            var sample = !uninterrupted && seconds == 12 ? Unhealthy : Healthy;
            bool upgraded = controller.ReportReceiverQuality(sample, now.AddSeconds(seconds));
            Assert.Equal(seconds == 8 || (uninterrupted && seconds == 16), upgraded);
        }
        Assert.Equal(uninterrupted ? 20 : 15, controller.Current.FramesPerSecond);
    }

    [Theory]
    [InlineData(0, 2_560_000, false)]
    [InlineData(0, 2_600_000, false)]
    [InlineData(0, 1_800_000, true)]
    [InlineData(3, 2_560_000, true)]
    public void OnlyRecentUnchangedOrImprovingEstimatesGetTimeToCatchUpWithAnUpgrade(
        int previousAge, int estimate, bool reduced)
    {
        var controller = new ScreenViewQualityController(Display, DirectScreenQualityMode.Automatic);
        var now = DateTimeOffset.UtcNow;
        Assert.False(controller.ReportReceiverBitrate(4_000_000, now));
        Assert.False(controller.ReportReceiverQuality(Unhealthy, now));
        Assert.True(controller.ReportReceiverQuality(Unhealthy, now.AddSeconds(1)));
        Assert.False(controller.ReportReceiverQuality(Unhealthy, now.AddSeconds(2)));
        Assert.True(controller.ReportReceiverQuality(Unhealthy, now.AddSeconds(3)));
        Assert.Equal(15, controller.Current.FramesPerSecond);
        Assert.False(controller.ReportReceiverQuality(Healthy, now.AddSeconds(4)));
        Assert.False(controller.ReportReceiverBitrate(2_560_000, now.AddSeconds(10 - previousAge)));
        Assert.True(controller.ReportReceiverQuality(Healthy, now.AddSeconds(10)));
        Assert.Equal(20, controller.Current.FramesPerSecond);

        Assert.False(controller.ReportReceiverBitrate(estimate, now.AddSeconds(11)));
        Assert.Equal(reduced, controller.ReportReceiverBitrate(estimate, now.AddSeconds(12)));
        if (reduced)
        {
            Assert.True(controller.Current.FramesPerSecond < 15);
            return;
        }

        Assert.Equal(20, controller.Current.FramesPerSecond);
        Assert.False(controller.ReportReceiverBitrate(estimate, now.AddSeconds(16)));
        Assert.True(controller.ReportReceiverBitrate(estimate, now.AddSeconds(17)));
        Assert.Equal(7, controller.Current.FramesPerSecond);
    }

    [Fact]
    public void FailedUpgradeDuringCongestionHasTheSameCooldownAsDecoderLoss()
    {
        var controller = new ScreenViewQualityController(Display, DirectScreenQualityMode.Automatic);
        var now = DateTimeOffset.UtcNow;
        Assert.False(controller.ReportReceiverQuality(Healthy, now));
        Assert.True(controller.ReportReceiverQuality(Healthy, now.AddSeconds(6)));
        Assert.Equal(60, controller.Current.FramesPerSecond);
        Assert.False(controller.ReportReceiverBitrate(7_500_000, now.AddSeconds(7)));
        Assert.True(controller.ReportReceiverBitrate(7_500_000, now.AddSeconds(8)));
        Assert.Equal(20, controller.Current.FramesPerSecond);
        Assert.False(controller.ReportReceiverQuality(Healthy, now.AddSeconds(9)));
        Assert.True(controller.ReportReceiverQuality(Healthy, now.AddSeconds(15)));
        Assert.Equal(30, controller.Current.FramesPerSecond);
        Assert.False(controller.ReportReceiverQuality(Healthy, now.AddSeconds(21)));
        Assert.False(controller.ReportReceiverQuality(Healthy, now.AddSeconds(28)));
        Assert.Equal(30, controller.Current.FramesPerSecond);
    }
}
