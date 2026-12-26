using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Media.Animation;
using WpfUserControl = System.Windows.Controls.UserControl;

namespace VolturaAir.Host.Features.Connection;

internal enum RelayGuideRoute { Cloud, CloudWithDirectMedia, Custom }

public partial class ConnectionRouteDiagram : WpfUserControl
{
    private static readonly PathGeometry PacketRoute = CreatePacketRoute();

    private Storyboard? _activeStoryboard;
    private ConnectionTransportMode _method;
    private bool _enhancedCapabilitiesEnabled;
    private bool _explicitPlayback;
    private bool _synchronizingEnhancedRouteToggle;

    public ConnectionRouteDiagram()
    {
        InitializeComponent();
        EnhancedRouteToggle.Checked += OnEnhancedRouteToggled;
        EnhancedRouteToggle.Unchecked += OnEnhancedRouteToggled;
        PlayFlowAction.Click += OnPlayFlowClicked;
    }

    internal event Action<bool>? EnhancedRouteChanged;

    internal bool AnimationsRunning { get; private set; }

    internal bool ShowsInitialLoadStage =>
        InitialLoadStagePanel.Visibility == Visibility.Visible;

    internal bool ShowsEnhancedRoute => EnhancedRouteToggle.IsChecked == true;

    internal bool ShowsMainStageLabel => MainStageLabel.Visibility == Visibility.Visible;

    internal string MainStageLabelText => MainStageLabel.Text;

    internal double InitialGlowOffset => Canvas.GetLeft(InitialLoadTrackGlow);

    internal double MainGlowOffset => Canvas.GetLeft(MainRouteTrackGlow);

    internal int ActiveInitialLoadPassCount { get; private set; }

    internal int ActiveMainRoutePassCount { get; private set; }

    internal int ActiveTurnPassCount { get; private set; }

    internal int ActiveDirectMediaPassCount { get; private set; }

    internal double PlayButtonGlowAngle => PlayFlowAction.GlowAngle;

    internal bool PlayButtonGlowRunning => PlayFlowAction.AnimationRunning;

    internal bool PlayButtonColorGlowVisible => PlayFlowAction.ColorGlowVisible;

    internal void SetAutomaticMotionPreference(Func<bool> allowsAutomaticMotion) =>
        PlayFlowAction.AllowsAutomaticMotion = allowsAutomaticMotion;

    internal void RefreshAutomaticMotionPreference()
    {
        if (!AnimationsRunning)
        {
            PlayFlowAction.StartAnimation();
        }
        else if (!_explicitPlayback && !PlayFlowAction.AllowsAutomaticMotion())
        {
            StopAnimations();
        }
    }

    internal void ShowRoute(
        ConnectionTransportMode method,
        bool enhancedCapabilitiesEnabled,
        bool animate,
        RelayGuideRoute relayRoute = RelayGuideRoute.Cloud)
    {
        StopAnimations();
        _method = method;
        _enhancedCapabilitiesEnabled = enhancedCapabilitiesEnabled;
        var usesRelay = method == ConnectionTransportMode.Relay;
        var showsInitialLoad = !usesRelay && enhancedCapabilitiesEnabled;
        var custom = relayRoute == RelayGuideRoute.Custom;
        var directMedia = relayRoute == RelayGuideRoute.CloudWithDirectMedia;
        RelayGuidePanel.Visibility = usesRelay ? Visibility.Visible : Visibility.Collapsed;
        RelayGuideSubtitle.Text = custom
            ? "Through your configured relay"
            : "Always through Voltura Cloud Relay";
        TurnRoutePanel.Visibility = usesRelay && !custom ? Visibility.Visible : Visibility.Collapsed;
        TurnRouteTitle.Text = directMedia ? "TURN fallback" : "TURN relay";
        TurnRouteTrack.StrokeDashArray = directMedia ? [5, 3] : null;
        DirectMediaPanel.Visibility = usesRelay && directMedia ? Visibility.Visible : Visibility.Collapsed;

        EnhancedRouteTogglePanel.Visibility = usesRelay
            ? Visibility.Collapsed
            : Visibility.Visible;
        _synchronizingEnhancedRouteToggle = true;
        EnhancedRouteToggle.SetCurrentValue(
            System.Windows.Controls.Primitives.ToggleButton.IsCheckedProperty,
            enhancedCapabilitiesEnabled);
        _synchronizingEnhancedRouteToggle = false;

        InitialLoadStagePanel.Visibility = showsInitialLoad
            ? Visibility.Visible
            : Visibility.Collapsed;
        MainStageLabel.Visibility = showsInitialLoad
            ? Visibility.Visible
            : Visibility.Collapsed;
        MainStageLabel.Text = showsInitialLoad
            ? "2  NORMAL USE — LOCAL ROUTE"
            : "1  NORMAL USE — LOCAL ROUTE";
        HomeNetworkIcon.Visibility = usesRelay ? Visibility.Collapsed : Visibility.Visible;
        VolturaCloudIcon.Visibility = usesRelay ? Visibility.Visible : Visibility.Collapsed;
        MiddleRouteTitle.Text = usesRelay ? (custom ? "Custom relay" : "Voltura Cloud") : "Home network";
        MiddleRouteSubtitle.Text = usesRelay ? "Control" : "Router or network";
        AutomationProperties.SetName(
            MiddleRouteNode,
            usesRelay ? $"{MiddleRouteTitle.Text}, encrypted commands" : "Home network or router");
        RouteExplanationText.Text = usesRelay
            ? relayRoute switch
            {
                RelayGuideRoute.Custom => "Your paired device and PC exchange encrypted commands through the configured service. Direct media in Cloud Relay is available only with Voltura Cloud.",
                RelayGuideRoute.CloudWithDirectMedia => "Encrypted commands stay on Cloud Relay. Compatible devices can send media and transfers directly. If a direct connection fails, TURN can carry them when permitted. A direct connection can reveal network addresses to the paired device.",
                _ => "Encrypted commands travel through Cloud Relay. Media and transfers use TURN when permitted. Direct media is off by default. You can enable it in Developer tools."
            }
            : showsInitialLoad
                ? "The Internet is used for the initial secure web-app load. Normal controller communication then stays on your home network."
                : "Your device and PC communicate directly through the same home network.";
        AutomationProperties.SetName(
            this,
            usesRelay
                ? RouteExplanationText.Text
                : showsInitialLoad
                    ? "First, the device loads the secure web app from voltura dot se. Then normal communication travels through the home network to the PC."
                    : "Phone or tablet connects through the home network to the PC.");

        if (animate)
        {
            StartAnimations();
        }
    }

    internal Storyboard? StartAnimations(bool explicitPlayback = false)
    {
        StopAnimations();
        if (!IsLoaded || (!explicitPlayback && !PlayFlowAction.AllowsAutomaticMotion()))
        {
            return null;
        }

        PlayFlowAction.StopAnimation();
        var storyboard = new Storyboard();
        if (_method == ConnectionTransportMode.DirectLan && _enhancedCapabilitiesEnabled)
        {
            ActiveInitialLoadPassCount = 1;
            ActiveMainRoutePassCount = 2;
            AddPacketPass(
                storyboard,
                InitialLoadPacket,
                InitialLoadTrackGlow,
                TimeSpan.FromMilliseconds(150),
                TimeSpan.FromMilliseconds(600));
            AddPacketPass(
                storyboard,
                MainRoutePacket,
                MainRouteTrackGlow,
                TimeSpan.FromMilliseconds(1500),
                TimeSpan.FromMilliseconds(850));
            AddPacketPass(
                storyboard,
                MainRoutePacket,
                MainRouteTrackGlow,
                TimeSpan.FromMilliseconds(3400),
                TimeSpan.FromMilliseconds(850));
        }
        else
        {
            ActiveInitialLoadPassCount = 0;
            ActiveMainRoutePassCount = 2;
            for (int pass = 0; pass < ActiveMainRoutePassCount; ++pass)
            {
                var begin = TimeSpan.FromMilliseconds(pass == 0 ? 200 : 2600);
                var travel = TimeSpan.FromMilliseconds(1100);
                AddPacketPass(storyboard, MainRoutePacket, MainRouteTrackGlow, begin, travel);

                // Show two possible outcomes, never two simultaneous media streams.
                // The command packet traverses the cloud on both passes.
                if (pass == 0 && DirectMediaPanel.Visibility == Visibility.Visible)
                {
                    ++ActiveDirectMediaPassCount;
                    AddPacketPass(storyboard, DirectMediaPacket, null, begin, travel, DirectMediaTrack.Data);
                }
                else if (TurnRoutePanel.Visibility == Visibility.Visible)
                {
                    ++ActiveTurnPassCount;
                    AddPacketPass(storyboard, TurnRoutePacket, null, begin, travel, TurnRouteTrack.Data);
                }
            }
        }

        storyboard.Completed += (_, _) =>
        {
            if (ReferenceEquals(_activeStoryboard, storyboard))
            {
                StopAnimations();
            }
        };
        _activeStoryboard = storyboard;
        _explicitPlayback = explicitPlayback;
        AnimationsRunning = true;
        storyboard.Begin(this, HandoffBehavior.SnapshotAndReplace, isControllable: true);
        return storyboard;
    }

    internal void StopAnimations()
    {
        _activeStoryboard?.Remove(this);
        _activeStoryboard = null;
        _explicitPlayback = false;
        // Remove takes effect on the next clock tick. Restore the XAML values
        // synchronously so replay cannot inherit the last route's lit packet.
        InitialLoadPacket.BeginAnimation(OpacityProperty, null);
        MainRoutePacket.BeginAnimation(OpacityProperty, null);
        DirectMediaPacket.BeginAnimation(OpacityProperty, null);
        TurnRoutePacket.BeginAnimation(OpacityProperty, null);
        InitialLoadTrackGlow.BeginAnimation(OpacityProperty, null);
        MainRouteTrackGlow.BeginAnimation(OpacityProperty, null);
        InitialLoadTrackGlow.BeginAnimation(Canvas.LeftProperty, null);
        MainRouteTrackGlow.BeginAnimation(Canvas.LeftProperty, null);
        ActiveTurnPassCount = 0;
        ActiveDirectMediaPassCount = 0;
        ActiveInitialLoadPassCount = 0;
        ActiveMainRoutePassCount = 0;
        AnimationsRunning = false;
        PlayFlowAction.StartAnimation();
    }

    internal void StopAllAnimations()
    {
        StopAnimations();
        PlayFlowAction.StopAnimation();
    }

    private void OnEnhancedRouteToggled(object sender, RoutedEventArgs eventArgs)
    {
        if (_synchronizingEnhancedRouteToggle || _method != ConnectionTransportMode.DirectLan)
        {
            return;
        }

        var enabled = EnhancedRouteToggle.IsChecked == true;
        ShowRoute(ConnectionTransportMode.DirectLan, enabled, animate: IsLoaded);
        EnhancedRouteChanged?.Invoke(enabled);
    }

    private void OnPlayFlowClicked(object sender, RoutedEventArgs eventArgs) =>
        StartAnimations(explicitPlayback: true);

    private static void AddPacketPass(
        Storyboard storyboard,
        FrameworkElement packet,
        FrameworkElement? trackGlow,
        TimeSpan beginTime,
        TimeSpan travelTime,
        Geometry? mediaRoute = null)
    {
        var motion = new MatrixAnimationUsingPath
        {
            PathGeometry = mediaRoute is null ? PacketRoute : PathGeometry.CreateFromGeometry(mediaRoute),
            BeginTime = beginTime,
            Duration = new Duration(travelTime),
            AutoReverse = true,
            DoesRotateWithTangent = false,
            FillBehavior = FillBehavior.Stop
        };
        // Target the element so WPF animates its live transform, even if the XAML
        // transform is frozen or the storyboard clones its Freezable children.
        Storyboard.SetTarget(motion, packet);
        Storyboard.SetTargetProperty(
            motion,
            new PropertyPath("(0).(1)", RenderTransformProperty, MatrixTransform.MatrixProperty));
        storyboard.Children.Add(motion);

        var opacity = new DoubleAnimation(1, 1, new Duration(travelTime + travelTime))
        {
            BeginTime = beginTime,
            FillBehavior = FillBehavior.Stop
        };
        Storyboard.SetTarget(opacity, packet);
        Storyboard.SetTargetProperty(opacity, new PropertyPath(OpacityProperty));
        storyboard.Children.Add(opacity);

        if (trackGlow is null) return;
        var trackGlowMotion = new DoubleAnimation(95, 455, new Duration(travelTime))
        {
            BeginTime = beginTime,
            AutoReverse = true,
            FillBehavior = FillBehavior.Stop
        };
        Storyboard.SetTarget(trackGlowMotion, trackGlow);
        Storyboard.SetTargetProperty(
            trackGlowMotion,
            new PropertyPath(Canvas.LeftProperty));
        storyboard.Children.Add(trackGlowMotion);

        var trackGlowOpacity = new DoubleAnimation(1, 1, new Duration(travelTime + travelTime))
        {
            BeginTime = beginTime,
            FillBehavior = FillBehavior.Stop
        };
        Storyboard.SetTarget(trackGlowOpacity, trackGlow);
        Storyboard.SetTargetProperty(trackGlowOpacity, new PropertyPath(OpacityProperty));
        storyboard.Children.Add(trackGlowOpacity);
    }

    private static PathGeometry CreatePacketRoute()
    {
        var geometry = PathGeometry.CreateFromGeometry(
            Geometry.Parse("M120,42 L480,42"));
        geometry.Freeze();
        return geometry;
    }
}
