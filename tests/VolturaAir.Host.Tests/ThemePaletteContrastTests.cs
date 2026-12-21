using System.Drawing;
using VolturaAir.Host;

namespace VolturaAir.Host.Tests;

public sealed class ThemePaletteContrastTests
{
    [Theory]
    [MemberData(nameof(Palettes))]
    public void FilledSemanticColorsKeepReadableText(ThemePalette palette)
    {
        Assert.True(ContrastRatio(palette.AccentStrong, palette.AccentText) >= 4.5);
        Assert.True(ContrastRatio(palette.SuccessStrong, palette.SemanticText) >= 4.5);
        Assert.True(ContrastRatio(palette.DangerStrong, palette.SemanticText) >= 4.5);
    }

    [Theory]
    [MemberData(nameof(Palettes))]
    public void TextRemainsReadableAcrossSurfaces(ThemePalette palette)
    {
        foreach (var surface in new[] { palette.Window, palette.Surface, palette.SurfaceRaised, palette.SurfaceTop, palette.SurfaceBottom })
        {
            Assert.True(ContrastRatio(palette.Text, surface) >= 4.5);
            Assert.True(ContrastRatio(palette.MutedText, surface) >= 4.5);
            if (palette.SkinId != "air")
            {
                Assert.True(ContrastRatio(palette.Accent, surface) >= 4.5);
                Assert.True(ContrastRatio(palette.Accent, palette.AccentText) >= 4.5);
            }
        }
    }

    public static TheoryData<ThemePalette> Palettes =>
        new(UiTokens.Themes.SelectMany(theme => new[] { theme.Light, theme.Dark }));

    private static double ContrastRatio(Color first, Color second)
    {
        var firstLuminance = RelativeLuminance(first);
        var secondLuminance = RelativeLuminance(second);
        return (Math.Max(firstLuminance, secondLuminance) + 0.05) /
            (Math.Min(firstLuminance, secondLuminance) + 0.05);
    }

    private static double RelativeLuminance(Color color)
    {
        return 0.2126 * Linearize(color.R) +
            0.7152 * Linearize(color.G) +
            0.0722 * Linearize(color.B);
    }

    private static double Linearize(byte channel)
    {
        var value = channel / 255d;
        return value <= 0.04045
            ? value / 12.92
            : Math.Pow((value + 0.055) / 1.055, 2.4);
    }
}
