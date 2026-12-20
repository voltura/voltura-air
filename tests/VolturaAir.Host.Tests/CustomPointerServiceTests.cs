using System.Drawing;
using System.IO.Compression;
using VolturaAir.Host;

namespace VolturaAir.Host.Tests;

[Collection(AppPermissionSettingsCollection.Name)]
public sealed class CustomPointerServiceTests : IsolatedHostSettingsTest
{
    [Fact]
    public void TemporaryLaserColorOverridePreservesGlobalSizeAndSettings()
    {
        var global = new PresentationLaserPointerSettings(
            9,
            PresentationLaserColor.Green);

        Assert.Equal(
            global,
            CursorOverrideCoordinator.ResolvePresentationLaserSettings(
                global,
                colorOverride: null));
        Assert.Equal(
            new PresentationLaserPointerSettings(9, PresentationLaserColor.Blue),
            CursorOverrideCoordinator.ResolvePresentationLaserSettings(
                global,
                PresentationLaserColor.Blue));
        Assert.Equal(PresentationLaserColor.Green, global.Color);
    }

    [Theory]
    [InlineData(1, 32)]
    [InlineData(6, 112)]
    [InlineData(15, 256)]
    [InlineData(-3, 32)]
    [InlineData(99, 256)]
    public void MapsPointerSizeToWindowsCursorCanvas(int size, int expectedCanvasSize)
    {
        Assert.Equal(expectedCanvasSize, CustomPointerService.GetCanvasSize(size));
    }

    [Fact]
    public void PreservesAlphaAndBlackOutlineWhenRecoloring()
    {
        using var bitmap = new Bitmap(3, 1);
        bitmap.SetPixel(0, 0, Color.FromArgb(0, 255, 0, 191));
        bitmap.SetPixel(1, 0, Color.FromArgb(255, 12, 12, 12));
        bitmap.SetPixel(2, 0, Color.FromArgb(128, 255, 0, 191));

        CustomPointerService.Recolor(bitmap, 0x12A894);

        Assert.Equal(0, bitmap.GetPixel(0, 0).A);
        Assert.Equal(Color.FromArgb(255, 12, 12, 12), bitmap.GetPixel(1, 0));
        Assert.Equal(Color.FromArgb(128, 0x12, 0xA8, 0x94), bitmap.GetPixel(2, 0));
    }

    [Fact]
    public void ScalesTemplateHotspotWithCursorFrame()
    {
        Assert.Equal((16u, 32u), CustomPointerService.ScaleHotspot(32, 64, 256, 128));
        Assert.Equal((31u, 31u), CustomPointerService.ScaleHotspot(255, 255, 256, 32));
    }

    [Fact]
    public void AppliesAndRestoresTheNativeCursorScheme()
    {
        using var service = new CustomPointerService();

        service.Apply(new CustomPointerSettings(true, 6, AppPointerSettings.DefaultCustomPointerColor));
        service.Restore();
    }

    [Fact]
    public void ForceRevocationRestoresTheNativeCursorScheme()
    {
        using var service = new CustomPointerService();
        service.Apply(new CustomPointerSettings(true, 6, AppPointerSettings.DefaultCustomPointerColor));

        Assert.True(service.RevokeOverrides());
    }

    [Fact]
    public void PublishedPointerArchiveContainsOnlyTheCursorTemplates()
    {
        using var templates = CursorTemplateBitmap.OpenTemplates();
        Assert.Equal(17, templates.Entries.Count);
        Assert.All(templates.Entries, entry =>
        {
            Assert.Equal(entry.Name, entry.FullName);
            Assert.EndsWith(".cur", entry.Name, StringComparison.Ordinal);
        });
    }

    [Fact]
    public void CursorTemplateKeepsItsTransparentBackground()
    {
        using var templates = CursorTemplateBitmap.OpenTemplates();
        using var template = CursorTemplateBitmap.Load(templates, "Arrow", out var hotspot);

        Assert.Equal(0, template.GetPixel(template.Width - 1, template.Height - 1).A);
        Assert.InRange(hotspot.X, 0u, (uint)template.Width - 1);
        Assert.InRange(hotspot.Y, 0u, (uint)template.Height - 1);
    }

    [Theory]
    [InlineData(4, 0)]
    [InlineData(10, 256)]
    [InlineData(14, 40)]
    [InlineData(18, int.MaxValue)]
    [InlineData(30, int.MinValue)]
    public void MalformedCursorTemplateIsRejectedBeforeReadingPixels(int offset, int value)
    {
        using var templates = CursorTemplateBitmap.OpenTemplates();
        var entry = templates.GetEntry("Arrow.cur")!;
        using var stream = entry.Open();
        var corrupted = new byte[entry.Length];
        stream.ReadExactly(corrupted);
        BitConverter.GetBytes(value).CopyTo(corrupted, offset);
        AssertInvalidTemplate(corrupted);
    }

    [Fact]
    public void OversizedCursorTemplateIsRejected() => AssertInvalidTemplate(new byte[1_048_577]);

    [Fact]
    public void TruncatedCursorCannotUsePixelsLeftInThePooledArray()
    {
        using var templates = CursorTemplateBitmap.OpenTemplates();
        var entry = templates.GetEntry("Arrow.cur")!;
        using var stream = entry.Open();
        byte[] truncated = new byte[entry.Length - 1];
        stream.ReadExactly(truncated);
        AssertInvalidTemplate(truncated);
        Assert.Throws<InvalidOperationException>(() => CursorTemplateBitmap.Load(templates, "Missing", out _));
    }

    private static void AssertInvalidTemplate(byte[] bytes)
    {
        using var buffer = new MemoryStream();
        using (var archive = new ZipArchive(buffer, ZipArchiveMode.Create, leaveOpen: true))
        using (var output = archive.CreateEntry("Malformed.cur").Open()) output.Write(bytes);
        buffer.Position = 0;
        using var templates = new ZipArchive(buffer, ZipArchiveMode.Read);
        Assert.Throws<InvalidOperationException>(() => CursorTemplateBitmap.Load(templates, "Malformed", out _));
    }

    [Fact]
    public void LaserPointerHasTransparentCornersGlowRingAndDarkCenter()
    {
        using var laser = CustomPointerService.CreateLaserPointerBitmap();

        Assert.Equal(0, laser.GetPixel(0, 0).A);
        Assert.InRange(laser.GetPixel(20, laser.Height / 2).A, 1, 254);
        Assert.Equal(Color.FromArgb(255, 255, 18, 28), laser.GetPixel(43, laser.Height / 2));
        Assert.Equal(Color.FromArgb(255, 168, 0, 8), laser.GetPixel(laser.Width / 2, laser.Height / 2));
    }

    [Theory]
    [InlineData(1, 32)]
    [InlineData(6, 112)]
    [InlineData(15, 256)]
    public void LaserPointerUsesTheSharedPointerSizeScale(int size, int expectedPixels)
    {
        using var laser = CustomPointerService.CreateLaserPointerBitmap(
            new PresentationLaserPointerSettings(size, PresentationLaserColor.Red));

        Assert.Equal(expectedPixels, laser.Width);
        Assert.Equal(expectedPixels, laser.Height);
        Assert.Equal(0, laser.GetPixel(0, 0).A);
    }

    [Theory]
    [InlineData(PresentationLaserColor.Red, 168, 0, 8)]
    [InlineData(PresentationLaserColor.Green, 8, 158, 82)]
    [InlineData(PresentationLaserColor.Blue, 8, 118, 220)]
    public void LaserPointerAppliesTheSelectedSemanticColor(
        PresentationLaserColor color,
        int expectedRed,
        int expectedGreen,
        int expectedBlue)
    {
        using var laser = CustomPointerService.CreateLaserPointerBitmap(
            new PresentationLaserPointerSettings(6, color));

        Assert.Equal(
            Color.FromArgb(255, expectedRed, expectedGreen, expectedBlue),
            laser.GetPixel(laser.Width / 2, laser.Height / 2));
    }
}
