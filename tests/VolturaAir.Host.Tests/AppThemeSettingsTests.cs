using Microsoft.Win32;

namespace VolturaAir.Host.Tests;

[Collection(AppPermissionSettingsCollection.Name)]
public sealed class AppThemeSettingsTests : IsolatedHostSettingsTest
{
    [Fact]
    public void MissingAndUnknownThemesKeepTheExistingModeAndUseAir()
    {
        AppThemeSettings.SetMode(AppThemeMode.Dark);
        Assert.Same(UiTokens.DarkPalette, WindowsTheme.Current());
        using var key = Registry.CurrentUser.CreateSubKey(HostSettingsRegistry.SettingsKeyPath);
        key.SetValue("Theme", "unknown");
        Assert.Same(UiTokens.DarkPalette, WindowsTheme.Current());
        key.SetValue("Theme", 42);
        Assert.Same(UiTokens.DarkPalette, WindowsTheme.Current());
        Assert.Throws<ArgumentException>(() => AppThemeSettings.SetTheme(UiTokens.Themes[0] with { Id = "unknown" }));
        Assert.Equal(AppThemeMode.Dark, AppThemeSettings.GetMode());
    }

    [Fact]
    public void EveryThemePersistsIndependentlyAndNotifiesAfterSaving()
    {
        Assert.Equal(11, UiTokens.Themes.Select(theme => theme.Id).Distinct().Count());
        AppTheme? notified = null;
        void Changed(object? sender, EventArgs args) => notified = AppThemeSettings.GetTheme();
        AppThemeSettings.Changed += Changed;
        try
        {
            foreach (var theme in UiTokens.Themes)
            {
                AppThemeSettings.SetMode(AppThemeMode.Light);
                notified = null;
                AppThemeSettings.SetTheme(theme);
                Assert.Same(theme, notified);
                Assert.Same(theme.Light, WindowsTheme.Current());
                AppThemeSettings.SetMode(AppThemeMode.Dark);
                Assert.Same(theme.Dark, WindowsTheme.Current());
                AppThemeSettings.SetMode(AppThemeMode.System);
                Assert.Same(theme, AppThemeSettings.GetTheme());
            }
        }
        finally
        {
            AppThemeSettings.Changed -= Changed;
        }
    }
}
