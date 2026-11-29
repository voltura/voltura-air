using System.ComponentModel;
using System.Windows;
using System.Windows.Controls.Primitives;
using System.Windows.Threading;

namespace VolturaAir.Host.Features.Connection;

public partial class ConnectionExplainerDialog : Window
{
    private bool _enhancedCapabilitiesEnabled;
    private bool _synchronizingSelection;

    private ConnectionExplainerDialog(
        Window owner,
        ConnectionTransportMode initialMethod,
        bool enhancedCapabilitiesEnabled,
        Func<bool>? allowsAutomaticMotion = null)
    {
        _enhancedCapabilitiesEnabled = enhancedCapabilitiesEnabled;
        InitializeComponent();
        if (allowsAutomaticMotion is not null) RouteDiagramView.SetAutomaticMotionPreference(allowsAutomaticMotion);
        Owner = owner;
        WpfTheme.Apply(this);
        WpfTheme.TrackAccessibilityChanges(this, static () => { });
        RouteDiagramView.EnhancedRouteChanged += OnEnhancedRouteChanged;
        Loaded += OnLoaded;
        Closed += OnClosed;
        SelectMethod(initialMethod, animate: false);
    }

    internal ConnectionTransportMode SelectedMethod { get; private set; }

    internal bool AnimationsRunning => RouteDiagramView.AnimationsRunning;

    internal ConnectionRouteDiagram Diagram => RouteDiagramView;

    internal static void Show(
        Window owner,
        ConnectionTransportMode initialMethod,
        bool enhancedCapabilitiesEnabled) =>
        _ = new ConnectionExplainerDialog(
            owner,
            initialMethod,
            enhancedCapabilitiesEnabled).ShowDialog();

    internal static ConnectionExplainerDialog CreateForTest(
        Window owner,
        ConnectionTransportMode initialMethod,
        bool enhancedCapabilitiesEnabled,
        Func<bool> allowsAutomaticMotion) =>
        new(owner, initialMethod, enhancedCapabilitiesEnabled, allowsAutomaticMotion);

    private void OnLoaded(object sender, RoutedEventArgs eventArgs)
    {
        Loaded -= OnLoaded;
        TrackMotionPreference();
        RouteDiagramView.StartAnimations();
        (SelectedMethod == ConnectionTransportMode.Relay
            ? RelayMethodButton
            : DirectMethodButton).Focus();
    }

    private void OnClosed(object? sender, EventArgs eventArgs)
    {
        Closed -= OnClosed;
        Loaded -= OnLoaded;
        RouteDiagramView.EnhancedRouteChanged -= OnEnhancedRouteChanged;
        RouteDiagramView.StopAllAnimations();
    }

    private void TrackMotionPreference()
    {
        // The window's Closed event owns and disposes this queued action.
#pragma warning disable CA2000
        var refresh = new OwnedDispatcherAction(Dispatcher, RouteDiagramView.RefreshAutomaticMotionPreference);
#pragma warning restore CA2000
        SystemParameters.StaticPropertyChanged += OnMotionPreferenceChanged;
        Closed += StopTrackingMotionPreference;

        void OnMotionPreferenceChanged(object? sender, PropertyChangedEventArgs eventArgs)
        {
            if (eventArgs.PropertyName is nameof(SystemParameters.ClientAreaAnimation) or nameof(SystemParameters.HighContrast))
            {
                refresh.Queue(DispatcherPriority.ApplicationIdle);
            }
        }

        void StopTrackingMotionPreference(object? sender, EventArgs eventArgs)
        {
            Closed -= StopTrackingMotionPreference;
            SystemParameters.StaticPropertyChanged -= OnMotionPreferenceChanged;
            refresh.Dispose();
        }
    }

    private void OnEnhancedRouteChanged(bool enabled) =>
        _enhancedCapabilitiesEnabled = enabled;

    private void OnMethodClicked(object sender, RoutedEventArgs eventArgs)
    {
        if (sender is ToggleButton button && button.IsChecked != true)
        {
            button.SetCurrentValue(ToggleButton.IsCheckedProperty, true);
        }
    }

    private void OnMethodChecked(object sender, RoutedEventArgs eventArgs)
    {
        if (_synchronizingSelection)
        {
            return;
        }

        SelectMethod(
            ReferenceEquals(sender, RelayMethodButton)
                ? ConnectionTransportMode.Relay
                : ConnectionTransportMode.DirectLan,
            animate: IsLoaded);
    }

    private void SelectMethod(ConnectionTransportMode method, bool animate)
    {
        SelectedMethod = method;
        var usesRelay = method == ConnectionTransportMode.Relay;
        _synchronizingSelection = true;
        DirectMethodButton.SetCurrentValue(ToggleButton.IsCheckedProperty, !usesRelay);
        RelayMethodButton.SetCurrentValue(ToggleButton.IsCheckedProperty, usesRelay);
        _synchronizingSelection = false;

        RouteDiagramView.ShowRoute(
            method,
            _enhancedCapabilitiesEnabled,
            animate);
    }
}
