using Vortice.Direct3D11;

namespace VolturaAir.Host.Tests;

public sealed class ScreenViewEncoderSessionTests
{
    [Fact]
    public void StaticOrPacedOutFramesDoNotConsumeCoalescedRecoveryRequests()
    {
        var encoder = new FakeEncoder();
        int created = 0;
        using var session = new ScreenViewEncoderSession((_, _, _, _) => { created++; return encoder; });
        session.Configure(1280, 720, 30, 4_000_000, false);
        session.Encode(null!); // Fake encoder does not touch a GPU surface.
        Assert.False(session.KeyFramePending);
        session.Configure(1280, 720, 30, 4_000_000, true);
        session.Configure(1280, 720, 30, 4_000_000, true);
        session.Configure(1280, 720, 30, 4_000_000, false);
        Assert.True(session.KeyFramePending);
        Assert.Equal(0, encoder.Requests);
        Assert.True(session.Encode(null!).IsKeyFrame);
        Assert.False(session.KeyFramePending);
        Assert.Equal(1, encoder.Requests);
        Assert.Equal(1, created);
    }

    [Theory]
    [InlineData(true, false, 1)]
    [InlineData(false, false, 2)]
    [InlineData(true, true, 2)]
    public void RecoveryUsesReplacementOnlyForRejectedOrIgnoredControls(bool supported, bool ignored, int expectedCreations)
    {
        var encoders = new List<FakeEncoder>();
        using var session = new ScreenViewEncoderSession((_, _, _, _) =>
        {
            var encoder = new FakeEncoder { SupportsKeyframes = supported, IgnoresKeyframes = ignored };
            encoders.Add(encoder);
            return encoder;
        });
        session.Configure(1280, 720, 30, 4_000_000, false);
        session.Encode(null!);
        session.Configure(1280, 720, 30, 4_000_000, true);
        session.Encode(null!);
        if (session.KeyFramePending) session.Encode(null!);
        Assert.False(session.KeyFramePending);
        Assert.Equal(expectedCreations, encoders.Count);
        Assert.Equal(expectedCreations == 2, encoders[0].Disposed);
    }

    [Theory]
    [InlineData(true, 1)]
    [InlineData(false, 2)]
    public void BitrateOnlyChangeReusesEncoderWhenSupported(bool supported, int expected)
    {
        var encoders = new List<FakeEncoder>();
        using var session = new ScreenViewEncoderSession((_, _, _, _) =>
        {
            var encoder = new FakeEncoder { SupportsBitrate = supported };
            encoders.Add(encoder);
            return encoder;
        });
        session.Configure(1280, 720, 30, 4_000_000, false);
        session.Encode(null!);
        session.Configure(1280, 720, 30, 2_000_000, false);
        session.Encode(null!);
        Assert.Equal(expected, encoders.Count);
        Assert.Equal(!supported, encoders[0].Disposed);
    }

    [Fact]
    public void RejectedLiveBitrateControlCanReuseTheTransformThroughMediaTypeNegotiation()
    {
        var encoder = new FakeEncoder { SupportsBitrate = false, SetRate = (_, _) => true };
        int created = 0;
        using var session = new ScreenViewEncoderSession((_, _, _, _) => { created++; return encoder; });
        session.Configure(3840, 2160, 5, 5_333_333, false);
        using var first = session.Encode(null!);
        session.Configure(3840, 2160, 5, 3_872_000, false);
        session.Configure(3840, 2160, 5, 1_872_000, false);
        Assert.True(session.KeyFramePending);
        Assert.Empty(encoder.Rates);
        using var changed = session.Encode(null!);
        Assert.True(changed.IsKeyFrame);
        Assert.Equal((5, 1_872_000), Assert.Single(encoder.Rates));
        Assert.False(session.KeyFramePending);
        Assert.False(encoder.Disposed);
        Assert.Equal(1, created);
    }

    [Theory]
    [InlineData(640, 360, 30)]
    [InlineData(1280, 720, 15)]
    public void DimensionOrUnsupportedFrameRateChangesDisposeAndReplace(int width, int height, int fps)
    {
        var old = new FakeEncoder();
        var next = new FakeEncoder();
        int created = 0;
        using var session = new ScreenViewEncoderSession((_, _, _, _) => ++created == 1 ? old : next);
        session.Configure(1280, 720, 30, 4_000_000, false);
        session.Encode(null!);
        session.Configure(width, height, fps, 4_000_000, false);
        Assert.True(session.KeyFramePending);
        using var recovery = session.Encode(null!);
        Assert.True(old.Disposed);
        Assert.True(recovery.IsKeyFrame);
        Assert.Equal(2, created);
    }

    [Fact]
    public void RateChangesCoalesceUntilTheNextSurfaceAndRestartWithAnIndependentFrame()
    {
        var encoder = new FakeEncoder { SetRate = (_, _) => true };
        int created = 0;
        using var session = new ScreenViewEncoderSession((_, _, _, _) => { created++; return encoder; });
        session.Configure(1280, 720, 30, 4_000_000, false);
        using var initial = session.Encode(null!);

        session.Configure(1280, 720, 60, 8_000_000, true);
        session.Configure(1280, 720, 15, 2_000_000, false);
        session.Configure(1280, 720, 15, 1_800_000, false);
        Assert.Empty(encoder.Rates);
        Assert.True(session.KeyFramePending);
        using var changed = session.Encode(null!);
        Assert.True(changed.IsKeyFrame);
        Assert.False(session.KeyFramePending);
        Assert.Equal((15, 1_800_000), Assert.Single(encoder.Rates));
        Assert.False(encoder.Disposed);
        Assert.Equal(1, created);
        using var next = session.Encode(null!);
        Assert.False(next.IsKeyFrame);
    }

    [Theory]
    [InlineData("declined")]
    [InlineData("configure")]
    [InlineData("input")]
    [InlineData("ignored")]
    public void FailedRateChangeReplacesOnTheSameSurfaceAndIsNotRetried(string failure)
    {
        var encoder = new FakeEncoder
        {
            SetRate = (_, _) => failure == "configure" ? throw new NotSupportedException() : failure != "declined",
            FailFirstChangedFrame = failure == "input",
            IgnoresKeyframes = failure == "ignored"
        };
        var replacement = new FakeEncoder { SetRate = (_, _) => true };
        int created = 0;
        using var session = new ScreenViewEncoderSession((_, _, _, _) => ++created switch
        {
            1 => encoder,
            2 => replacement,
            _ => new FakeEncoder()
        });
        session.Configure(1280, 720, 30, 4_000_000, false);
        using var initial = session.Encode(null!);
        session.Configure(1280, 720, 60, 8_000_000, false);
        using var changed = session.Encode(null!);
        Assert.True(encoder.Disposed);
        Assert.True(changed.IsKeyFrame);
        Assert.False(session.KeyFramePending);
        Assert.Equal(2, created);
        if (failure == "ignored")
            Assert.Throws<ObjectDisposedException>(() => encoder.Last!.Bytes.Length);
        session.Configure(1280, 720, 30, 4_000_000, false);
        using var next = session.Encode(null!);
        Assert.Empty(replacement.Rates);
        Assert.True(replacement.Disposed);
        Assert.Equal(3, created);
    }

    [Fact]
    public void ADriverWithALockedKeyframeIntervalCanStillChangeOtherRates()
    {
        var locked = new FakeEncoder { RequiresRestart = true };
        var replacement = new FakeEncoder { SetRate = (_, _) => true };
        int created = 0;
        using var session = new ScreenViewEncoderSession((_, _, _, _) => ++created == 1 ? locked : replacement);
        session.Configure(3840, 2160, 30, 32_000_000, false);
        using var high = session.Encode(null!);
        session.Configure(3840, 2160, 20, 21_333_333, false);
        using var reset = session.Encode(null!);
        Assert.True(locked.Disposed);
        Assert.True(reset.IsKeyFrame);
        session.Configure(3840, 2160, 15, 16_000_000, false);
        using var next = session.Encode(null!);
        Assert.True(next.IsKeyFrame);
        Assert.Equal((15, 16_000_000), Assert.Single(replacement.Rates));
        Assert.Equal(2, created);
    }

    [Fact]
    public void NewDimensionsDiscardAPendingRateChange()
    {
        var encoder = new FakeEncoder { SetRate = (_, _) => true };
        int created = 0;
        using var session = new ScreenViewEncoderSession((_, _, _, _) => ++created == 1 ? encoder : new FakeEncoder());
        session.Configure(1280, 720, 30, 4_000_000, false);
        using var first = session.Encode(null!);
        session.Configure(1280, 720, 60, 8_000_000, false);
        session.Configure(640, 360, 60, 2_000_000, false);
        Assert.True(encoder.Disposed);
        Assert.Empty(encoder.Rates);
        using var changed = session.Encode(null!);
        Assert.True(changed.IsKeyFrame);
        Assert.Equal(2, created);
    }

    [Fact]
    public void FailedCreationKeepsRecoveryPendingAndDisposedSessionCannotRestart()
    {
        using var session = new ScreenViewEncoderSession((_, _, _, _) => throw new InvalidOperationException("injected"));
        session.Configure(1280, 720, 30, 4_000_000, true);
        Assert.Throws<InvalidOperationException>(() => session.Encode(null!));
        Assert.True(session.KeyFramePending);
        session.Dispose();
        Assert.Throws<ObjectDisposedException>(() => session.Encode(null!));
    }

    private sealed class FakeEncoder : IScreenViewFrameEncoder
    {
        public bool SupportsKeyframes { get; init; } = true;
        public bool SupportsBitrate { get; init; } = true;
        public bool IgnoresKeyframes { get; init; }
        public Func<int, int, bool>? SetRate { get; init; }
        public List<(int Fps, int Bitrate)> Rates { get; } = [];
        public bool FailFirstChangedFrame { get; init; }
        public ScreenViewEncodedFrame? Last { get; private set; }
        public bool Disposed { get; private set; }
        public int Requests { get; private set; }
        private bool _keyframe = true;
        public bool TryRequestKeyFrame()
        {
            Requests++;
            if (SupportsKeyframes && !IgnoresKeyframes) _keyframe = true;
            return SupportsKeyframes;
        }
        public bool TrySetBitrate(int bitrate) => SupportsBitrate;
        public bool RequiresRestart { get; init; }
        public ScreenViewRateChange ChangeRate(int framesPerSecond, int bitrate)
        {
            Rates.Add((framesPerSecond, bitrate));
            if (RequiresRestart) return ScreenViewRateChange.RestartRequired;
            return SetRate?.Invoke(framesPerSecond, bitrate) == true
                ? ScreenViewRateChange.Applied : ScreenViewRateChange.Unsupported;
        }
        public ScreenViewEncodedFrame Encode(ID3D11Texture2D surface)
        {
            if (FailFirstChangedFrame && Rates.Count > 0) throw new ScreenViewCaptureException("encoder-failed", "Injected input failure.");
            bool keyframe = _keyframe;
            _keyframe = false;
            return Last = new([1], 1280, 720, 30, keyframe);
        }
        public void Dispose() => Disposed = true;
    }
}
