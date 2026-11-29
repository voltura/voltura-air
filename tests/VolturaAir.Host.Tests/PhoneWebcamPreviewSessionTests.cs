using VolturaAir.Host.Features.PhoneWebcam;
using Vortice.MediaFoundation;

namespace VolturaAir.Host.Tests;

public sealed class PhoneWebcamPreviewSessionTests
{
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
