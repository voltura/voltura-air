using VolturaAir.Host.Features.PhoneWebcam;
using Vortice.MediaFoundation;

namespace VolturaAir.Host.Tests;

public sealed class PhoneWebcamPreviewSessionTests
{
    [Fact]
    public unsafe void PreviewMatchesScalarConversionIncludingLastGroupAndClippedColors()
    {
        const int width = PhoneWebcamFrameContract.Width;
        const int height = PhoneWebcamFrameContract.Height;
        byte[] source = new byte[PhoneWebcamFrameContract.FrameBytes];
        new Random(73).NextBytes(source);
        byte[] expected = new byte[PhoneWebcamPreviewSession.PreviewStride * PhoneWebcamPreviewSession.PreviewHeight];
        int i = 0;
        for (int y = 0; y < height; y += 2)
        {
            for (int x = 0; x < width; x += 2)
            {
                int total = 0;
                for (int dy = 0; dy < 2; dy++)
                    for (int dx = 0; dx < 2; dx++)
                        total += source[(y + dy) * width + x + dx];
                int luma = Math.Max(0, (total + 2) / 4 - 16);
                int uv = width * height + y / 2 * width + (x & ~1);
                int u = source[uv] - 128;
                int v = source[uv + 1] - 128;
                expected[i++] = (byte)Math.Clamp((298 * luma + 516 * u + 128) >> 8, 0, 255);
                expected[i++] = (byte)Math.Clamp((298 * luma - 100 * u - 208 * v + 128) >> 8, 0, 255);
                expected[i++] = (byte)Math.Clamp((298 * luma + 409 * v + 128) >> 8, 0, 255);
                expected[i++] = 255;
            }
        }
        byte[] actual = new byte[expected.Length + 1];
        actual[^1] = 123;
        fixed (byte* pointer = source)
            PhoneWebcamPreviewSession.ConvertNv12ToPreview((nint)pointer, actual);
        Assert.True(actual.AsSpan(0, expected.Length).SequenceEqual(expected));
        Assert.Equal(123, actual[^1]);
        Assert.Throws<ArgumentException>(() =>
        {
            fixed (byte* pointer = source)
                PhoneWebcamPreviewSession.ConvertNv12ToPreview((nint)pointer, new byte[expected.Length - 1]);
        });
    }

    [Fact]
    public void PreviewValidatesNegotiatedFormatEvenWhenTheBufferSizeWouldMatch()
    {
        const ulong landscape = (1920UL << 32) | 1080;
        const ulong portrait = (1080UL << 32) | 1920;

        PhoneWebcamPreviewSession.ValidateCaptureType(VideoFormatGuids.NV12, landscape);
        Assert.Throws<InvalidOperationException>(() => PhoneWebcamPreviewSession.ValidateCaptureType(VideoFormatGuids.NV12, portrait));
        Assert.Throws<InvalidOperationException>(() => PhoneWebcamPreviewSession.ValidateCaptureType(Guid.Empty, landscape));
    }

    [Theory]
    [InlineData("Voltura Air Webcam", 3)]
    [InlineData("Voltura Air Webcam (Windows Virtual Camera)", 2)]
    [InlineData("Voltura Air Webcam (Virtuell Windows-kamera)", 1)]
    [InlineData("Voltura Air Webcam (Windows Virtual Camera) (redirected)", 0)]
    [InlineData("Voltura Air Webcam Pro", 0)]
    [InlineData("Integrated Camera", 0)]
    [InlineData(null, 0)]
    public void KnownLocalNamesTakePrecedenceOverSuffixedFallbackNames(string? name, int priority) =>
        Assert.Equal(priority, PhoneWebcamPreviewSession.GetLocalCameraNamePriority(name));

    [Fact]
    public void EndOfStreamIsReportedInsteadOfPollingTheClosedReader()
    {
        InvalidOperationException failure = Assert.Throws<InvalidOperationException>(() =>
            PhoneWebcamPreviewSession.ValidateCaptureFlags(SourceReaderFlag.EndOfStream));
        Assert.Equal("The Windows camera stopped sending preview frames.", failure.Message);
    }

    [Fact]
    public void AStreamTickWithoutASampleCanContinue()
    {
        PhoneWebcamPreviewSession.ValidateCaptureFlags(SourceReaderFlag.StreamTick);
    }
}
