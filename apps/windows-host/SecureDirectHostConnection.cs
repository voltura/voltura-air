using System.Net;
using System.Net.Http;
using System.Net.WebSockets;
using System.Text.Json;

namespace VolturaAir.Host;

internal sealed class SecureDirectHostConnection : IAsyncDisposable
{
    private static readonly TimeSpan[] RetryDelays =
    [
        TimeSpan.FromSeconds(1), TimeSpan.FromSeconds(2), TimeSpan.FromSeconds(5),
        TimeSpan.FromSeconds(15), TimeSpan.FromSeconds(30)
    ];
    private readonly RelayEndpointDescriptor _endpoint;
    private readonly RelayRoutingIdentity _identity;
    private readonly SecureDirectSessions _sessions;
    private readonly SemaphoreSlim _sendGate = new(1, 1);
    private readonly CancellationTokenSource _shutdown = new();
    private readonly Func<Uri, CancellationToken, Task<WebSocket>> _connectSocket;
    private volatile WebSocket? _socket;
    private Task? _runTask;
    private int _disposeState;

    internal SecureDirectHostConnection(
        RelayEndpointDescriptor endpoint,
        RelayRoutingIdentity identity,
        IPAddress bindAddress,
        Func<WebSocket, string, Action, CancellationToken, Task> handleSession,
        IAppLogWriter log,
        Func<Uri, CancellationToken, Task<WebSocket>>? connectSocket = null)
    {
        _endpoint = endpoint;
        _connectSocket = connectSocket ?? RelayHostConnection.ConnectSocketAsync;
        _identity = identity;
        _sessions = new SecureDirectSessions(
            bindAddress,
            handleSession,
            SendEnvelopeAsync,
            () => log.Write(new AppLogEntry("secure_direct", "windows_host", Action: "device_session_failed", Outcome: "failed", Code: "handler")),
            QueueDeviceAuthenticated);
    }

    internal string RouteId => _identity.RouteId;
    internal void Start() => _runTask ??= RunAsync(_shutdown.Token);

    private async Task RunAsync(CancellationToken cancellationToken)
    {
        int attempt = 0;
        while (!cancellationToken.IsCancellationRequested)
        {
            WebSocket? socket = null;
            try
            {
                socket = await RelayHostConnection.ConnectAsync(_connectSocket, CreateHostUri(), cancellationToken).ConfigureAwait(false);
                await RelayHostConnection.AuthenticateAsync(socket, _identity, 4096, cancellationToken).ConfigureAwait(false);
                // Only an authenticated socket may receive session writes.
                _socket = socket;
                attempt = 0;
                await ReceiveLoopAsync(socket, cancellationToken).ConfigureAwait(false);
            }
            catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested) { break; }
            catch (ObjectDisposedException) when (cancellationToken.IsCancellationRequested) { break; }
            catch (Exception exception) when (exception is WebSocketException or HttpRequestException or JsonException or InvalidDataException or IOException or OperationCanceledException or InvalidOperationException)
            {
                // Transport failures and invalid replies retire this socket and enter the retry delay.
            }
            finally
            {
                _socket = null;
                socket?.Dispose();
                _sessions.CancelPendingSignaling();
            }
            try { await Task.Delay(RetryDelays[Math.Min(attempt++, RetryDelays.Length - 1)], cancellationToken).ConfigureAwait(false); }
            catch (OperationCanceledException) { break; }
        }
    }

    private async Task ReceiveLoopAsync(WebSocket socket, CancellationToken cancellationToken)
    {
        var buffer = new byte[RelayEnvelope.MaximumEncodedBytes];
        while (socket.State == WebSocketState.Open)
        {
            var envelope = await RelayHostConnection.ReceiveRelayEnvelopeAsync(socket, buffer, cancellationToken).ConfigureAwait(false);
            if (envelope is null) return;
            if (envelope.Kind == RelayEnvelopeKind.Connected)
            {
                if (!_sessions.TryStart(envelope.SessionId, envelope.Payload, cancellationToken))
                    await SendEnvelopeAsync(new RelayEnvelope(RelayEnvelopeKind.CloseDevice, envelope.SessionId, []), cancellationToken).ConfigureAwait(false);
            }
            else if (envelope.Kind == RelayEnvelopeKind.Text)
            {
                if (!_sessions.TryApplyAnswer(envelope.SessionId, envelope.Payload))
                    await SendEnvelopeAsync(new RelayEnvelope(RelayEnvelopeKind.CloseDevice, envelope.SessionId, []), cancellationToken).ConfigureAwait(false);
            }
            else if (envelope.Kind == RelayEnvelopeKind.Disconnected) _sessions.DisconnectSignaling(envelope.SessionId);
            else throw new InvalidDataException("Secure Direct received an envelope in the wrong direction.");
        }
    }

    private async Task SendEnvelopeAsync(RelayEnvelope envelope, CancellationToken cancellationToken)
    {
        var socket = _socket;
        if (socket?.State != WebSocketState.Open) throw new WebSocketException(WebSocketError.ConnectionClosedPrematurely);
        await _sendGate.WaitAsync(cancellationToken).ConfigureAwait(false);
        try
        {
            cancellationToken.ThrowIfCancellationRequested();
            if (!ReferenceEquals(socket, _socket) || socket.State != WebSocketState.Open)
                throw new WebSocketException(WebSocketError.ConnectionClosedPrematurely);
            // Once admitted, the shared write must outlive a departing device.
            try { await RelayHostConnection.SendEnvelopeCoreAsync(socket, envelope, _shutdown.Token).ConfigureAwait(false); }
            catch (Exception exception) when (exception is OperationCanceledException or WebSocketException or ObjectDisposedException)
            {
                socket.Abort();
                throw;
            }
        }
        finally { _sendGate.Release(); }
    }

    private void QueueDeviceAuthenticated(Guid sessionId)
    {
        _ = SendDeviceAuthenticatedAsync(sessionId, _shutdown.Token);
    }

    private async Task SendDeviceAuthenticatedAsync(Guid sessionId, CancellationToken cancellationToken)
    {
        try
        {
            await SendEnvelopeAsync(new RelayEnvelope(RelayEnvelopeKind.Authenticated, sessionId, []), cancellationToken).ConfigureAwait(false);
        }
        catch (Exception exception) when (exception is WebSocketException or ObjectDisposedException or OperationCanceledException)
        {
        }
    }

    private Uri CreateHostUri() => new UriBuilder(_endpoint.WebSocketBase)
    {
        Path = $"{_endpoint.WebSocketBase.AbsolutePath.TrimEnd('/')}/v1/secure/host/{_identity.RouteId}"
    }.Uri;

    public async ValueTask DisposeAsync()
    {
        if (Interlocked.Exchange(ref _disposeState, 1) != 0) return;
        await _shutdown.CancelAsync().ConfigureAwait(false);
        _socket?.Abort();
        if (_runTask is not null)
        {
            try { await _runTask.ConfigureAwait(false); }
            catch (OperationCanceledException) { }
        }
        await _sessions.CloseAndDrainAsync().ConfigureAwait(false);
        _sendGate.Dispose();
        _shutdown.Dispose();
        _identity.Dispose();
    }
}
