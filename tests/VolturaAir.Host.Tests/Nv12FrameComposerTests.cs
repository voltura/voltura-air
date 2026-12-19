using Xunit;
using VolturaAir.Host.Features.PhoneWebcam;

namespace VolturaAir.Host.Tests;

public sealed class Nv12FrameComposerTests
{
    [Theory]
    [InlineData(4, 0, 0, 4)]
    [InlineData(4, 0, 0, 6)]
    [InlineData(4, 0, 2, 8)]
    [InlineData(8, 2, 2, 8)]
    public void FullCanvasPreservesEveryPixelAndExcludesPadding(int stride, int left, int top, int bufferHeight)
    {
        byte[] source = Enumerable.Range(0, stride * bufferHeight * 3 / 2).Select(value => (byte)value).ToArray();
        byte[] target = Enumerable.Repeat((byte)255, 28).ToArray();

        Nv12FrameComposer.FitIntoCanvas(source, 4, 4, stride, left, top, bufferHeight, target, 4, 4);

        for (int row = 0; row < 4; ++row)
            Assert.Equal(source.AsSpan((top + row) * stride + left, 4).ToArray(), target.AsSpan(row * 4, 4).ToArray());
        for (int row = 0; row < 2; ++row)
            Assert.Equal(source.AsSpan(stride * bufferHeight + (top / 2 + row) * stride + left, 4).ToArray(), target.AsSpan(16 + row * 4, 4).ToArray());
        Assert.All(target[24..], value => Assert.Equal(255, value));
    }

    [Fact]
    public void CentersNv12WithoutScaling()
    {
        byte[] source =
        [
            20, 21, 22, 23,
            30, 31, 32, 33,
            40, 41, 42, 43,
            50, 51, 52, 53,
            60, 61, 62, 63,
            70, 71, 72, 73
        ];

        byte[] result = new byte[96];
        Nv12FrameComposer.FitIntoCanvas(source, 4, 4, 4, 0, 0, 4, result, 8, 8);

        Assert.Equal(96, result.Length);
        Assert.Equal([16, 16, 20, 21, 22, 23, 16, 16], result.AsSpan(16, 8).ToArray());
        Assert.Equal([16, 16, 50, 51, 52, 53, 16, 16], result.AsSpan(40, 8).ToArray());
        Assert.Equal([128, 128, 60, 61, 62, 63, 128, 128], result.AsSpan(72, 8).ToArray());
        Assert.Equal([128, 128, 70, 71, 72, 73, 128, 128], result.AsSpan(80, 8).ToArray());
    }

    [Fact]
    public void FitsPortraitFramesWithoutChangingAspectRatio()
    {
        byte[] source = Enumerable.Range(0, 48).Select(value => (byte)(value + 20)).ToArray();
        byte[] result = new byte[48];

        Nv12FrameComposer.FitIntoCanvas(source, 4, 8, 4, 0, 0, 8, result, 8, 4);

        Assert.Equal([16, 16, 23, 25, 16, 16, 16, 16], result.AsSpan(0, 8).ToArray());
        Assert.Equal([16, 16, 47, 49, 16, 16, 16, 16], result.AsSpan(24, 8).ToArray());
        Assert.Equal([128, 128, 55, 56, 128, 128, 128, 128], result.AsSpan(32, 8).ToArray());
    }

    [Theory]
    [InlineData(2)]
    [InlineData(10)]
    [InlineData(18)]
    [InlineData(20)]
    [InlineData(26)]
    [InlineData(38)]
    public void DownscalingAveragesOnlyVisibleSamplesInEachPlane(int width)
    {
        const int stride = 47;
        byte[] source = new byte[stride * 44 * 3 / 2];
        new Random(31).NextBytes(source);
        byte[] target = new byte[width * width * 3 / 2];
        Nv12FrameComposer.FitIntoCanvas(source, 40, 40, stride, 2, 2, 44, target, width, width);
        CheckPlane(2 * stride + 2, 0, 1);
        CheckPlane(45 * stride + 2, width * width, 2);

        void CheckPlane(int start, int output, int channels)
        {
            // Integrate over a common integer grid independently of the scaler's row weights.
            int size = 40 / channels;
            int fitted = width / channels;
            for (int y = 0; y < fitted; ++y)
                for (int x = 0; x < fitted; ++x)
                    for (int channel = 0; channel < channels; ++channel)
                    {
                        int sum = 0;
                        for (int dy = 0; dy < size; ++dy)
                            for (int dx = 0; dx < size; ++dx)
                            {
                                int row = (y * size + dy) / fitted;
                                int column = (x * size + dx) / fitted;
                                sum += source[start + row * stride + column * channels + channel];
                            }
                        Assert.Equal((sum + size * size / 2) / (size * size), target[output++]);
                    }
        }
    }

    [Theory]
    [InlineData(0)]
    [InlineData(1)]
    public void HalvingCheckerboardIsStableAcrossOnePixelMovement(int phase)
    {
        byte[] source = new byte[64 * 32 * 3 / 2];
        for (int y = 0; y < 32; ++y)
            for (int x = 0; x < 64; ++x)
                source[y * 64 + x] = (byte)(((x + y + phase) & 1) == 0 ? 16 : 235);
        byte[] result = new byte[32 * 16 * 3 / 2];
        Nv12FrameComposer.FitIntoCanvas(source, 64, 32, 64, 0, 0, 32, result, 32, 16);
        Assert.All(result[..(32 * 16)], value => Assert.Equal(126, value));
    }

    [Theory]
    [InlineData(4096, 4096, 2, 2)]
    [InlineData(2148, 2, 1920, 2)]
    [InlineData(2, 2140, 2, 1080)]
    public void DownscalingUsesEveryPixelAlongTheLimitingDimension(
        int sourceWidth, int sourceHeight, int targetWidth, int targetHeight)
    {
        byte[] source = new byte[sourceWidth * sourceHeight * 3 / 2];
        Array.Fill(source, byte.MaxValue);
        byte[] result = new byte[targetWidth * targetHeight * 3 / 2];
        Nv12FrameComposer.FitIntoCanvas(
            source, sourceWidth, sourceHeight, sourceWidth, 0, 0, sourceHeight, result, targetWidth, targetHeight);

        Assert.All(result, value => Assert.Equal(byte.MaxValue, value));
    }

    [Theory]
    [InlineData(int.MaxValue - 1, 0, 2)]
    [InlineData(0, int.MaxValue - 1, 2)]
    [InlineData(0, 0, 3)]
    public void RejectsOverflowingAperturesAndIncompleteChromaRows(int left, int top, int bufferHeight)
    {
        Assert.Throws<ArgumentException>(() =>
            Nv12FrameComposer.FitIntoCanvas(new byte[12], 2, 2, 2, left, top, bufferHeight, new byte[6], 2, 2));
    }

    [Fact]
    public void ExcludesCodecPaddingFromVisibleFrame()
    {
        byte[] source =
        [
            99, 99, 20, 21, 22, 23, 99, 99,
            99, 99, 30, 31, 32, 33, 99, 99,
            99, 99, 40, 41, 42, 43, 99, 99
        ];
        byte[] result = new byte[36];

        Nv12FrameComposer.FitIntoCanvas(source, 4, 2, 8, 2, 0, 2, result, 4, 6);

        Assert.Equal([20, 21, 22, 23], result.AsSpan(8, 4).ToArray());
        Assert.Equal([30, 31, 32, 33], result.AsSpan(12, 4).ToArray());
        Assert.Equal([40, 41, 42, 43], result.AsSpan(28, 4).ToArray());
    }

    [Fact]
    public void ReusesCallerBuffersWithoutAllocating()
    {
        byte[] source = new byte[24];
        byte[] target = new byte[96];
        Nv12FrameComposer.FitIntoCanvas(source, 4, 4, 4, 0, 0, 4, target, 8, 8);
        long before = GC.GetAllocatedBytesForCurrentThread();

        for (int index = 0; index < 100; ++index)
            Nv12FrameComposer.FitIntoCanvas(source, 4, 4, 4, 0, 0, 4, target, 8, 8);

        Assert.Equal(0, GC.GetAllocatedBytesForCurrentThread() - before);
    }

    [Fact]
    public void ReusesFullSizePortraitBuffersWithoutAllocating()
    {
        byte[] source = new byte[1088 * 1920 * 3 / 2];
        byte[] target = new byte[1920 * 1080 * 3 / 2];
        Nv12FrameComposer.FitIntoCanvas(source, 1080, 1920, 1088, 0, 0, 1920, target, 1920, 1080);
        long before = GC.GetAllocatedBytesForCurrentThread();

        for (int index = 0; index < 5; ++index)
            Nv12FrameComposer.FitIntoCanvas(source, 1080, 1920, 1088, 0, 0, 1920, target, 1920, 1080);

        Assert.Equal(0, GC.GetAllocatedBytesForCurrentThread() - before);
    }
}
