using Microsoft.Win32;

namespace VolturaAir.Host;

public enum AppThemeMode
{
    System,
    Light,
    Dark
}

public static class AppThemeSettings
{
    private static string SettingsKeyPath => HostSettingsRegistry.SettingsKeyPath;
    private const string ThemeValueName = "ThemeMode";
    private const string SkinValueName = "Theme";

    public static event EventHandler? Changed;

    internal static AppTheme GetTheme()
    {
        using var key = Registry.CurrentUser.OpenSubKey(SettingsKeyPath, writable: false);
        var id = key?.GetValue(SkinValueName) as string;
        return UiTokens.Themes.FirstOrDefault(theme => theme.Id == id) ?? UiTokens.Themes[0];
    }

    internal static void SetTheme(AppTheme theme)
    {
        if (!UiTokens.Themes.Contains(theme))
        {
            throw new ArgumentException("Unknown theme.", nameof(theme));
        }

        using var key = Registry.CurrentUser.CreateSubKey(SettingsKeyPath, writable: true);
        key.SetValue(SkinValueName, theme.Id, RegistryValueKind.String);
        Changed?.Invoke(null, EventArgs.Empty);
    }

    public static AppThemeMode GetMode()
    {
        using var key = Registry.CurrentUser.OpenSubKey(SettingsKeyPath, writable: false);
        return Parse(key?.GetValue(ThemeValueName) as string);
    }

    public static void SetMode(AppThemeMode mode)
    {
        using var key = Registry.CurrentUser.OpenSubKey(SettingsKeyPath, writable: true) ?? Registry.CurrentUser.CreateSubKey(SettingsKeyPath, writable: true);
        key.SetValue(ThemeValueName, mode.ToString(), RegistryValueKind.String);
        Changed?.Invoke(null, EventArgs.Empty);
    }

    private static AppThemeMode Parse(string? value)
    {
        return Enum.TryParse<AppThemeMode>(value, ignoreCase: true, out var mode) && Enum.IsDefined(mode)
            ? mode
            : AppThemeMode.System;
    }
}
