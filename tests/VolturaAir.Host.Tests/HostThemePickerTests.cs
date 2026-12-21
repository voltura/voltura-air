using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using VolturaAir.Host.Features.Preferences;

namespace VolturaAir.Host.Tests;

public sealed partial class HostUiLayoutTests
{
    [Fact]
    public void AppearanceChangesPaletteAndSwatchesWithoutCollapsingPreferences()
    {
        if (ShouldSkipNativeUiLayoutTests()) return;
        RunOnStaThread(() =>
        {
            using var appScope = new WpfApplicationScope();
            using var store = new TempPairingStore();
            using var injector = new SendInputInjector();
            AppThemeSettings.SetMode(AppThemeMode.Dark);
            var manager = new PairingManager(store.Store);
            var webHost = new WebHostService(manager, new InputDispatcher(injector), isolatedTestMode: true);
            var window = new MainWindow(manager, webHost, clientUrl: null) { Width = 920, Height = 620 };
            try
            {
                window.ShowPreferencesSectionForScreenshot("Appearance");
                window.UpdateLayout();
                ComboBox Picker() => FindWpfDescendants<ComboBox>(window).Single(item =>
                    AutomationProperties.GetName(item) == "Theme");
                var original = Picker();
                Assert.Equal(11, original.Items.Count);
                Assert.Equal("air", Assert.IsType<ThemeOption>(original.SelectedItem).Theme.Id);
                var forest = UiTokens.Themes.Single(theme => theme.Id == "forest");
                original.SelectedValue = forest;
                WaitForWpf(() => !ReferenceEquals(Picker(), original), "refresh after choosing Forest");
                window.UpdateLayout();
                var updated = Picker();
                Assert.True(updated.IsVisible);
                Assert.Equal(AppThemeMode.Dark, AppThemeSettings.GetMode());
                Assert.Same(forest, updated.SelectedValue);
                var choice = Assert.IsType<ThemeOption>(updated.SelectedItem);
                Assert.Equal(WpfTheme.ToMediaColor(forest.Dark.Accent), choice.Swatch.GradientStops[0].Color);
                Assert.Contains(FindVisualDescendants<TextBlock>(updated), label => label.Text == forest.Name);
                CaptureTheme(window);
                AppThemeSettings.SetMode(AppThemeMode.Light);
                WaitForWpf(() => !ReferenceEquals(Picker(), updated), "refresh after choosing Light");
                var lightChoice = Assert.IsType<ThemeOption>(Picker().SelectedItem);
                Assert.Same(forest, lightChoice.Theme);
                Assert.Equal(WpfTheme.ToMediaColor(forest.Light.Accent), lightChoice.Swatch.GradientStops[0].Color);
                WpfTheme.Apply(window, highContrast: true);
                Assert.Same(SystemColors.HighlightBrush, window.Resources["AccentBrush"]);
                Assert.Same(SystemColors.ControlBrush, window.Resources["SidebarBrush"]);
            }
            finally
            {
                window.AllowClose();
                window.Close();
                DisposeWebHost(webHost);
                manager.DisposeHostIdentity();
            }
        });
    }

    private static void CaptureTheme(MainWindow window)
    {
        var path = Environment.GetEnvironmentVariable("VOLTURA_AIR_THEME_CAPTURE");
        if (string.IsNullOrEmpty(path)) return;
        var root = FindWpfDescendants<ScrollViewer>(window).Single(view => view.Name == "WindowScrollViewer");
        var capture = WpfPngRenderer.SaveAsync(root, window.Background, path, new Size(window.Width, window.Height));
        // The PNG renderer awaits ContextIdle, below the normal layout pump priority.
        WaitForWpf(() =>
        {
            window.Dispatcher.Invoke(static () => { }, System.Windows.Threading.DispatcherPriority.SystemIdle);
            return capture.IsCompleted;
        }, "theme preview");
        capture.GetAwaiter().GetResult();
    }
}
