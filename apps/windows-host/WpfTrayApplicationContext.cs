using System.ComponentModel;
using System.Drawing;
using System.Windows.Threading;
using DrawingFontStyle = System.Drawing.FontStyle;
using Forms = System.Windows.Forms;
using VolturaAir.Host.Features.Updates;

namespace VolturaAir.Host;

internal sealed class WpfTrayApplicationContext : IDisposable
{
    private const int MaxTrayTooltipLength = 63;
    private const string DefaultTrayIconFileName = "VolturaAirTray.ico";
    private const string ConnectedTrayIconFileName = "VolturaAirTrayConnected.ico";
    private const string DisconnectedTrayIconFileName = "VolturaAirTrayDisconnected.ico";

    private readonly MainWindow _mainWindow;
    private readonly Container _components = new();
    private readonly Dispatcher _dispatcher;
    private readonly PairingManager _pairingManager;
    private readonly WebHostService _webHost;
    private readonly Action _requestShutdown;
    private readonly Forms.NotifyIcon _trayIcon;
    private readonly Forms.ContextMenuStrip _trayMenu = new();
    private readonly Dictionary<TrayConnectionState, Icon> _trayIcons;
    private readonly TrayAwakeMenuController _awakeMenuController;
    private readonly TrayConnectionFeedbackController _connectionFeedbackController;
    private readonly OwnedDispatcherAction _connectionChangedAction;
    private readonly TrayNotificationPresenter _notificationPresenter;
    private readonly TrayUpdateController? _updateController;
    private readonly UpdateService? _updates;
    private Forms.ToolStripMenuItem? _updateItem;
    private bool _hadActiveController;
    private Forms.ToolStripMenuItem? _screenViewingItem;
    private Forms.ToolStripMenuItem? _blockScreenViewingItem;
    private Forms.ToolStripMenuItem? _phoneWebcamItem;
    private Forms.ToolStripMenuItem? _terminalItem;
    private string? _screenViewingDeviceName;
    private string? _phoneWebcamClientId;
    private string? _terminalDeviceName;
    private ThemePalette? _menuTheme;
    private bool _disposed;

    public WpfTrayApplicationContext(
        MainWindow mainWindow,
        WebHostService webHost,
        PairingManager pairingManager,
        IAwakeService awakeService,
        Action requestShutdown,
        Action<string, string, Forms.ToolTipIcon>? notificationSink = null,
        IActivitySimulationService? activitySimulationService = null,
        UpdateService? updates = null,
        UpdateStartupOutcome updateStartupOutcome = UpdateStartupOutcome.None)
    {
        _mainWindow = mainWindow;
        _dispatcher = mainWindow.Dispatcher;
        _pairingManager = pairingManager;
        _webHost = webHost;
        _requestShutdown = requestShutdown;
        _updates = updates;
        _hadActiveController = pairingManager.HasActiveController;
        _connectionChangedAction = new OwnedDispatcherAction(_dispatcher, HandleConnectionChanged);
#pragma warning disable CA2000 // The inert fallback owns no resources; production composition always supplies the runtime-owned service.
        var effectiveActivitySimulationService = activitySimulationService ?? new InertActivitySimulationService();
#pragma warning restore CA2000
        _awakeMenuController = new TrayAwakeMenuController(
            _dispatcher,
            awakeService,
            effectiveActivitySimulationService,
            _mainWindow.ShowAwakePreferences,
            ReportAwakeFailure,
            ReportActivitySimulationFailure);
        BuildMenu();

        _trayIcons = LoadTrayIcons();
        _connectionFeedbackController = new TrayConnectionFeedbackController(
            _dispatcher,
            pairingManager,
            webHost,
            ApplyTrayConnectionState,
            ShowNotification,
            CanShowNotification,
            TryShowNotification,
            () => _mainWindow.ShowPage(HostPage.Connect),
            _mainWindow.ShowDeviceAccess);
        _trayIcon = new Forms.NotifyIcon
        {
            ContextMenuStrip = _trayMenu,
            Icon = GetTrayIcon(_connectionFeedbackController.DisplayedState),
            Text = BuildTrayTooltip(_connectionFeedbackController.DisplayedState),
            Visible = true
        };
        _notificationPresenter = new TrayNotificationPresenter(
            _dispatcher,
            _trayIcon,
            notificationSink);
        _notificationPresenter.Available += _connectionFeedbackController.OnNotificationSlotAvailable;
        _trayIcon.DoubleClick += (_, _) => _mainWindow.ShowPage(HostPage.Connect);
        _trayIcon.BalloonTipClicked += OnNotificationClicked;
        _trayIcon.BalloonTipClosed += OnNotificationClosed;
        _mainWindow.HiddenToTray += OnMainWindowHiddenToTray;
        _pairingManager.ConnectionChanged += OnConnectionChanged;
        _webHost.ScreenViewActivityChanged += OnScreenViewActivityChanged;
        _webHost.PhoneWebcamActivityChanged += OnPhoneWebcamActivityChanged;
        _webHost.TerminalActivityChanged += OnTerminalActivityChanged;
        TrayIconVisibilityPromoter.PromoteWhenReady(_components, _trayIcon);

        ApplyMenuTheme();
        _trayMenu.Opening += OnMenuOpening;
        AppThemeSettings.Changed += OnAppThemeChanged;
        _connectionFeedbackController.Start();
        _updateController = _updates is not null && _updateItem is not null
            ? new TrayUpdateController(_dispatcher, _updates, _updateItem, ShowNotification, _mainWindow.ShowReadyUpdate)
            : null;
        _updateController?.Start(updateStartupOutcome);
    }

    internal void RequestExit()
    {
        _mainWindow.AllowClose();
        _trayIcon.Visible = false;
        _requestShutdown();
    }

    public void Dispose()
    {
        if (_disposed)
        {
            return;
        }

        if (!_dispatcher.CheckAccess())
        {
            _dispatcher.Invoke(Dispose);
            return;
        }

        _disposed = true;
        _trayMenu.Opening -= OnMenuOpening;
        AppThemeSettings.Changed -= OnAppThemeChanged;
        _pairingManager.ConnectionChanged -= OnConnectionChanged;
        _webHost.ScreenViewActivityChanged -= OnScreenViewActivityChanged;
        _webHost.PhoneWebcamActivityChanged -= OnPhoneWebcamActivityChanged;
        _webHost.TerminalActivityChanged -= OnTerminalActivityChanged;
        _mainWindow.HiddenToTray -= OnMainWindowHiddenToTray;
        _connectionChangedAction.Dispose();
        _notificationPresenter.Available -= _connectionFeedbackController.OnNotificationSlotAvailable;
        _connectionFeedbackController.Dispose();
        _notificationPresenter.Dispose();
        _trayIcon.BalloonTipClicked -= OnNotificationClicked;
        _trayIcon.BalloonTipClosed -= OnNotificationClosed;
        _updateController?.Dispose();
        _awakeMenuController.Dispose();
        _trayIcon.Visible = false;
        _components.Dispose();
        _trayIcon.Dispose();
        _blockScreenViewingItem?.Dispose();
        _screenViewingItem?.Dispose();
        _phoneWebcamItem?.Dispose();
        _terminalItem?.Dispose();
        _updateItem?.Dispose();
        _trayMenu.Dispose();

        foreach (var icon in _trayIcons.Values.Distinct())
        {
            icon.Dispose();
        }
    }

    private void BuildMenu()
    {
        _screenViewingItem = new Forms.ToolStripMenuItem("Stop screen viewing")
        {
            Visible = false
        };
        _screenViewingItem.Click += async (_, _) => await RunProtectedAsync(() => StopScreenViewingFromTrayAsync(disallow: false));
        _blockScreenViewingItem = new Forms.ToolStripMenuItem("Disallow device");
        _blockScreenViewingItem.Click += async (_, _) => await RunProtectedAsync(() => StopScreenViewingFromTrayAsync(disallow: true));
        _screenViewingItem.DropDownItems.Add(_blockScreenViewingItem);
        _trayMenu.Items.Add(_screenViewingItem);
        _trayMenu.Items.Add(new Forms.ToolStripSeparator { Visible = false, Tag = "screen-view-separator" });
        _phoneWebcamItem = new Forms.ToolStripMenuItem("Stop Phone webcam") { Visible = false };
        _phoneWebcamItem.Click += async (_, _) => await RunProtectedAsync(StopPhoneWebcamFromTrayAsync);
        _trayMenu.Items.Add(_phoneWebcamItem);
        _trayMenu.Items.Add(new Forms.ToolStripSeparator { Visible = false, Tag = "phone-webcam-separator" });
        _terminalItem = new Forms.ToolStripMenuItem("Stop Terminal") { Visible = false };
        _terminalItem.Click += async (_, _) => await RunProtectedAsync(_webHost.StopTerminalFromHostAsync);
        _trayMenu.Items.Add(_terminalItem);
        _trayMenu.Items.Add(new Forms.ToolStripSeparator { Visible = false, Tag = "terminal-separator" });
        var showItem = _trayMenu.Items.Add(
            "Show Voltura Air",
            null,
            (_, _) => RunProtected(() => _mainWindow.ShowPage(HostPage.Connect)));
        showItem.Font = new Font(showItem.Font, DrawingFontStyle.Bold);
        _trayMenu.Items.Add("Devices", null, (_, _) => RunProtected(() => _mainWindow.ShowPage(HostPage.Devices)));
        _trayMenu.Items.Add("Preferences", null, (_, _) => RunProtected(() => _mainWindow.ShowPage(HostPage.Preferences)));
        _trayMenu.Items.Add(_awakeMenuController.MenuItem);
        if (_updates?.IsUpdateEligible == true)
        {
            _updateItem = new Forms.ToolStripMenuItem();
            _updateItem.Click += async (_, _) =>
            {
                if (_updates is not null) await RunProtectedAsync(() => _updates.State == UpdateState.Ready ? _updates.ApplyAsync() : _updates.CheckForUpdatesAsync(manual: true));
            };
            _trayMenu.Items.Add(_updateItem);
        }
        _trayMenu.Items.Add("Open product page", null, (_, _) => RunProtected(ProductWebsite.Open));
        _trayMenu.Items.Add("Browse custom screens", null, (_, _) => RunProtected(ProductWebsite.OpenCustomScreenLibrary));
        _trayMenu.Items.Add(new Forms.ToolStripSeparator());
        _trayMenu.Items.Add("Exit", null, (_, _) => RunProtected(RequestExit));
    }

    private void OnMenuOpening(object? sender, CancelEventArgs e) => ApplyMenuTheme();

    private void OnAppThemeChanged(object? sender, EventArgs e)
    {
        _ = _dispatcher.BeginInvoke(() =>
        {
            if (!_disposed)
            {
                ApplyMenuTheme();
            }
        });
    }

    private void ApplyMenuTheme()
    {
        var theme = WindowsTheme.Current();
        if (ReferenceEquals(theme, _menuTheme))
        {
            return;
        }

        _menuTheme = theme;
        _trayMenu.RenderMode = Forms.ToolStripRenderMode.Professional;
        _trayMenu.Renderer = new ThemedToolStripRenderer(theme);
        _trayMenu.BackColor = theme.Surface;
        _trayMenu.ForeColor = theme.Text;
        _trayMenu.ShowImageMargin = false;

        foreach (var item in EnumerateMenuItems(_trayMenu.Items))
        {
            item.BackColor = theme.Surface;
            item.ForeColor = theme.Text;
        }
    }

    private void ApplyTrayConnectionState(TrayConnectionState state)
    {
        if (_disposed)
        {
            return;
        }

        _trayIcon.Text = BuildTrayTooltip(state);
        _trayIcon.Icon = GetTrayIcon(state);
    }

    private void ReportAwakeFailure(AwakeOperationResult result)
    {
        ShowNotification(
            "Keep awake",
            result.Error ?? "Windows rejected the request.",
            Forms.ToolTipIcon.Warning);
    }

    private void ReportActivitySimulationFailure(string error)
    {
        ShowNotification("Simulated activity", error, Forms.ToolTipIcon.Warning);
    }

    private void OnMainWindowHiddenToTray(object? sender, EventArgs e)
    {
        if (AppWindowSettings.TryMarkCloseToTrayNotificationShown())
        {
            ShowNotification(CloseToTrayNotification.Title, CloseToTrayNotification.Message, Forms.ToolTipIcon.Info);
        }
    }

    private void OnConnectionChanged(object? sender, EventArgs e) => _connectionChangedAction.Queue();

    private void OnScreenViewActivityChanged(object? sender, ScreenViewActivityChangedEventArgs e)
    {
        _ = _dispatcher.BeginInvoke(() => ApplyScreenViewActivity(e));
    }

    private void OnPhoneWebcamActivityChanged(object? sender, Features.PhoneWebcam.PhoneWebcamActivityChangedEventArgs e)
    {
        _ = _dispatcher.BeginInvoke(() =>
        {
            if (_disposed || _phoneWebcamItem is null)
            {
                return;
            }

            bool active = e.State is "connecting" or "streaming";
            _phoneWebcamClientId = active ? e.ClientId : null;
            string deviceName = active && e.ClientId is not null
                ? _pairingManager.GetDeviceName(e.ClientId) ?? "paired device"
                : "paired device";
            _phoneWebcamItem.Text = active ? $"Stop Phone webcam - {deviceName}" : "Stop Phone webcam";
            _phoneWebcamItem.Visible = active;
            Forms.ToolStripItem? separator = _trayMenu.Items.Cast<Forms.ToolStripItem>()
                .FirstOrDefault(item => item.Tag as string == "phone-webcam-separator");
            separator?.Visible = active;
            if (!active)
            {
                _trayMenu.Close(Forms.ToolStripDropDownCloseReason.ItemClicked);
            }
        });
    }

    private async Task StopPhoneWebcamFromTrayAsync()
    {
        string? clientId = _phoneWebcamClientId;
        _trayMenu.Close(Forms.ToolStripDropDownCloseReason.ItemClicked);
        if (clientId is not null)
        {
            await _webHost.StopPhoneWebcamFromHostAsync(clientId);
        }
    }

    private void OnTerminalActivityChanged(object? sender, TerminalActivityChangedEventArgs e)
    {
        _ = _dispatcher.BeginInvoke(() =>
        {
            if (_disposed || _terminalItem is null) return;
            _terminalItem.Text = e.Active ? $"Stop Terminal - {e.DeviceName}" : "Stop Terminal";
            _terminalItem.Visible = e.Active;
            _terminalDeviceName = e.Active ? e.DeviceName : null;
            _trayIcon.Text = BuildTrayTooltip(_connectionFeedbackController.DisplayedState);
            Forms.ToolStripItem? separator = _trayMenu.Items.Cast<Forms.ToolStripItem>()
                .FirstOrDefault(item => item.Tag as string == "terminal-separator");
            separator?.Visible = e.Active;
            if (e.Active && e.Reason == "started")
            {
                ShowNotification(
                    "Terminal active",
                    $"{e.DeviceName} started Windows PowerShell. Use the tray menu to stop it immediately.",
                    Forms.ToolTipIcon.Info);
            }
            if (!e.Active) _trayMenu.Close(Forms.ToolStripDropDownCloseReason.ItemClicked);
        });
    }

    private void ApplyScreenViewActivity(ScreenViewActivityChangedEventArgs activity)
    {
        if (_disposed || _screenViewingItem is null)
        {
            return;
        }

        _screenViewingDeviceName = activity.Active
            ? _pairingManager.GetDeviceName(activity.ClientId) ?? "paired device"
            : null;
        _screenViewingItem.Text = activity.Active
            ? $"Stop screen viewing - {_screenViewingDeviceName}"
            : "Stop screen viewing";
        if (_blockScreenViewingItem is { } blockScreenViewingItem)
        {
            blockScreenViewingItem.Text = activity.Active
                ? $"Disallow {_screenViewingDeviceName}"
                : "Disallow device";
        }
        _screenViewingItem.Visible = activity.Active;
        if (!activity.Active)
        {
            CloseScreenViewingMenus();
        }
        if (_screenViewingItem.Owner?.Items.Count > 1 && _screenViewingItem.Owner.Items[1].Tag as string == "screen-view-separator")
        {
            _screenViewingItem.Owner.Items[1].Visible = activity.Active;
        }
        _trayIcon.Text = BuildTrayTooltip(_connectionFeedbackController.DisplayedState);
        if (activity.Active)
        {
            ShowNotification(
                "Screen viewing active",
                $"{_screenViewingDeviceName} can see this display and receive PC sound. Use the tray menu to stop immediately.",
                Forms.ToolTipIcon.Info);
        }
    }

    private async Task StopScreenViewingFromTrayAsync(bool disallow)
    {
        CloseScreenViewingMenus();
        ScreenViewStoppedSession? session = await _webHost.StopScreenViewingFromHostAsync(disallow);
        if (disallow && session is not null)
        {
            BlockScreenViewingPermission(_pairingManager, session.ClientId);
        }
    }

    private void CloseScreenViewingMenus()
    {
        _screenViewingItem?.DropDown.Close(Forms.ToolStripDropDownCloseReason.ItemClicked);
        _trayMenu.Close(Forms.ToolStripDropDownCloseReason.ItemClicked);
    }

    internal static bool BlockScreenViewingPermission(PairingManager pairingManager, string clientId)
    {
        var current = pairingManager.GetDevicePermissionOverrides(clientId);
        return pairingManager.SetDevicePermissionOverrides(
            clientId,
            current with { AllowScreenViewing = false });
    }

    private void HandleConnectionChanged()
    {
        if (_disposed)
        {
            return;
        }

        var hasActiveController = _pairingManager.HasActiveController;
        if (!_hadActiveController && hasActiveController && _mainWindow.ShouldCloseAfterDeviceConnected())
        {
            _mainWindow.Close();
        }

        _hadActiveController = hasActiveController;
    }

    private void ShowNotification(
        string title,
        string message,
        Forms.ToolTipIcon icon,
        Action? action = null) =>
        _notificationPresenter.Enqueue(title, message, icon, action);

    private bool CanShowNotification() => _notificationPresenter.IsAvailable;

    private bool TryShowNotification(
        string title,
        string message,
        Forms.ToolTipIcon icon,
        Action? action) =>
        _notificationPresenter.TryShowNow(title, message, icon, action);

    private void OnNotificationClicked(object? sender, EventArgs eventArgs) =>
        _notificationPresenter.OnClicked();

    private void OnNotificationClosed(object? sender, EventArgs eventArgs) =>
        _notificationPresenter.OnClosed();

    internal void ShowPresentationBreakReminder()
    {
        ShowNotification(
            "Presentation break",
            "Break still active. Press Resume presentation to end it.",
            Forms.ToolTipIcon.Info);
    }

    private Icon GetTrayIcon(TrayConnectionState state) => _trayIcons.TryGetValue(state, out var icon)
        ? icon
        : _trayIcons[TrayConnectionState.NoDevicesRegistered];

    private string BuildTrayTooltip(TrayConnectionState state)
    {
        if (_screenViewingDeviceName is not null)
        {
            return TruncateTrayTooltip($"Voltura Air - screen viewed by {_screenViewingDeviceName}");
        }
        if (_terminalDeviceName is not null)
        {
            return TruncateTrayTooltip($"Voltura Air - Terminal active for {_terminalDeviceName}");
        }

        var status = state switch
        {
            TrayConnectionState.Starting => "waiting for paired devices to reconnect",
            TrayConnectionState.Connected => BuildConnectedTooltipStatus(),
            TrayConnectionState.Disconnected => "no devices connected",
            _ => "no devices paired yet"
        };

        return TruncateTrayTooltip($"Voltura Air - {status}");
    }

    private string BuildConnectedTooltipStatus()
    {
        var activeDeviceCount = _pairingManager.ActiveDeviceNames.Count;
        if (activeDeviceCount <= 0)
        {
            return "connected";
        }

        var deviceLabel = activeDeviceCount == 1 ? "device" : "devices";
        return $"{activeDeviceCount} {deviceLabel} connected: {_pairingManager.ActiveDeviceSummary}";
    }

    private static string TruncateTrayTooltip(string value) => value.Length <= MaxTrayTooltipLength
        ? value
        : $"{value[..(MaxTrayTooltipLength - 3)]}...";

    private static Dictionary<TrayConnectionState, Icon> LoadTrayIcons()
    {
        var normal = LoadTrayIcon(DefaultTrayIconFileName);
        return new Dictionary<TrayConnectionState, Icon>
        {
            [TrayConnectionState.Starting] = (Icon)normal.Clone(),
            [TrayConnectionState.NoDevicesRegistered] = normal,
            [TrayConnectionState.Disconnected] = LoadTrayIconOrDefault(DisconnectedTrayIconFileName, normal),
            [TrayConnectionState.Connected] = LoadTrayIconOrDefault(ConnectedTrayIconFileName, normal)
        };
    }

    private static Icon LoadTrayIconOrDefault(string fileName, Icon fallback)
    {
        var iconPath = GetAssetPath(fileName);
        return File.Exists(iconPath) ? new Icon(iconPath) : (Icon)fallback.Clone();
    }

    private static Icon LoadTrayIcon(string fileName)
    {
        var iconPath = GetAssetPath(fileName);
        return File.Exists(iconPath) ? new Icon(iconPath) : (Icon)SystemIcons.Application.Clone();
    }

    private static string GetAssetPath(string fileName) => Path.Combine(AppContext.BaseDirectory, "Assets", fileName);

    private static IEnumerable<Forms.ToolStripItem> EnumerateMenuItems(Forms.ToolStripItemCollection items)
    {
        foreach (Forms.ToolStripItem item in items)
        {
            yield return item;
            if (item is Forms.ToolStripDropDownItem dropDown)
            {
                foreach (var child in EnumerateMenuItems(dropDown.DropDownItems))
                {
                    yield return child;
                }
            }
        }
    }

    private static void RunProtected(Action action)
    {
        if (!HostUiInputGuard.IsRecentProtectedClientInput())
        {
            action();
        }
    }

    private static Task RunProtectedAsync(Func<Task> action) =>
        HostUiInputGuard.IsRecentProtectedClientInput() ? Task.CompletedTask : action();
}
