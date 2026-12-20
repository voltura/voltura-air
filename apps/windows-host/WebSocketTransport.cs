using System.Net.WebSockets;
using System.Text.Json;

namespace VolturaAir.Host;

internal sealed class WebSocketTransport : IDisposable
{
    public const int MaxMessageBytes = 64 * 1024;
    private static readonly TimeSpan CloseTimeout = TimeSpan.FromSeconds(1);
    private static readonly TimeSpan SendTimeout = TimeSpan.FromSeconds(5);
    private readonly WebSocketConnectionRegistry _connections = new();

    public int ActiveSocketCount => _connections.ActiveSocketCount;
    public int SendGateCount => _connections.SendGateCount;

    public void Register(string clientId, WebSocket socket, bool broadcastsEnabled = true) =>
        _connections.Register(clientId, socket, broadcastsEnabled);
    public void EnableBroadcasts(WebSocket socket) => _connections.EnableBroadcasts(socket);
    public void Unregister(string clientId, WebSocket socket) => _connections.Unregister(clientId, socket);
    public void DetachFromRevocation(string clientId, WebSocket socket) => _connections.DetachFromRevocation(clientId, socket);
    public WebSocket[] TakeRevoked(string? clientId) => _connections.TakeRevoked(clientId);
    public (string ClientId, WebSocket Socket)[] Snapshot() => _connections.Snapshot();

    private static async ValueTask<(int Count, WebSocketCloseStatus? Closure)> ReadMessageAsync(
        WebSocket socket,
        ArraySegment<byte> buffer,
        WebSocketMessageType expectedType,
        CancellationToken cancellationToken)
    {
        int count = 0;
        var remaining = buffer;
        while (true)
        {
            var result = await socket.ReceiveAsync(remaining, cancellationToken).ConfigureAwait(false);
            if (result.MessageType == WebSocketMessageType.Close) return (0, WebSocketCloseStatus.NormalClosure);
            if (result.MessageType != expectedType) return (0, WebSocketCloseStatus.InvalidMessageType);
            if (result.Count > buffer.Count - count) return (0, WebSocketCloseStatus.MessageTooBig);
            count += result.Count;
            if (result.EndOfMessage) return (count, null);

            // An exact-limit message may still end with an empty continuation.
            // Read one byte to distinguish it from overflow without overwriting the payload.
            remaining = remaining.Slice(result.Count);
            if (remaining.Count == 0) remaining = new byte[1];
        }
    }

    internal static async ValueTask<ReadOnlyMemory<byte>?> ReceiveBoundedMessageAsync(
        WebSocket socket,
        byte[] buffer,
        WebSocketMessageType expectedType,
        int maximumBytes,
        CancellationToken cancellationToken)
    {
        var (count, closure) = await ReadMessageAsync(
            socket, new ArraySegment<byte>(buffer, 0, maximumBytes), expectedType, cancellationToken).ConfigureAwait(false);
        if (closure == WebSocketCloseStatus.NormalClosure) return null;
        if (closure is not null) throw new InvalidDataException();
        return buffer.AsMemory(0, count);
    }

    public static async ValueTask<JsonDocument?> ReceiveAsync(WebSocket socket, byte[] buffer, CancellationToken cancellationToken)
    {
        var (count, closure) = await ReadMessageAsync(
            socket, new ArraySegment<byte>(buffer, 0, MaxMessageBytes), WebSocketMessageType.Text, cancellationToken).ConfigureAwait(false);
        if (closure is null) return JsonDocument.Parse(buffer.AsMemory(0, count));

        string reason = closure switch
        {
            WebSocketCloseStatus.InvalidMessageType => "Text messages are required",
            WebSocketCloseStatus.MessageTooBig => "Message is too large",
            _ => "Closing"
        };
        await CloseAsync(socket, reason, closure.Value, cancellationToken).ConfigureAwait(false);
        return null;
    }

    public static Task CloseAsync(WebSocket socket, string reason, CancellationToken cancellationToken) =>
        CloseAsync(socket, reason, WebSocketCloseStatus.NormalClosure, cancellationToken);

    public static async Task CloseAsync(
        WebSocket socket,
        string reason,
        WebSocketCloseStatus status,
        CancellationToken cancellationToken)
    {
        if (socket.State is not (WebSocketState.Open or WebSocketState.CloseReceived))
        {
            return;
        }

        try
        {
            using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
            timeout.CancelAfter(CloseTimeout);
            await socket.CloseAsync(status, reason, timeout.Token);
        }
        catch (Exception ex) when (ex is WebSocketException or ObjectDisposedException or OperationCanceledException)
        {
        }
    }

    public async Task SendAsync(WebSocket socket, object payload, CancellationToken cancellationToken)
    {
        _ = await TrySendAsync(socket, payload, cancellationToken).ConfigureAwait(false);
    }

    public Task<bool> TrySendAsync(WebSocket socket, object payload, CancellationToken cancellationToken) =>
        _connections.TrySendAsync(
            socket,
            () => SendDirectAsync(socket, payload, cancellationToken),
            cancellationToken);

    public Task<bool> TrySendAsync(WebSocket socket, Func<object> preparePayload, CancellationToken cancellationToken) =>
        _connections.TrySendAsync(
            socket,
            () => SendDirectAsync(socket, preparePayload(), cancellationToken),
            cancellationToken);

    public static Task SendUnauthenticatedAsync(WebSocket socket, object payload, CancellationToken cancellationToken) =>
        SendDirectAsync(socket, payload, cancellationToken);

    public void AbortAll()
    {
        foreach (var socket in _connections.TakeAll())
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

    public void Dispose() => _connections.Dispose();

    private static async Task SendDirectAsync(WebSocket socket, object payload, CancellationToken cancellationToken)
    {
        var bytes = JsonSerializer.SerializeToUtf8Bytes(payload, JsonOptions.Wire);
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        timeout.CancelAfter(SendTimeout);
        await socket.SendAsync(bytes.AsMemory(), WebSocketMessageType.Text, true, timeout.Token);
    }
}
