using Microsoft.Win32;
using System.Drawing;

namespace VolturaAir.Host;

internal sealed record AppTheme(string Id, string Name, ThemePalette Light, ThemePalette Dark);

public sealed record ThemePalette(
    bool IsDark,
    Color Window,
    Color Surface,
    Color SurfaceRaised,
    Color Text,
    Color MutedText,
    Color Border,
    Color Accent,
    Color AccentStrong,
    Color AccentText,
    Color Focus,
    Color SuccessStrong,
    Color Danger,
    Color DangerStrong,
    Color PresentationSegment,
    Color PresentationBreak,
    Color ControlHighlight,
    Color ControlShadow,
    Color QrBackground)
{
    internal string SkinId { get; init; } = "air";
    internal Color SurfaceTop { get; init; } = Surface;
    internal Color SurfaceBottom { get; init; } = Surface;
    // Success and danger fills keep the base palette's foreground when skins change accent text.
    internal Color SemanticText { get; } = AccentText;
}

public static class WindowsTheme
{
    public static ThemePalette Current()
    {
        var isDark = AppThemeSettings.GetMode() switch
        {
            AppThemeMode.Dark => true,
            AppThemeMode.Light => false,
            _ => IsDarkAppTheme()
        };

        var theme = AppThemeSettings.GetTheme();
        return isDark ? theme.Dark : theme.Light;
    }

    private static bool IsDarkAppTheme()
    {
        var registryValue = Registry.GetValue(
            @"HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize",
            "AppsUseLightTheme",
            1);
        return registryValue is int lightTheme && lightTheme == 0;
    }
}
