using Microsoft.Win32;

namespace VolturaAir.Host;

public static class AppDeveloperSettings
{
    private static string SettingsKeyPath => HostSettingsRegistry.SettingsKeyPath;
    private const string DeveloperModeValueName = "DeveloperMode";
    private const string EnableGestureDebugValueName = "EnableGestureDebug";
    private const string DirectCloudMediaValueName = "DirectCloudMedia";
    private static bool _directCloudMedia;

    static AppDeveloperSettings()
    {
        HostSettingsRegistry.SettingsScopeChanged += RefreshMediaPolicy;
        RefreshMediaPolicy();
    }

    public static event EventHandler? Changed;

    public static bool DirectCloudMedia() => Volatile.Read(ref _directCloudMedia);

    private static void RefreshMediaPolicy()
    {
        try
        {
            using var key = Registry.CurrentUser.OpenSubKey(SettingsKeyPath, writable: false);
            Volatile.Write(ref _directCloudMedia, key?.GetValue(DirectCloudMediaValueName) is 1);
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or System.Security.SecurityException)
        {
            Volatile.Write(ref _directCloudMedia, false);
        }
    }

    public static void SetDirectCloudMedia(bool enabled)
    {
        if (DirectCloudMedia() == enabled) return;
        using var key = Registry.CurrentUser.CreateSubKey(SettingsKeyPath, writable: true);
        key.SetValue(DirectCloudMediaValueName, enabled ? 1 : 0, RegistryValueKind.DWord);
        Volatile.Write(ref _directCloudMedia, enabled);
        Changed?.Invoke(null, EventArgs.Empty);
    }

    public static bool EnableGestureDebug()
    {
        using var key = Registry.CurrentUser.OpenSubKey(SettingsKeyPath, writable: false);
        return key?.GetValue(EnableGestureDebugValueName) is int value && value != 0;
    }

    public static bool DeveloperMode()
    {
        using var key = Registry.CurrentUser.OpenSubKey(SettingsKeyPath, writable: false);
        return key?.GetValue(DeveloperModeValueName) is int value && value != 0;
    }

    public static void SetEnableGestureDebug(bool enabled)
    {
        var current = EnableGestureDebug();
        using var key = Registry.CurrentUser.OpenSubKey(SettingsKeyPath, writable: true) ?? Registry.CurrentUser.CreateSubKey(SettingsKeyPath, writable: true);
        key.SetValue(EnableGestureDebugValueName, enabled ? 1 : 0, RegistryValueKind.DWord);

        if (current != enabled)
        {
            Changed?.Invoke(null, EventArgs.Empty);
        }
    }

    public static void SetDeveloperMode(bool enabled)
    {
        var current = DeveloperMode();
        using var key = Registry.CurrentUser.OpenSubKey(SettingsKeyPath, writable: true) ?? Registry.CurrentUser.CreateSubKey(SettingsKeyPath, writable: true);
        key.SetValue(DeveloperModeValueName, enabled ? 1 : 0, RegistryValueKind.DWord);

        if (current != enabled)
        {
            Changed?.Invoke(null, EventArgs.Empty);
        }
    }

}
