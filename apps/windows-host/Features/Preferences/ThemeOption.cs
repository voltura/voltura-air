using System.Windows.Media;

namespace VolturaAir.Host.Features.Preferences;

internal sealed class ThemeOption(AppTheme theme, bool dark)
{
    public AppTheme Theme { get; } = theme;
    public LinearGradientBrush Swatch { get; } = CreateSwatch(dark ? theme.Dark : theme.Light);

    public override string ToString() => Theme.Name;

    private static LinearGradientBrush CreateSwatch(ThemePalette palette)
    {
        var accent = WpfTheme.ToMediaColor(palette.Accent);
        var raised = WpfTheme.ToMediaColor(palette.SurfaceRaised);
        var background = WpfTheme.ToMediaColor(palette.Window);
        var brush = new LinearGradientBrush(
        [
            new GradientStop(accent, 0),
            new GradientStop(accent, 0.42),
            new GradientStop(raised, 0.42),
            new GradientStop(raised, 0.72),
            new GradientStop(background, 0.72),
            new GradientStop(background, 1)
        ], 0);
        brush.Freeze();
        return brush;
    }
}
