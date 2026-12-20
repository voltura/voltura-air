using System.Drawing;
using System.Runtime.InteropServices;
using VolturaAir.Host.Features.Apps;

namespace VolturaAir.Host.Tests;

public sealed partial class AppsWindowPreviewCaptureTests
{
    private const uint Blackness = 0x00000042;
    private const uint Whiteness = 0x00FF0062;
    private static readonly Size WindowSize = new(200, 120);
    private static readonly Size ClientSize = new(160, 100);

    [Fact]
    public void MinimizedPreviewRequiresInteriorContentBeyondTheWindowFrame()
    {
        using var bitmap = new Bitmap(320, 180);
        using var graphics = Graphics.FromImage(bitmap);
        graphics.Clear(Color.DimGray);
        graphics.FillRectangle(Brushes.White, 0, 0, bitmap.Width, 20);
        Assert.False(AppsWindowPreviewCapture.HasThumbnailContent(bitmap));
        graphics.FillRectangle(Brushes.Blue, 0, 20, bitmap.Width / 2, 160);
        Assert.True(AppsWindowPreviewCapture.HasThumbnailContent(bitmap));
    }

    [Fact]
    public void InvalidMinimizedSourceDoesNotReturnTheDestinationBackground()
    {
        using var scope = HostSettingsRegistry.BeginIsolatedScope();
        var result = AppsWindowPreviewCapture.CaptureMinimized(0, TestContext.Current.CancellationToken);
        Assert.False(result.Succeeded);
        Assert.Null(result.Content);
    }

    [Fact]
    public void CancelledMinimizedPreviewDoesNotStartCapture()
    {
        using var scope = HostSettingsRegistry.BeginIsolatedScope();
        var cancelled = new CancellationToken(canceled: true);
        Assert.Throws<OperationCanceledException>(() => AppsWindowPreviewCapture.CaptureMinimized(0, cancelled));
    }

    [Fact]
    public void PreviewPreservesRgbPixelsWrittenByGdi()
    {
        var result = AppsWindowPreviewCapture.Capture(nint.Zero, WindowSize, ClientSize,
            _ => true,
            (_, target, _) => PatBlt(target, 0, 0, ClientSize.Width / 2, ClientSize.Height, Whiteness), TestContext.Current.CancellationToken);

        Assert.True(result.Succeeded);
        using var image = new MemoryStream(Assert.IsType<byte[]>(result.Content));
        using var bitmap = new Bitmap(image);
        Assert.True(bitmap.GetPixel(20, 60).R > 245);
        Assert.True(bitmap.GetPixel(140, 60).R < 10);
    }

    [Fact]
    public void PreviewAcceptsAUniformWindowWhenItDiffersFromTheClearedCaptureSurface()
    {
        var result = AppsWindowPreviewCapture.Capture(nint.Zero, WindowSize, ClientSize,
            _ => true,
            (_, target, _) => PatBlt(target, 0, 0, ClientSize.Width, ClientSize.Height, Whiteness), TestContext.Current.CancellationToken);

        Assert.True(result.Succeeded);
    }

    [Fact]
    public void UnsupportedWindowSizeCanStillUseABoundedClientArea()
    {
        var flags = new List<uint>();
        var result = AppsWindowPreviewCapture.Capture(nint.Zero, new Size(8192, 8192), ClientSize,
            _ => true,
            (_, target, flag) =>
            {
                flags.Add(flag);
                return PatBlt(target, 0, 0, ClientSize.Width, ClientSize.Height, Whiteness);
            }, TestContext.Current.CancellationToken);

        Assert.True(result.Succeeded);
        Assert.Equal([3u], flags);
    }

    [Theory]
    [InlineData(3u)]
    [InlineData(1u)]
    public void ClientContentIsPreferredToAWindowThatPrintsOnlyItsTitleBar(uint workingClientFlag)
    {
        var flags = new List<uint>();
        var result = AppsWindowPreviewCapture.Capture(nint.Zero, WindowSize, ClientSize,
            _ => true,
            (_, target, flag) =>
            {
                flags.Add(flag);
                return flag == workingClientFlag
                    ? PatBlt(target, 42, 55, 15, 15, Whiteness)
                    : flag is 2 or 0 && PatBlt(target, 0, 0, WindowSize.Width, 10, Whiteness);
            }, TestContext.Current.CancellationToken);

        Assert.True(result.Succeeded);
        Assert.Equal(ClientSize.Width, result.Width);
        Assert.Equal(ClientSize.Height, result.Height);
        Assert.Equal(workingClientFlag, flags[^1]);
        Assert.All(flags, flag => Assert.True(flag is 3 or 1));
        using var image = new MemoryStream(Assert.IsType<byte[]>(result.Content));
        using var bitmap = new Bitmap(image);
        Assert.True(bitmap.GetPixel(49, 62).R > 230);
    }

    [Fact]
    public void PreviewRejectsAllBlankOrUnavailableCaptureModes()
    {
        var flags = new List<uint>();
        var result = AppsWindowPreviewCapture.Capture(nint.Zero, WindowSize, ClientSize,
            _ => true,
            (_, target, flag) =>
            {
                flags.Add(flag);
                return flag == 3 && PatBlt(target, 0, 0, ClientSize.Width, ClientSize.Height, Blackness);
            }, TestContext.Current.CancellationToken);

        Assert.False(result.Succeeded);
        Assert.Null(result.Content);
        Assert.Equal([3u, 1u, 2u, 0u], flags);
    }

    [Theory]
    [InlineData(2u)]
    [InlineData(1u)]
    [InlineData(0u)]
    public void FramedAndLegacyCaptureModesCanStillSupplyThePreview(uint supportedFlag)
    {
        var flags = new List<uint>();
        var result = AppsWindowPreviewCapture.Capture(nint.Zero, WindowSize, ClientSize,
            _ => true,
            (_, target, flag) =>
            {
                flags.Add(flag);
                return flag == supportedFlag && PatBlt(target, 0, 0, 10, 10, Whiteness);
            }, TestContext.Current.CancellationToken);

        Assert.True(result.Succeeded);
        Assert.Equal(supportedFlag, flags[^1]);
        Size expectedSize = supportedFlag == 1 ? ClientSize : WindowSize;
        Assert.Equal(expectedSize, new Size(result.Width, result.Height));
    }

    [Fact]
    public void PreviewRecognizesSparsePixelsBetweenTheOldProbePoints()
    {
        var result = AppsWindowPreviewCapture.Capture(nint.Zero, WindowSize, ClientSize,
            _ => true,
            (_, target, _) => PatBlt(target, 2, 2, 8, 6, Whiteness), TestContext.Current.CancellationToken);

        Assert.True(result.Succeeded);
        using var image = new MemoryStream(Assert.IsType<byte[]>(result.Content));
        using var bitmap = new Bitmap(image);
        Assert.True(bitmap.GetPixel(5, 4).R > 230);
    }

    [Fact]
    public void UnresponsiveWindowIsSkippedBeforePrinting()
    {
        var result = AppsWindowPreviewCapture.Capture(nint.Zero, WindowSize, ClientSize,
            _ => false,
            (_, _, _) => throw new InvalidOperationException("Print must not run."), TestContext.Current.CancellationToken);

        Assert.False(result.Succeeded);
        Assert.Null(result.Content);
    }

    [Fact]
    public void CancellationDuringPrintSkipsFallbackAndReleasesCaptureResources()
    {
        using var cancellation = new CancellationTokenSource();
        var flags = new List<uint>();
        Assert.ThrowsAny<OperationCanceledException>(() => AppsWindowPreviewCapture.Capture(
            nint.Zero, WindowSize, ClientSize, _ => true,
            (_, _, flag) =>
            {
                flags.Add(flag);
                cancellation.Cancel();
                return false;
            }, cancellation.Token));

        Assert.Equal([3u], flags);
        Assert.True(AppsWindowPreviewCapture.Capture(nint.Zero, WindowSize, ClientSize,
            _ => true,
            (_, target, _) => PatBlt(target, 0, 0, WindowSize.Width / 2, WindowSize.Height, Whiteness), TestContext.Current.CancellationToken).Succeeded);
    }

    [LibraryImport("gdi32.dll")]
    [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static partial bool PatBlt(nint target, int x, int y, int width, int height, uint rasterOperation);
}
