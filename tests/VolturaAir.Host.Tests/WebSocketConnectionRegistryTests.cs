using System.Threading.Channels;
using VolturaAir.Host;

namespace VolturaAir.Host.Tests;

public sealed class WebSocketConnectionRegistryTests
{
    [Fact]
    public async Task StatusBroadcastSkipsRevokedWaiterAndDoesNotHoldUpTheNextDevice()
    {
        using var transport = new WebSocketTransport();
        var blocked = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var healthyReceived = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        int slowWrites = 0;
        using var slow = new RelayVirtualWebSocket(Guid.NewGuid(), "route", (_, token) =>
        {
            Interlocked.Increment(ref slowWrites);
            return blocked.Task.WaitAsync(token);
        });
        using var healthy = new RelayVirtualWebSocket(Guid.NewGuid(), "route", (_, _) =>
        {
            healthyReceived.SetResult();
            return Task.CompletedTask;
        });
        transport.Register("slow", slow);
        transport.Register("healthy", healthy);
        var pendingSend = transport.TrySendAsync(slow, new { type = "health.pong" }, CancellationToken.None);
        var requests = Channel.CreateBounded<bool>(1);
        var broadcast = HostStatusBroadcaster.ProcessAsync(
            requests.Reader, transport, _ => new { type = "status" }, NullAppLog.Instance, CancellationToken.None);
        Assert.True(requests.Writer.TryWrite(true));
        requests.Writer.Complete();
        try
        {
            await healthyReceived.Task.WaitAsync(TimeSpan.FromSeconds(2));
            Assert.False(pendingSend.IsCompleted);
            Assert.Same(slow, Assert.Single(transport.TakeRevoked("slow")));
        }
        finally
        {
            blocked.TrySetResult();
            await Task.WhenAll(pendingSend, broadcast).WaitAsync(TimeSpan.FromSeconds(2));
        }
        Assert.Equal(1, Volatile.Read(ref slowWrites));
    }

    [Fact]
    public async Task StatusChangesReachHealthyDevicesWhileOneSendIsStalledAndCoalesceForTheSlowDevice()
    {
        using var transport = new WebSocketTransport();
        var blocked = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var updates = Channel.CreateBounded<int>(1);
        var slowUpdates = new List<int>();
        using var slow = new RelayVirtualWebSocket(Guid.NewGuid(), "route", (envelope, token) =>
        {
            slowUpdates.Add(System.Text.Json.JsonSerializer.Deserialize<int>(envelope.Payload));
            return blocked.Task.WaitAsync(token);
        });
        using var healthy = new RelayVirtualWebSocket(Guid.NewGuid(), "route", (envelope, _) =>
        {
            updates.Writer.TryWrite(System.Text.Json.JsonSerializer.Deserialize<int>(envelope.Payload));
            return Task.CompletedTask;
        });
        transport.Register("slow", slow);
        transport.Register("healthy", healthy);
        var requests = Channel.CreateBounded<bool>(1);
        int revision = 0;
        var worker = HostStatusBroadcaster.ProcessAsync(
            requests.Reader, transport, _ => Volatile.Read(ref revision), NullAppLog.Instance, CancellationToken.None);
        try
        {
            for (int i = 1; i <= 8; i++)
            {
                Volatile.Write(ref revision, i);
                Assert.True(requests.Writer.TryWrite(true));
                Assert.Equal(i, await updates.Reader.ReadAsync().AsTask().WaitAsync(TimeSpan.FromSeconds(2)));
            }
        }
        finally
        {
            requests.Writer.Complete();
            blocked.TrySetResult();
            await worker.WaitAsync(TimeSpan.FromSeconds(2));
        }
        Assert.Equal([1, 8], slowUpdates);
    }

    [Fact]
    public async Task PendingPairAcceptanceIsRevocableButExcludedFromBroadcasts()
    {
        using var registry = new WebSocketConnectionRegistry();
        using var socket = new ClientWebSocket();
        registry.Register("client", socket, broadcastsEnabled: false);
        Assert.Equal(1, registry.ActiveSocketCount);
        Assert.Empty(registry.Snapshot());

        Assert.True(await registry.TrySendAsync(socket, () =>
        {
            // A status update racing the initial acceptance must not see this socket.
            Assert.Empty(registry.Snapshot());
            return Task.CompletedTask;
        }, CancellationToken.None));
        registry.EnableBroadcasts(socket);
        Assert.Same(socket, Assert.Single(registry.Snapshot()).Socket);
        registry.Unregister("client", socket);
        Assert.Empty(registry.Snapshot());
        Assert.Equal(0, registry.SendGateCount);
    }

    [Fact]
    public void RevokedPendingSocketCannotBeMadeVisibleByLateAcceptance()
    {
        using var registry = new WebSocketConnectionRegistry();
        using var socket = new ClientWebSocket();
        registry.Register("client", socket, broadcastsEnabled: false);
        Assert.Same(socket, Assert.Single(registry.TakeRevoked("client")));
        registry.EnableBroadcasts(socket);
        Assert.Empty(registry.Snapshot());
        Assert.Equal(0, registry.ActiveSocketCount);
        Assert.Equal(0, registry.SendGateCount);
    }

    [Fact]
    public async Task FailedAcceptanceNeverEnablesBroadcastsAndCanBeRemoved()
    {
        using var registry = new WebSocketConnectionRegistry();
        using var socket = new ClientWebSocket();
        registry.Register("client", socket, broadcastsEnabled: false);
        await Assert.ThrowsAsync<WebSocketException>(() => registry.TrySendAsync(
            socket, () => throw new WebSocketException(), CancellationToken.None));
        Assert.Empty(registry.Snapshot());
        registry.Unregister("client", socket);
        Assert.Equal(0, registry.ActiveSocketCount);
        Assert.Equal(0, registry.SendGateCount);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task RetirementLetsTheActiveWriteFinishAndRejectsQueuedWrites(bool revoke)
    {
        using var registry = new WebSocketConnectionRegistry();
        using var socket = new ClientWebSocket();
        var sendStarted = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var releaseSend = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        registry.Register("client", socket);

        var sendTask = registry.TrySendAsync(
            socket,
            async () =>
            {
                sendStarted.SetResult();
                await releaseSend.Task;
            },
            CancellationToken.None);

        await sendStarted.Task.WaitAsync(TimeSpan.FromSeconds(3));
        var queuedWriteStarted = false;
        var queued = registry.TrySendAsync(socket, () =>
        {
            queuedWriteStarted = true;
            return Task.CompletedTask;
        }, CancellationToken.None);
        if (revoke) Assert.Same(socket, Assert.Single(registry.TakeRevoked("client")));
        else registry.Unregister("client", socket);
        releaseSend.SetResult();
        Assert.True(await sendTask.WaitAsync(TimeSpan.FromSeconds(3)));
        Assert.False(await queued.WaitAsync(TimeSpan.FromSeconds(3)));
        Assert.False(queuedWriteStarted);

        Assert.Equal(0, registry.ActiveSocketCount);
        Assert.Equal(0, registry.SendGateCount);
    }

    [Fact]
    public void RepeatedRegistrationAndRemovalLeavesNoRegistryState()
    {
        using var registry = new WebSocketConnectionRegistry();
        using var socket = new ClientWebSocket();

        for (var iteration = 0; iteration < 100; iteration += 1)
        {
            registry.Register("client", socket);
            registry.Unregister("client", socket);
        }

        Assert.Equal(0, registry.ActiveSocketCount);
        Assert.Equal(0, registry.SendGateCount);
    }

    [Fact]
    public async Task SendAfterUnregisterIsRejectedWithoutUsingSocket()
    {
        using var registry = new WebSocketConnectionRegistry();
        using var socket = new ClientWebSocket();
        var sendCalled = false;
        registry.Register("client", socket);
        registry.Unregister("client", socket);

        var sent = await registry.TrySendAsync(
            socket,
            () =>
            {
                sendCalled = true;
                return Task.CompletedTask;
            },
            CancellationToken.None);

        Assert.False(sent);
        Assert.False(sendCalled);
    }

    [Fact]
    public void DuplicateSocketRegistrationIsRejectedWithoutChangingRegistryState()
    {
        using var registry = new WebSocketConnectionRegistry();
        using var socket = new ClientWebSocket();
        registry.Register("client", socket);

        Assert.Throws<InvalidOperationException>(() => registry.Register("client", socket));

        Assert.Equal(1, registry.ActiveSocketCount);
        Assert.Equal(1, registry.SendGateCount);
    }
}
