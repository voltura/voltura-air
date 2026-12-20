namespace VolturaAir.Host.Tests;

public sealed class ScreenViewDeliveryTests
{
    private static readonly ScreenViewSource Display = new("display-1", "Display 1", 1920, 1080, true);
    private static readonly ScreenViewReceiverQuality Healthy = new(1920, 1080, 30, 60, 0, 0, 0);

    [Fact]
    public void ScrollingBetweenReadingPausesDoesNotLookLikeRepeatedDecoderFailure()
    {
        var controller = new ScreenViewQualityController(Display, DirectScreenQualityMode.Automatic);
        var now = DateTimeOffset.UtcNow;
        var report = Healthy with { FramesDecoded = 30, FreezeCount = 1 };
        for (int burst = 0; burst < 5; burst++)
        {
            for (int frame = 0; frame < 30; frame++)
            {
                controller.ReportFrameSent(32_000, now);
                if (burst > 0) Assert.False(controller.ReportReceiverBitrate(250_000, now));
                now = now.AddMilliseconds(33);
            }
            now = now.AddSeconds(1);
            controller.ReportVideoIdle(now);
            Assert.Equal(burst == 4, controller.ReportReceiverQuality(report, now));
        }
        Assert.Equal(60, controller.Current.FramesPerSecond);
    }

    [Theory]
    [InlineData(true, 0, 0)]
    [InlineData(false, 10, 0)]
    [InlineData(false, 0, 2)]
    public void MotionStallsAndMissingPicturesStillCount(bool continuous, int missing, int lost)
    {
        var controller = new ScreenViewQualityController(Display, DirectScreenQualityMode.Automatic);
        var now = DateTimeOffset.UtcNow;
        controller.ReportReceiverQuality(Healthy, now);
        for (int burst = 0; burst < 2; burst++)
        {
            int sent = continuous ? 60 : 30;
            for (int frame = 0; frame < sent; frame++)
            {
                now = now.AddMilliseconds(33);
                controller.ReportFrameSent(32_000, now);
            }
            if (!continuous)
            {
                now = now.AddSeconds(1);
                controller.ReportVideoIdle(now);
            }
            var report = Healthy with { FramesDecoded = sent - missing, FreezeCount = 1, PacketsLost = lost };
            Assert.Equal(burst == 1, controller.ReportReceiverQuality(report, now));
        }
        Assert.True(controller.Current.FramesPerSecond < 30);
    }

    [Fact]
    public void DelayedEstimateIsProtectedOnlyWhileReportsShowThePicturesArriving()
    {
        var controller = new ScreenViewQualityController(Display, DirectScreenQualityMode.Automatic);
        var now = DateTimeOffset.UtcNow;
        controller.ReportReceiverQuality(Healthy, now);
        for (int frame = 1; frame <= 60; frame++)
            controller.ReportFrameSent(32_000, now.AddMilliseconds(frame * 33));
        now = now.AddSeconds(2);
        Assert.False(controller.ReportReceiverBitrate(2_400_000, now));
        Assert.False(controller.ReportReceiverQuality(Healthy, now));
        Assert.False(controller.ReportReceiverBitrate(2_400_000, now.AddMilliseconds(200)));
        Assert.False(controller.ReportReceiverBitrate(2_400_000, now.AddSeconds(1)));
        Assert.False(controller.ReportReceiverBitrate(2_400_000, now.AddSeconds(4)));
        Assert.True(controller.ReportReceiverBitrate(2_400_000, now.AddMilliseconds(4200)));
    }

    [Theory]
    [InlineData(188_943, 450, true)]
    [InlineData(528_382, 450, false)]
    [InlineData(528_382, 800, true)]
    [InlineData(528_382, 2100, false)]
    public void SlowFirstDecodeAccountsForTheActualSizeOfTheFirstPicture(int firstBytes, int delay, bool reduce)
    {
        var controller = new ScreenViewQualityController(Display with { Width = 3840, Height = 2160 },
            DirectScreenQualityMode.Automatic, reservedBitrate: ScreenViewSystemAudioCapture.TransportAllowance);
        var now = DateTimeOffset.UtcNow;
        controller.ReportFrameSent(firstBytes, now);
        for (int elapsed = 33; elapsed <= delay; elapsed += 33)
            controller.ReportFrameSent(24_000, now.AddMilliseconds(elapsed));
        Assert.Equal(reduce, controller.ReportReceiverQuality(default, now.AddMilliseconds(delay)));
        Assert.Equal(new ScreenViewCaptureProfile(3840, 2160, reduce ? 5 : 30), controller.Current.CaptureProfile);
        if (reduce) Assert.Equal(2_000_000 - ScreenViewSystemAudioCapture.TransportAllowance, controller.Current.TargetBitrate);
    }

    [Theory]
    [InlineData(0, 5)]
    [InlineData(2, 7)]
    [InlineData(4, 30)]
    [InlineData(8, 30)]
    public void SlowStartupDistinguishesPartialProgressFromNoPicture(int decoded, int expectedFps)
    {
        var controller = new ScreenViewQualityController(Display with { Width = 3840, Height = 2160 },
            DirectScreenQualityMode.Automatic, reservedBitrate: ScreenViewSystemAudioCapture.TransportAllowance);
        var now = DateTimeOffset.UtcNow;
        controller.ReportFrameSent(528_382, now);
        Assert.False(controller.ReportReceiverQuality(default, now.AddMilliseconds(360)));
        for (int i = 0; i < 8; i++)
            controller.ReportFrameSent(16_000, now.AddMilliseconds(365 + i * 33));
        var report = decoded == 0 ? default : new ScreenViewReceiverQuality(3840, 2160, 30, decoded, 0, 0, 0);

        Assert.Equal(expectedFps < 30, controller.ReportReceiverQuality(report, now.AddMilliseconds(610)));
        Assert.Equal(new ScreenViewCaptureProfile(3840, 2160, expectedFps), controller.Current.CaptureProfile);
    }

    [Fact]
    public void QuietDesktopAndMissingCountersAfterPlaybackCannotRestartTheStartupCheck()
    {
        var controller = new ScreenViewQualityController(Display, DirectScreenQualityMode.Automatic);
        var now = DateTimeOffset.UtcNow;
        controller.ReportFrameSent(170_000, now);
        controller.ReportVideoIdle(now.AddMilliseconds(450));
        Assert.False(controller.ReportReceiverQuality(default, now.AddMilliseconds(500)));
        Assert.False(controller.ReportReceiverQuality(Healthy, now.AddMilliseconds(600)));
        controller.ReportFrameSent(170_000, now.AddMilliseconds(700));
        Assert.False(controller.ReportReceiverQuality(default, now.AddMilliseconds(800)));
        Assert.Equal(30, controller.Current.FramesPerSecond);
    }

    [Fact]
    public void FourKOverASlowLinkCanFitBelowTheUsualMinimumWithoutReducingResolution()
    {
        var controller = new ScreenViewQualityController(Display with { Width = 3840, Height = 2160 },
            DirectScreenQualityMode.Quality, reservedBitrate: ScreenViewSystemAudioCapture.TransportAllowance);
        var now = DateTimeOffset.UtcNow;
        Assert.False(controller.ReportReceiverBitrate(2_500_000, now));
        Assert.True(controller.ReportReceiverBitrate(2_500_000, now.AddMilliseconds(200)));
        Assert.Equal(new ScreenViewCaptureProfile(3840, 2160, 5), controller.Current.CaptureProfile);
        Assert.Equal(1_872_000, controller.Current.TargetBitrate);
        Assert.True(controller.SetSource(Display));
        Assert.Equal(30, controller.Current.FramesPerSecond);
    }

    [Fact]
    public void LimitedFourKPlaybackWaitsForHeadroomBeforeSpendingMoreOnCompression()
    {
        var controller = new ScreenViewQualityController(Display with { Width = 3840, Height = 2160 },
            DirectScreenQualityMode.Automatic, reservedBitrate: ScreenViewSystemAudioCapture.TransportAllowance);
        var now = DateTimeOffset.UtcNow;
        controller.ReportReceiverBitrate(2_450_000, now);
        Assert.True(controller.ReportReceiverBitrate(2_450_000, now.AddMilliseconds(200)));
        var initial = controller.Current;
        Assert.False(controller.ReportReceiverQuality(Healthy, now.AddSeconds(1)));
        controller.ReportReceiverBitrate(2_450_000, now.AddSeconds(7));
        Assert.False(controller.ReportReceiverQuality(Healthy, now.AddSeconds(7)));
        Assert.Equal(initial, controller.Current);
        Assert.False(controller.ReportReceiverQuality(Healthy, now.AddSeconds(9)));
        controller.ReportReceiverBitrate(4_000_000, now.AddSeconds(15));
        Assert.True(controller.ReportReceiverQuality(Healthy, now.AddSeconds(15)));
        Assert.Equal(initial.CaptureProfile, controller.Current.CaptureProfile);
        Assert.Equal(3_872_000, controller.Current.TargetBitrate);
    }

    [Fact]
    public void ARecoveredPacketDoesNotPreventAnUpgradeWithAllPicturesDecoded()
    {
        var controller = new ScreenViewQualityController(Display, DirectScreenQualityMode.Automatic);
        var now = DateTimeOffset.UtcNow;
        for (int seconds = 0; seconds <= 6; seconds += 2)
        {
            for (int frame = 0; frame < 60; frame++)
                controller.ReportFrameSent(32_000, now.AddSeconds(seconds).AddMilliseconds(frame * 33));
            Assert.Equal(seconds == 6, controller.ReportReceiverQuality(Healthy with { PacketsLost = 1 },
                now.AddSeconds(seconds + 2)));
        }
        Assert.Equal(60, controller.Current.FramesPerSecond);
    }

    [Fact]
    public void ADisplayChangeClearsTheOtherDisplaysIdleAndDeliveryHistory()
    {
        var controller = new ScreenViewQualityController(Display, DirectScreenQualityMode.Automatic);
        var now = DateTimeOffset.UtcNow;
        controller.ReportFrameSent(100_000, now);
        controller.ReportVideoIdle(now.AddSeconds(1));
        controller.ReportReceiverQuality(Healthy, now.AddSeconds(1));
        controller.SetSource(Display with { Id = "display-2" });
        Assert.False(controller.ReportReceiverBitrate(2_400_000, now.AddSeconds(1)));
        Assert.True(controller.ReportReceiverBitrate(2_400_000, now.AddMilliseconds(1200)));
    }
}
