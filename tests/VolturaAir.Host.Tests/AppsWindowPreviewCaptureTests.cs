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
    public void PreviewPreservesRgbPixelsWrittenByGdi()
    {
        var result = AppsWindowPreviewCapture.Capture(nint.Zero, WindowSize, ClientSize,
            TestContext.Current.CancellationToken,
            (_, target, _) => PatBlt(target, 0, 0, WindowSize.Width / 2, WindowSize.Height, Whiteness));

        Assert.True(result.Succeeded);
        using var image = new MemoryStream(Assert.IsType<byte[]>(result.Content));
        using var bitmap = new Bitmap(image);
        Assert.True(bitmap.GetPixel(20, 60).R > 245);
        Assert.True(bitmap.GetPixel(180, 60).R < 10);
    }

    [Fact]
    public void PreviewAcceptsAUniformWindowWhenItDiffersFromTheClearedCaptureSurface()
    {
        var result = AppsWindowPreviewCapture.Capture(nint.Zero, WindowSize, ClientSize,
            TestContext.Current.CancellationToken,
            (_, target, _) => PatBlt(target, 0, 0, WindowSize.Width, WindowSize.Height, Whiteness));

        Assert.True(result.Succeeded);
    }

    [Fact]
    public void UnsupportedWindowSizeCanStillUseABoundedClientArea()
    {
        var flags = new List<uint>();
        var result = AppsWindowPreviewCapture.Capture(nint.Zero, new Size(8192, 8192), ClientSize,
            TestContext.Current.CancellationToken,
            (_, target, flag) =>
            {
                flags.Add(flag);
                return PatBlt(target, 0, 0, ClientSize.Width, ClientSize.Height, Whiteness);
            });

        Assert.True(result.Succeeded);
        Assert.Equal([3u], flags);
    }

    [Fact]
    public void PreviewUsesClientAreaWhenBothWholeWindowAttemptsAreBlank()
    {
        var flags = new List<uint>();
        var result = AppsWindowPreviewCapture.Capture(nint.Zero, WindowSize, ClientSize,
            TestContext.Current.CancellationToken,
            (_, target, flag) =>
            {
                flags.Add(flag);
                return flag == 3
                    ? PatBlt(target, 0, 0, ClientSize.Width / 2, ClientSize.Height, Whiteness)
                    : PatBlt(target, 0, 0, WindowSize.Width / 2, WindowSize.Height, Blackness);
            });

        Assert.True(result.Succeeded);
        Assert.Equal(ClientSize.Width, result.Width);
        Assert.Equal(ClientSize.Height, result.Height);
        Assert.Equal([2u, 0u, 3u], flags);
    }

    [Fact]
    public void PreviewRejectsBlankClientAreaAfterFailedWholeWindowAttempts()
    {
        var flags = new List<uint>();
        var result = AppsWindowPreviewCapture.Capture(nint.Zero, WindowSize, ClientSize,
            TestContext.Current.CancellationToken,
            (_, _, flag) =>
            {
                flags.Add(flag);
                return flag == 3;
            });

        Assert.False(result.Succeeded);
        Assert.Null(result.Content);
        Assert.Equal([2u, 0u, 3u], flags);
    }

    [Fact]
    public void CancellationDuringPrintSkipsFallbackAndReleasesCaptureResources()
    {
        using var cancellation = new CancellationTokenSource();
        var flags = new List<uint>();
        Assert.ThrowsAny<OperationCanceledException>(() => AppsWindowPreviewCapture.Capture(
            nint.Zero, WindowSize, ClientSize, cancellation.Token,
            (_, _, flag) =>
            {
                flags.Add(flag);
                cancellation.Cancel();
                return false;
            }));

        Assert.Equal([2u], flags);
        Assert.True(AppsWindowPreviewCapture.Capture(nint.Zero, WindowSize, ClientSize,
            TestContext.Current.CancellationToken,
            (_, target, _) => PatBlt(target, 0, 0, WindowSize.Width / 2, WindowSize.Height, Whiteness)).Succeeded);
    }

    [LibraryImport("gdi32.dll")]
    [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static partial bool PatBlt(nint target, int x, int y, int width, int height, uint rasterOperation);
}
