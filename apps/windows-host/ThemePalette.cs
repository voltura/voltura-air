using Microsoft.Win32;
using System.Drawing;

namespace VolturaAir.Host;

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
    Color QrBackground);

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

        return isDark ? UiTokens.DarkPalette : UiTokens.LightPalette;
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
