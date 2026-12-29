namespace VolturaAir.Host.Tests;

using System.Drawing;
using SharpGen.Runtime;
using Vortice.DXGI;

public sealed class DxgiScreenViewCaptureSourceTests
{
    [Theory]
    [InlineData(1, true, true)]
    [InlineData(0, false, true)]
    [InlineData(0, true, false)]
    public void MaskedFramesKeepStreamingWithNormalPointerReuse(long presentTime, bool cached, bool expected)
    {
        var frame = new OutduplFrameInfo { LastPresentTime = presentTime, ProtectedContentMaskedOut = true };
        Assert.Equal(expected, DxgiScreenViewCaptureSource.ShouldUseDesktopFrame(frame, cached));
    }

    [Theory]
    [InlineData(0x887A0026u, true)] // Access lost on desktop/display mode transition
    [InlineData(0x887A0005u, true)] // Device removed
    [InlineData(0x887A0007u, true)] // Device reset
    [InlineData(0x887A0004u, true)] // Mode temporarily unsupported
    [InlineData(0x887A0022u, true)] // Duplication temporarily unavailable
    [InlineData(0x887A0028u, false)] // Session disconnected
    [InlineData(0x80070005u, false)] // Access denied
    [InlineData(0x887A0001u, false)] // Invalid call
    public void OnlyRecoverableNativeTransitionsAllowCaptureRecreation(uint result, bool expected)
    {
        Assert.Equal(expected, DxgiScreenViewCaptureSource.IsRecoverableCaptureResult(unchecked((int)result)));
    }

    [Fact]
    public void GpuConversionDeviceResetAllowsRecoveryButUnsupportedFormatsStop()
    {
        var deviceReset = new SharpGenException(new Result(unchecked((int)0x887A0007u)));
        ScreenViewCaptureException recoverable = DxgiScreenViewCaptureSource.CreateVideoConversionFailure(deviceReset);
        Assert.Equal("capture-device-lost", recoverable.Code);
        Assert.Same(deviceReset, recoverable.InnerException);
        Assert.True(recoverable.CanRetryCapture);

        var unsupported = new NotSupportedException();
        ScreenViewCaptureException permanent = DxgiScreenViewCaptureSource.CreateVideoConversionFailure(unsupported);
        Assert.Equal("encoder-unavailable", permanent.Code);
        Assert.Same(unsupported, permanent.InnerException);
        Assert.False(permanent.CanRetryCapture);
    }

    [Fact]
    public void GpuResetDuringEncodingUsesDisplayRecoveryInsteadOfDroppingQuality()
    {
        var deviceReset = new SharpGenException(new Result(unchecked((int)0x887A0007u)));

        ScreenViewCaptureException recoverable = DxgiScreenViewCaptureSource.CreateVideoEncodingFailure(deviceReset);

        Assert.True(recoverable.CanRetryCapture);
        Assert.Equal("capture-device-lost", recoverable.Code);
        Assert.Same(deviceReset, recoverable.InnerException);
        Assert.False(DxgiScreenViewCaptureSource.CreateVideoEncodingFailure(new InvalidOperationException()).CanRetryCapture);
    }

    [Theory]
    [InlineData(1u, 9u, 4u, 2u, 8, true, 2)]
    [InlineData(1u, 9u, 4u, 1u, 8, false, 0)]
    [InlineData(1u, 9u, 3u, 2u, 8, false, 0)]
    [InlineData(2u, 9u, 4u, 40u, 160, true, 4)]
    [InlineData(4u, 9u, 4u, 40u, 159, false, 0)]
    [InlineData(0u, 9u, 4u, 40u, 160, false, 0)]
    [InlineData(2u, 513u, 4u, 2052u, 8208, false, 0)]
    public void CursorShapeLayoutRejectsOversizeTruncatedAndInconsistentBuffers(
        uint type, uint width, uint rows, uint pitch, int bytes, bool valid, int expectedHeight)
    {
        var shape = new OutduplPointerShapeInfo { Type = type, Width = width, Height = rows, Pitch = pitch };
        Assert.Equal(valid, DxgiScreenViewCaptureSource.TryGetCursorShapeLayout(shape, bytes, out int actualWidth, out int height));
        Assert.Equal(valid ? (int)width : 0, actualWidth);
        Assert.Equal(expectedHeight, height);
    }

    [Fact]
    public void ScreenshotEncodingStreamStopsOnCancellation()
    {
        using var cancellation = new CancellationTokenSource();
        using var stream = new DxgiScreenViewCaptureSource.BoundedScreenshotStream(64, cancellation.Token);
        cancellation.Cancel();

        Assert.Throws<OperationCanceledException>(() => stream.Write([1, 2, 3]));
        Assert.Equal(0, stream.Length);
    }

    [Fact]
    public void ScreenshotEncodingStreamRejectsTheFirstByteBeyondItsBound()
    {
        using var stream = new DxgiScreenViewCaptureSource.BoundedScreenshotStream(3, CancellationToken.None);

        stream.Write([1, 2, 3]);
        Assert.Throws<IOException>(() => stream.WriteByte(4));
        Assert.True(stream.LimitExceeded);
        Assert.Equal(3, stream.Length);
    }

    [Fact]
    public void ScreenshotEncodingStreamBoundsExplicitLengthAndBackingCapacity()
    {
        using var stream = new DxgiScreenViewCaptureSource.BoundedScreenshotStream(768, CancellationToken.None);
        stream.Write(new byte[513]);
        stream.Write(new byte[255]);

        Assert.Equal(768, stream.Length);
        Assert.Equal(768, stream.Capacity);
        Assert.Throws<IOException>(() => stream.SetLength(769));
        Assert.True(stream.LimitExceeded);
        Assert.Equal(768, stream.Length);
    }

    [Fact]
    public void ScreenshotEncoderPreservesOpaqueRgbPixelsAtNativeSize()
    {
        using var bitmap = new Bitmap(3, 2, DxgiScreenViewCaptureSource.ScreenshotPixelFormat);
        bitmap.SetPixel(0, 0, Color.FromArgb(0, 17, 83, 139));
        bitmap.SetPixel(2, 1, Color.FromArgb(75, 129, 211, 27));
        using Stream content = DxgiScreenViewCaptureSource.EncodeScreenshot(bitmap, 4096, CancellationToken.None).Content;
        using var png = new Bitmap(content);

        Assert.Equal(bitmap.Size, png.Size);
        Assert.Equal(Color.FromArgb(255, 17, 83, 139), png.GetPixel(0, 0));
        Assert.Equal(Color.FromArgb(255, 129, 211, 27), png.GetPixel(2, 1));
    }

    [Fact]
    public void NativeScreenshotEncoderReportsTheSizeLimit()
    {
        using var bitmap = new Bitmap(3, 2, DxgiScreenViewCaptureSource.ScreenshotPixelFormat);

        var error = Assert.Throws<ScreenViewCaptureException>(() =>
            DxgiScreenViewCaptureSource.EncodeScreenshot(bitmap, 16, CancellationToken.None));

        Assert.Equal("screenshot-too-large", error.Code);
    }

    [Theory]
    [InlineData(768, 1024, 768, 1024, 768, 1024)]
    [InlineData(1080, 1920, 720, 720, 404, 720)]
    [InlineData(2561, 1441, 2561, 1441, 2560, 1440)]
    public void VideoFitsTheOrientedDesktopBoundsAndEncoderAlignment(
        int desktopWidth, int desktopHeight, int capWidth, int capHeight, int width, int height)
    {
        Assert.Equal(new Size(width, height), DxgiScreenViewCaptureSource.FitVideoSize(
            desktopWidth, desktopHeight, new ScreenViewCaptureProfile(capWidth, capHeight)));
    }

    [Fact]
    public void PortraitCursorKeepsItsOutputLocalGeometryAndOriginalPng()
    {
        byte[] shape = [1, 2, 3];
        var cursor = new ScreenViewCursorUpdate(true, -4, 200, 3, 7, 16, 24, shape);
        var projection = new ScreenViewCursorProjection(768, 1024);
        Assert.Null(projection.Update(cursor, cursor));
        ScreenViewCursorUpdate initial = projection.Update(null, cursor, new Size(768, 1024))!;
        Assert.Equal(cursor, initial);
        Assert.Same(shape, initial.PngBytes);
        ScreenViewCursorUpdate moved = projection.Update(cursor with { Y = 240, PngBytes = null }, cursor with { Y = 240 })!;
        Assert.Equal((-4, 240, 16, 24), (moved.X, moved.Y, moved.Width, moved.Height));
        Assert.Null(moved.PngBytes);
    }

    [Fact]
    public void AStationaryCursorIsRescaledOnlyWhenEncodedDimensionsChange()
    {
        var cursor = new ScreenViewCursorUpdate(true, 304, 514, 6, 8, 16, 24, [1, 2, 3]);
        var projection = new ScreenViewCursorProjection(768, 1024);
        Assert.NotNull(projection.Update(cursor, cursor, new Size(768, 1024)));
        Assert.Null(projection.Update(null, cursor));
        ScreenViewCursorUpdate movedBeforeResize = projection.Update(cursor with { X = 300, PngBytes = null }, cursor)!;
        Assert.Equal(300, movedBeforeResize.X);

        ScreenViewCursorUpdate resized = projection.Update(null, cursor, new Size(384, 510))!;
        Assert.Equal((152, 256, 3, 4, 8, 12), (resized.X, resized.Y, resized.HotSpotX, resized.HotSpotY, resized.Width, resized.Height));
        Assert.Null(resized.PngBytes);
        Assert.Null(projection.Update(null, cursor, new Size(384, 510)));
    }
}
