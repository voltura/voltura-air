using System.Net.WebSockets;
using System.Threading.Channels;
using VolturaAir.Host.Features.PhoneWebcam;

namespace VolturaAir.Host;

internal sealed class HostStatusBroadcaster : IAsyncDisposable
{
    private readonly PairingManager _pairingManager;
    private readonly IAwakeService _awakeService;
    private readonly IWorkstationLockPolicy _workstationLockPolicy;
    private readonly WebSocketTransport _transport;
    private readonly HostStatusPayloadFactory _statusFactory;
    private readonly CustomScreenService _customScreens;
    private readonly PhoneWebcamFeature? _phoneWebcam;
    private readonly CancellationTokenSource _lifetimeCancellation = new();
    private readonly CancellationToken _lifetimeToken;
    private readonly Channel<bool> _requests = Channel.CreateBounded<bool>(new BoundedChannelOptions(1)
    {
        FullMode = BoundedChannelFullMode.DropWrite,
        SingleReader = true,
        SingleWriter = false
    });
    private readonly Lock _closeTasksGate = new();
    private readonly HashSet<Task> _closeTasks = [];
    private readonly Task _worker;
    private int _disposeState;

    public HostStatusBroadcaster(
        PairingManager pairingManager,
        IAwakeService awakeService,
        IWorkstationLockPolicy workstationLockPolicy,
        WebSocketTransport transport,
        HostStatusPayloadFactory statusFactory,
        CustomScreenService customScreens,
        IAppLogWriter appLog,
        PresentationLaserPointerController presentationLaserPointer,
        IPowerPointAutomationService powerPoint,
        IPresentationBlankOverlay presentationBlankOverlay,
        PhoneWebcamFeature? phoneWebcam = null)
    {
        _pairingManager = pairingManager;
        _awakeService = awakeService;
        _workstationLockPolicy = workstationLockPolicy;
        _transport = transport;
        _statusFactory = statusFactory;
        _customScreens = customScreens;
        _phoneWebcam = phoneWebcam;
        _lifetimeToken = _lifetimeCancellation.Token;

        _pairingManager.PairingRevoked += OnPairingRevoked;
        _pairingManager.PermissionsChanged += OnStatusChanged;
        _pairingManager.DeviceProfileChanged += OnStatusChanged;
        AppPermissionSettings.Changed += OnStatusChanged;
        AppDeveloperSettings.Changed += OnStatusChanged;
        AppRemoteSettings.Changed += OnStatusChanged;
        AppLaunchSettings.Changed += OnStatusChanged;
        _customScreens.Changed += OnStatusChanged;
        AppTextDestinationSettings.Changed += OnStatusChanged;
        AppPointerSettings.Changed += OnStatusChanged;
        AppAppearanceSettings.Changed += OnStatusChanged;
        AppScreenViewSettings.SoundQualityChanged += OnStatusChanged;
        _workstationLockPolicy.Changed += OnStatusChanged;
        _awakeService.StateChanged += OnStatusChanged;
        presentationLaserPointer.StateChanged += OnStatusChanged;
        _presentationLaserPointer = presentationLaserPointer;
        powerPoint.SnapshotChanged += OnStatusChanged;
        _powerPoint = powerPoint;
        presentationBlankOverlay.StateChanged += OnStatusChanged;
        _presentationBlankOverlay = presentationBlankOverlay;
        _phoneWebcam?.StatusChanged += OnStatusChanged;
        _worker = Task.Run(() => ProcessAsync(
            _requests.Reader, _transport, _statusFactory.CreateConnectedStatus, appLog, _lifetimeToken));
    }

    private readonly PresentationLaserPointerController _presentationLaserPointer;
    private readonly IPowerPointAutomationService _powerPoint;
    private readonly IPresentationBlankOverlay _presentationBlankOverlay;

    public void Queue()
    {
        if (Volatile.Read(ref _disposeState) == 0)
        {
            _requests.Writer.TryWrite(true);
        }
    }

    public async ValueTask DisposeAsync()
    {
        if (Interlocked.Exchange(ref _disposeState, 1) != 0)
        {
            return;
        }

        _pairingManager.PairingRevoked -= OnPairingRevoked;
        _pairingManager.PermissionsChanged -= OnStatusChanged;
        _pairingManager.DeviceProfileChanged -= OnStatusChanged;
        AppPermissionSettings.Changed -= OnStatusChanged;
        AppDeveloperSettings.Changed -= OnStatusChanged;
        AppRemoteSettings.Changed -= OnStatusChanged;
        AppLaunchSettings.Changed -= OnStatusChanged;
        _customScreens.Changed -= OnStatusChanged;
        AppTextDestinationSettings.Changed -= OnStatusChanged;
        AppPointerSettings.Changed -= OnStatusChanged;
        AppAppearanceSettings.Changed -= OnStatusChanged;
        AppScreenViewSettings.SoundQualityChanged -= OnStatusChanged;
        _workstationLockPolicy.Changed -= OnStatusChanged;
        _awakeService.StateChanged -= OnStatusChanged;
        _presentationLaserPointer.StateChanged -= OnStatusChanged;
        _powerPoint.SnapshotChanged -= OnStatusChanged;
        _presentationBlankOverlay.StateChanged -= OnStatusChanged;
        _phoneWebcam?.StatusChanged -= OnStatusChanged;

        _requests.Writer.TryComplete();
        await _lifetimeCancellation.CancelAsync().ConfigureAwait(false);
        try
        {
            await _worker.ConfigureAwait(false);
            Task[] closeTasks;
            lock (_closeTasksGate)
            {
                closeTasks = [.. _closeTasks];
            }

            await Task.WhenAll(closeTasks).ConfigureAwait(false);
        }
        finally
        {
            _lifetimeCancellation.Dispose();
        }
    }

    private void OnPairingRevoked(object? sender, PairingRevokedEventArgs e)
    {
        if (Volatile.Read(ref _disposeState) != 0)
        {
            return;
        }

        if (e.ClientId is { } clientId)
        {
            _customScreens.RemoveDeviceAssignments(clientId);
        }
        else
        {
            _customScreens.RemoveAssignmentsExcept(
                [.. _pairingManager.GetDevices().Select(device => device.ClientId)]);
        }

        var sockets = _transport.TakeRevoked(e.ClientId);
        if (sockets.Length == 0)
        {
            return;
        }

        foreach (var relaySocket in sockets.OfType<RelayVirtualWebSocket>())
        {
            relaySocket.Abort();
        }

        lock (_closeTasksGate)
        {
            if (Volatile.Read(ref _disposeState) != 0)
            {
                AbortSockets(sockets);
                return;
            }

            var closeTask = CloseSocketsAsync(sockets, _lifetimeToken);
            _closeTasks.Add(closeTask);
            _ = closeTask.ContinueWith(
                completed =>
                {
                    lock (_closeTasksGate)
                    {
                        _closeTasks.Remove(completed);
                    }
                },
                CancellationToken.None,
                TaskContinuationOptions.ExecuteSynchronously,
                TaskScheduler.Default);
        }
    }

    private void OnStatusChanged(object? sender, EventArgs e)
    {
        _presentationLaserPointer.DisableIfOwnerCannotControl(
            _statusFactory.CanControlPresentations);
        Queue();
    }

    internal static async Task ProcessAsync(
        ChannelReader<bool> requests,
        WebSocketTransport transport,
        Func<string, object> createStatus,
        IAppLogWriter appLog,
        CancellationToken cancellationToken)
    {
        var gate = new Lock();
        var active = new Dictionary<WebSocket, Delivery>();
        try
        {
            while (await requests.WaitToReadAsync(cancellationToken).ConfigureAwait(false))
            {
                while (requests.TryRead(out _)) { }
                foreach (var target in transport.Snapshot())
                {
                    Delivery delivery;
                    lock (gate)
                    {
                        if (active.TryGetValue(target.Socket, out var current))
                        {
                            current.Refresh = true;
                            continue;
                        }
                        delivery = new Delivery();
                        active.Add(target.Socket, delivery);
                    }
                    // Only this reader starts sends or collects them at shutdown.
                    delivery.Work = SendLatestAsync(target, delivery);
                }
            }
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
        }
        finally
        {
            Task[] pending;
            lock (gate) pending = [.. active.Values.Select(item => item.Work)];
            await Task.WhenAll(pending).ConfigureAwait(false);
        }

        async Task SendLatestAsync((string ClientId, WebSocket Socket) target, Delivery delivery)
        {
            while (true)
            {
                try
                {
                    // Resolve the latest settings outside either gate. Revocation is
                    // checked by the transport after admission, just before writing.
                    await transport.SendAsync(target.Socket, createStatus(target.ClientId), cancellationToken)
                        .ConfigureAwait(false);
                }
                catch (Exception ex) when (ex is WebSocketException or OperationCanceledException or ObjectDisposedException)
                {
                }
                catch (Exception ex) when (ex is not OutOfMemoryException)
                {
                    appLog.Write(new AppLogEntry(
                        Event: "host_lifecycle",
                        Source: "websocket",
                        Action: "broadcast_status",
                        Outcome: "failed",
                        Detail: ex.Message));
                }

                lock (gate)
                {
                    if (!delivery.Refresh || cancellationToken.IsCancellationRequested)
                    {
                        active.Remove(target.Socket);
                        return;
                    }
                    delivery.Refresh = false;
                }
            }
        }
    }

    private sealed class Delivery
    {
        public bool Refresh { get; set; }
        public Task Work { get; set; } = Task.CompletedTask;
    }

    private static async Task CloseSocketsAsync(IEnumerable<WebSocket> sockets, CancellationToken cancellationToken)
    {
        foreach (var socket in sockets)
        {
            try
            {
                if (socket is RelayVirtualWebSocket)
                {
                    continue;
                }
                await WebSocketTransport.CloseAsync(socket, "Device disconnected", cancellationToken).ConfigureAwait(false);
            }
            catch (Exception ex) when (ex is WebSocketException or ObjectDisposedException or OperationCanceledException)
            {
            }
        }
    }

    private static void AbortSockets(IEnumerable<WebSocket> sockets)
    {
        foreach (var socket in sockets)
        {
            try
            {
                socket.Abort();
            }
            catch (ObjectDisposedException)
            {
            }
        }
    }
}
