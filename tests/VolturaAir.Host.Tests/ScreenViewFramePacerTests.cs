namespace VolturaAir.Host.Tests;

public sealed class ScreenViewFramePacerTests
{
    [Theory]
    [InlineData(true, false)]
    [InlineData(true, true)]
    [InlineData(false, false)]
    [InlineData(false, true)]
    public void EncodingOnlyReleasesItsOwnTimerRequest(bool accepted, bool encoderFails)
    {
        var events = new List<string>();
        void Encode()
        {
            using var timer = new ScreenViewEncodeTimer(
                period => { events.Add($"begin-{period}"); return accepted ? 0u : 97u; },
                period => { events.Add($"end-{period}"); return 0; });
            events.Add("encode");
            if (encoderFails) throw new InvalidOperationException("Injected encoder failure.");
        }

        if (encoderFails) Assert.Throws<InvalidOperationException>(Encode);
        else Encode();
        Assert.Equal(accepted ? ["begin-4", "encode", "end-4"] : ["begin-4", "encode"], events);
    }

    [Fact]
    public void ContinuousHighRefreshSourceCannotExceedSelectedFrameRate()
    {
        var pacer = new ScreenViewFramePacer(timestampFrequency: 120);
        int encoded = 0;

        for (long timestamp = 0; timestamp < 120; timestamp++)
        {
            if (pacer.ShouldEncode(timestamp, framesPerSecond: 30)) encoded++;
        }

        Assert.Equal(30, encoded);
    }

    [Fact]
    public void PendingPresentWaitsOnlyForTheRemainingFrameTime()
    {
        var pacer = new ScreenViewFramePacer(1_000);
        Assert.True(pacer.ShouldEncode(100, 30));
        Assert.False(pacer.ShouldEncode(132, 30));
        Assert.Equal(2u, pacer.WaitMilliseconds(132, 30));
        Assert.Equal(0u, pacer.WaitMilliseconds(134, 30));
        Assert.Equal(0u, pacer.WaitMilliseconds(132, 60));
        Assert.True(pacer.ShouldEncode(134, 30));
    }

    [Fact]
    public void ResetAllowsTheNextFrameImmediately()
    {
        var pacer = new ScreenViewFramePacer(timestampFrequency: 1_000);
        Assert.True(pacer.ShouldEncode(100, framesPerSecond: 30));
        Assert.False(pacer.ShouldEncode(101, framesPerSecond: 30));

        pacer.Reset();

        Assert.True(pacer.ShouldEncode(101, framesPerSecond: 30));
    }

    [Theory]
    [InlineData(75)]
    [InlineData(144)]
    public void NonDivisibleDisplayRefreshRetainsTheSelectedFrameRate(int sourceFramesPerSecond)
    {
        const int frequency = 360_000;
        var pacer = new ScreenViewFramePacer(frequency);
        int sourceInterval = frequency / sourceFramesPerSecond;
        int encoded = 0;

        for (long timestamp = 0; timestamp < frequency; timestamp += sourceInterval)
        {
            if (pacer.ShouldEncode(timestamp, framesPerSecond: 60)) encoded++;
        }

        Assert.InRange(encoded, 59, 60);
    }
}
