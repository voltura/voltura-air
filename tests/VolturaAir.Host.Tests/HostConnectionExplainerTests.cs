using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Media.Animation;
using System.Windows.Media.Imaging;
using System.Windows.Shapes;
using VolturaAir.Host.Features.Connection;

namespace VolturaAir.Host.Tests;

public sealed partial class HostUiLayoutTests
{
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void PendingCloudMediaGuideRespectsTheOfficialEndpointAndForceTurn(bool forceTurn)
    {
        RunOnStaThread(() =>
        {
            var page = new ConnectionPageView(
                static () => { }, static () => { }, static () => { }, static () => { },
                static _ => { }, static _ => { }, static _ => { }, static _ => { },
                static _ => { }, static () => { }, static () => { }, forceTurnRelayForMedia: forceTurn)
            {
                TransportMode = ConnectionTransportMode.Relay
            };
            var description = Assert.IsType<TextBlock>(page.FindName("RelayDescriptionText"));
            var expected = forceTurn ? RelayGuideRoute.TurnOnly : RelayGuideRoute.Automatic;
            Assert.Equal(expected, page.CurrentRelayRoute);
            Assert.Contains(forceTurn ? "require TURN" : "automatically try", description.Text, StringComparison.Ordinal);
            Assert.Equal(!forceTurn, description.Text.Contains("network addresses", StringComparison.Ordinal));
            Assert.Contains("Encrypted commands", description.Text, StringComparison.Ordinal);
            page.CustomRelayEndpoint = "https://relay.example";
            Assert.Equal(RelayGuideRoute.Custom, page.CurrentRelayRoute);
            Assert.Contains("your custom service", description.Text, StringComparison.Ordinal);
            Assert.DoesNotContain("require TURN", description.Text, StringComparison.Ordinal);
            page.CustomRelayEndpoint = string.Empty;
            Assert.Equal(expected, page.CurrentRelayRoute);
            Assert.Equal(ConnectionTransportMode.Relay, page.CurrentTransportMode);
            Assert.False(AppDeveloperSettings.ForceTurnRelayForMedia());
        });
    }

    [Theory]
    [InlineData(AppThemeMode.Light, false)]
    [InlineData(AppThemeMode.Dark, false)]
    [InlineData(AppThemeMode.Dark, true)]
    public void CloudMediaGuideRendersOffscreenAndKeepsControlOnRelay(AppThemeMode theme, bool highContrast)
    {
        RunOnStaThread(() =>
        {
            AppThemeSettings.SetMode(theme);
            var palette = new Window();
            palette.Resources.MergedDictionaries.Add(new ResourceDictionary
            {
                Source = new Uri("/VolturaAir.Host;component/MainWindow.Styles.xaml", UriKind.Relative)
            });
            WpfTheme.Apply(palette, highContrast);
            var diagram = new ConnectionRouteDiagram { Width = 632 };
            diagram.Resources.MergedDictionaries.Add(palette.Resources);
            var play = Assert.IsType<ConnectionPlayFlowButton>(diagram.FindName("PlayFlowAction"));
            Assert.Equal(!SystemParameters.HighContrast, play.AllowsAutomaticMotion());
            diagram.SetAutomaticMotionPreference(() => !highContrast);
            // A message-only child lets WPF raise Loaded without a visible or focusable window.
            using var source = new HwndSource(new HwndSourceParameters("Connection guide")
            {
                ParentWindow = new IntPtr(-3),
                WindowStyle = 0x40000000
            });
            try
            {
                source.SizeToContent = SizeToContent.WidthAndHeight;
                source.RootVisual = diagram;
                WaitForWpf(() => diagram.IsLoaded);
                var media = Assert.IsType<Canvas>(diagram.FindName("DirectMediaPanel"));
                var turn = Assert.IsType<Canvas>(diagram.FindName("TurnRoutePanel"));
                var subtitle = Assert.IsType<TextBlock>(diagram.FindName("RelayGuideSubtitle"));
                foreach (var route in new[] { RelayGuideRoute.Automatic, RelayGuideRoute.TurnOnly, RelayGuideRoute.Custom })
                {
                    var direct = route == RelayGuideRoute.Automatic;
                    var custom = route == RelayGuideRoute.Custom;
                    diagram.ShowRoute(ConnectionTransportMode.Relay, true, animate: true, route);
                    diagram.UpdateLayout();
                    Assert.Equal(!highContrast, diagram.AnimationsRunning);
                    diagram.StopAnimations();
                    Assert.Equal(!highContrast, diagram.PlayButtonGlowRunning);
                    Assert.False(diagram.ShowsInitialLoadStage);
                    Assert.Equal(direct ? Visibility.Visible : Visibility.Collapsed, media.Visibility);
                    Assert.Equal(custom ? Visibility.Collapsed : Visibility.Visible, turn.Visibility);
                    Assert.Contains(custom ? "configured relay" : "Voltura Cloud Relay", subtitle.Text, StringComparison.Ordinal);
                    string accessible = AutomationProperties.GetName(diagram);
                    Assert.Contains("encrypted commands", accessible, StringComparison.OrdinalIgnoreCase);
                    if (!custom)
                    {
                        var title = Assert.IsType<TextBlock>(diagram.FindName("TurnRouteTitle"));
                        Assert.Equal(direct ? "TURN fallback" : "TURN only", title.Text);
                        Assert.Contains(direct ? "in parallel" : "require TURN", accessible, StringComparison.Ordinal);
                    }
                    Assert.Equal(direct, accessible.Contains("network addresses", StringComparison.Ordinal));
                    Assert.InRange(diagram.ActualHeight, 100, 400);
                    Assert.Equal(632, diagram.ActualWidth, precision: 1);
                    var explanation = Assert.IsType<TextBlock>(diagram.FindName("RouteExplanationText"));
                    double bottom = explanation.TranslatePoint(new System.Windows.Point(0, explanation.ActualHeight), diagram).Y;
                    Assert.InRange(bottom, 100, diagram.ActualHeight);
                    var image = new RenderTargetBitmap(948, (int)Math.Ceiling(diagram.ActualHeight * 1.5), 144, 144, PixelFormats.Pbgra32);
                    image.Render(diagram);
                    var pixel = new byte[4];
                    image.CopyPixels(new Int32Rect(image.PixelWidth - 24, image.PixelHeight - 24, 1, 1), pixel, 4, 0);
                    Assert.Equal(255, pixel[3]);
                    var storyboard = Assert.IsType<Storyboard>(diagram.StartAnimations(explicitPlayback: true));
                    Assert.True(diagram.AnimationsRunning);
                    Assert.Equal(2, diagram.ActiveMainRoutePassCount);
                    Assert.Equal(direct ? 1 : 0, diagram.ActiveDirectMediaPassCount);
                    Assert.Equal(custom ? 0 : direct ? 1 : 2, diagram.ActiveTurnPassCount);
                    // Seek both examples. A scheduled animation alone does not prove that the visible packet moves.
                    AssertRelayGuidePass(diagram, storyboard, 450, showDirect: direct, showTurn: !custom && !direct);
                    AssertRelayGuidePass(diagram, storyboard, 2850, showDirect: false, showTurn: !custom);
                    diagram.StopAnimations();
                    Assert.Equal(0, Assert.IsType<Ellipse>(diagram.FindName("TurnRoutePacket")).Opacity);
                    Assert.Equal(0, Assert.IsType<Ellipse>(diagram.FindName("DirectMediaPacket")).Opacity);
                    Assert.Equal(0, diagram.ActiveDirectMediaPassCount);
                    Assert.Equal(0, diagram.ActiveTurnPassCount);
                }
                diagram.ShowRoute(ConnectionTransportMode.DirectLan, true, animate: false);
                Assert.True(diagram.ShowsInitialLoadStage);
                Assert.Equal(Visibility.Collapsed, media.Visibility);
                Assert.Equal(Visibility.Collapsed, turn.Visibility);
                diagram.ShowRoute(ConnectionTransportMode.DirectLan, false, animate: false);
                Assert.False(diagram.ShowsInitialLoadStage);
                Assert.False(diagram.ShowsMainStageLabel);
            }
            finally
            {
                diagram.StopAllAnimations();
                source.RootVisual = null;
                palette.Close();
            }
        });
    }

    private static void AssertRelayGuidePass(
        ConnectionRouteDiagram diagram,
        Storyboard storyboard,
        int elapsedMilliseconds,
        bool showDirect,
        bool showTurn)
    {
        storyboard.SeekAlignedToLastTick(diagram, TimeSpan.FromMilliseconds(elapsedMilliseconds), TimeSeekOrigin.BeginTime);
        diagram.UpdateLayout();
        var commands = Assert.IsType<Grid>(diagram.FindName("MainRoutePacket"));
        var direct = Assert.IsType<Ellipse>(diagram.FindName("DirectMediaPacket"));
        var turn = Assert.IsType<Ellipse>(diagram.FindName("TurnRoutePacket"));
        Assert.Equal(1, commands.Opacity);
        Assert.InRange(commands.RenderTransform.Value.OffsetX, 120, 240);
        Assert.Equal(showDirect ? 1 : 0, direct.Opacity);
        Assert.Equal(showTurn ? 1 : 0, turn.Opacity);
        if (showDirect) Assert.InRange(direct.RenderTransform.Value.OffsetX, 58, 542);
        if (showTurn) Assert.InRange(turn.RenderTransform.Value.OffsetX, 100, 211);
    }

    [Fact]
    public void ConnectionExplainerStartsFromPendingMethodAndSwitchesReadOnly()
    {
        if (ShouldSkipNativeUiLayoutTests())
        {
            return;
        }

        RunOnStaThread(() =>
        {
            using var appScope = new WpfApplicationScope();
            var page = new ConnectionPageView(
                static () => { }, static () => { }, static () => { }, static () => { },
                static _ => { }, static _ => { }, static _ => { }, static _ => { },
                static _ => { }, static () => { }, static () => { })
            {
                TransportMode = ConnectionTransportMode.Relay,
                EnhancedCapabilitiesEnabled = true
            };
            var owner = new Window { Width = 920, Height = 620 };
            WpfTheme.Apply(owner);
            owner.Show();
            var allowsAutomaticMotion = true;
            var dialog = ConnectionExplainerDialog.CreateForTest(
                owner,
                page.CurrentTransportMode,
                page.CurrentEnhancedCapabilitiesEnabled,
                allowsAutomaticMotion: () => allowsAutomaticMotion);
            try
            {
                dialog.Show();
                dialog.UpdateLayout();
                Assert.Equal(ConnectionTransportMode.Relay, dialog.SelectedMethod);
                Assert.Equal(ConnectionTransportMode.Relay, page.CurrentTransportMode);
                WaitForWpf(() => dialog.AnimationsRunning, "automatic connection-route playback");
                allowsAutomaticMotion = false;
                dialog.Diagram.RefreshAutomaticMotionPreference();
                Assert.False(dialog.AnimationsRunning);
                Assert.False(dialog.Diagram.PlayButtonGlowRunning);
                allowsAutomaticMotion = true;
                dialog.Diagram.RefreshAutomaticMotionPreference();
                Assert.True(dialog.Diagram.PlayButtonGlowRunning);
                Assert.False(dialog.AnimationsRunning);
                Assert.InRange(dialog.ActualHeight, 1, 620);

                var directButton = FindWpfDescendants<System.Windows.Controls.Primitives.ToggleButton>(dialog)
                    .Single(button => button.Name == "DirectMethodButton");
                var enhancedRegion = FindWpfDescendants<StackPanel>(dialog)
                    .Single(panel => panel.Name == "EnhancedRouteTogglePanel");
                var pulse = FindWpfDescendants<Ellipse>(dialog)
                    .Single(ellipse => ellipse.Name == "InitialLoadPacketGlow");
                var enhancedRouteToggle = FindWpfDescendants<CheckBox>(dialog)
                    .Single(checkBox => checkBox.Name == "EnhancedRouteToggle");
                var playFlowButton = FindWpfDescendants<Button>(dialog)
                    .Single(button => button.Name == "PlayFlowButton");
                var closeButton = FindWpfDescendants<Button>(dialog)
                    .Single(button => Equals(button.Content, "Close"));
                var initialTrackGlow = FindWpfDescendants<System.Windows.Shapes.Path>(dialog)
                    .Single(path => path.Name == "InitialLoadTrackGlow");
                Assert.Equal(Visibility.Collapsed, enhancedRegion.Visibility);
                Assert.False(dialog.Diagram.ShowsInitialLoadStage);
                Assert.IsType<RadialGradientBrush>(pulse.Fill);
                Assert.IsType<System.Windows.Media.Effects.BlurEffect>(pulse.Effect);
                directButton.IsChecked = true;

                Assert.Equal(ConnectionTransportMode.DirectLan, dialog.SelectedMethod);
                Assert.Equal(ConnectionTransportMode.Relay, page.CurrentTransportMode);
                Assert.Equal(Visibility.Visible, enhancedRegion.Visibility);
                Assert.True(dialog.Diagram.ShowsInitialLoadStage);
                Assert.Contains("First", AutomationProperties.GetName(dialog.Diagram), StringComparison.Ordinal);
                Assert.Contains(
                    "initial secure web-app load",
                    FindNamedText(dialog, "RouteExplanationText"),
                    StringComparison.Ordinal);
                Assert.True(enhancedRouteToggle.IsChecked);

                enhancedRouteToggle.IsChecked = false;
                Assert.False(dialog.Diagram.ShowsInitialLoadStage);
                Assert.False(dialog.Diagram.ShowsEnhancedRoute);
                Assert.False(dialog.Diagram.ShowsMainStageLabel);
                Assert.Equal(ConnectionTransportMode.Relay, page.CurrentTransportMode);
                Assert.True(page.CurrentEnhancedCapabilitiesEnabled);

                enhancedRouteToggle.IsChecked = true;
                Assert.True(dialog.Diagram.ShowsInitialLoadStage);
                Assert.True(dialog.Diagram.ShowsEnhancedRoute);
                Assert.True(dialog.Diagram.ShowsMainStageLabel);
                Assert.Equal("2  NORMAL USE — LOCAL ROUTE", dialog.Diagram.MainStageLabelText);

                dialog.Diagram.StopAnimations();
                Assert.Equal(0, initialTrackGlow.Opacity);
                var controlMinHeight = Assert.IsType<double>(
                    dialog.FindResource("ControlMinHeight"));
                Assert.Equal(
                    controlMinHeight,
                    playFlowButton.ActualHeight,
                    precision: 3);
                WaitForWpf(
                    () => Math.Abs(dialog.Diagram.PlayButtonGlowAngle) > 1,
                    "Play flow button border glow");
                Assert.True(playFlowButton.Focus());
                Assert.True(playFlowButton.IsKeyboardFocused);
                playFlowButton.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
                Assert.Equal(1, dialog.Diagram.ActiveInitialLoadPassCount);
                Assert.Equal(2, dialog.Diagram.ActiveMainRoutePassCount);
                Assert.True(dialog.AnimationsRunning);
                Assert.False(dialog.Diagram.PlayButtonGlowRunning);
                Assert.False(dialog.Diagram.PlayButtonColorGlowVisible);
                allowsAutomaticMotion = false;
                dialog.Diagram.RefreshAutomaticMotionPreference();
                Assert.True(dialog.AnimationsRunning);
                playFlowButton.ApplyTemplate();
                closeButton.ApplyTemplate();
                var playFlowChrome = Assert.IsType<Border>(
                    playFlowButton.Template.FindName("Chrome", playFlowButton));
                var closeChrome = Assert.IsType<Border>(
                    closeButton.Template.FindName("Chrome", closeButton));
                var closeBorder = Assert.IsType<SolidColorBrush>(closeChrome.BorderBrush);
                var playFlowBorder = Assert.IsType<SolidColorBrush>(playFlowChrome.BorderBrush);
                Assert.Equal(closeBorder.Color, playFlowBorder.Color);
                Assert.False(playFlowButton.IsKeyboardFocused);
                Assert.False(playFlowButton.Focusable);
                WaitForWpf(
                    () => initialTrackGlow.Opacity > 0 &&
                          Math.Abs(dialog.Diagram.InitialGlowOffset - 95) > 2,
                    "moving connection-route glow");
                allowsAutomaticMotion = true;
                dialog.Diagram.StopAnimations();
                Assert.True(dialog.Diagram.PlayButtonGlowRunning);
                Assert.True(dialog.Diagram.PlayButtonColorGlowVisible);
                Assert.True(playFlowButton.Focusable);
                WaitForWpf(
                    () => Math.Abs(dialog.Diagram.PlayButtonGlowAngle) > 1,
                    "restored Play flow button border glow");
                allowsAutomaticMotion = false;
                dialog.Diagram.RefreshAutomaticMotionPreference();
                Assert.False(dialog.Diagram.PlayButtonGlowRunning);
                Assert.False(dialog.Diagram.PlayButtonColorGlowVisible);
                Assert.True(playFlowButton.Focusable);
                var closeBottom = closeButton.TranslatePoint(
                    new System.Windows.Point(0, closeButton.ActualHeight),
                    dialog).Y;
                Assert.InRange(closeBottom, 0, dialog.ActualHeight);
            }
            finally
            {
                dialog.Close();
                Assert.False(dialog.AnimationsRunning);
                Assert.Equal(95, dialog.Diagram.InitialGlowOffset, precision: 3);
                Assert.Equal(95, dialog.Diagram.MainGlowOffset, precision: 3);
                owner.Close();
            }
        });
    }

    [Fact]
    public void ReducedMotionDirectExplainerKeepsExplicitPlayAvailableForTheLocalRoute()
    {
        if (ShouldSkipNativeUiLayoutTests())
        {
            return;
        }

        RunOnStaThread(() =>
        {
            using var appScope = new WpfApplicationScope();
            var owner = new Window { Width = 920, Height = 620 };
            WpfTheme.Apply(owner);
            owner.Show();
            var dialog = ConnectionExplainerDialog.CreateForTest(
                owner,
                ConnectionTransportMode.DirectLan,
                enhancedCapabilitiesEnabled: false,
                allowsAutomaticMotion: static () => false);
            try
            {
                dialog.Show();
                dialog.UpdateLayout();

                Assert.False(dialog.Diagram.ShowsInitialLoadStage);
                Assert.False(dialog.Diagram.ShowsEnhancedRoute);
                Assert.False(dialog.Diagram.ShowsMainStageLabel);
                Assert.DoesNotContain(
                    "Internet",
                    FindNamedText(dialog, "RouteExplanationText"),
                    StringComparison.Ordinal);
                var playFlowButton = FindWpfDescendants<Button>(dialog)
                    .Single(button => button.Name == "PlayFlowButton");
                Assert.False(dialog.AnimationsRunning);
                Assert.False(dialog.Diagram.PlayButtonGlowRunning);
                Assert.False(dialog.Diagram.PlayButtonColorGlowVisible);
                Assert.True(playFlowButton.Focusable);
                playFlowButton.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
                Assert.Equal(0, dialog.Diagram.ActiveInitialLoadPassCount);
                Assert.Equal(2, dialog.Diagram.ActiveMainRoutePassCount);
                Assert.True(dialog.AnimationsRunning);
                dialog.Diagram.StopAnimations();
                Assert.False(dialog.Diagram.PlayButtonGlowRunning);
                Assert.False(dialog.Diagram.PlayButtonColorGlowVisible);
                Assert.True(playFlowButton.Focusable);
            }
            finally
            {
                dialog.Close();
                Assert.False(dialog.AnimationsRunning);
                owner.Close();
            }
        });
    }
}
