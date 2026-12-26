using System.Runtime.InteropServices;

namespace VolturaAir.Host;

// One instance per peer. The peer owns the TLS bridges and keeps the native
// callback alive until rtcDeletePeerConnection has drained its callbacks.
internal sealed class CloudIceTransport : IDisposable
{
    private CloudTurnLease? _lease;
    private readonly List<ITurnTlsBridge>? _bridges;
    private readonly bool _parallel;
    private readonly LibDataChannelNative.CandidateCallback? _candidate;
    private readonly Task? _bridgesFinished;
    private string? _directSnapshot;
    internal IReadOnlyList<string> Servers { get; }
    internal bool AllowsDirect => _candidate is not null;
    internal bool HasTurn { get; }
    internal LateRelayCandidate? LateCandidate { get; }

    internal CloudIceTransport(IReadOnlyList<string> uris, bool relayOnly, string? discoveryUri,
        Func<TurnTlsEndpoint, ITurnTlsBridge> create, List<ITurnTlsBridge> bridges,
        TaskCompletionSource<string> offer, Action<bool> complete, LateRelayCandidate? lateCandidate)
    {
        if (!relayOnly && discoveryUri is null)
        {
            Servers = uris;
            return;
        }

        Servers = TurnTlsIceServerMapper.Map(uris, endpoint =>
        {
            var bridge = create(endpoint);
            bridges.Add(bridge);
            return bridge.LocalIceServerUri;
        }, relayOnly ? null : discoveryUri);
        HasTurn = bridges.Count > 0;
        if (relayOnly) return;
        _parallel = uris.Count > 0;
        _bridges = bridges;
        LateCandidate = HasTurn ? lateCandidate : null;
        _bridgesFinished = Task.WhenAll(bridges.Select(bridge => bridge.Completion));

        // Never hold a usable TURN offer behind a blocked optional STUN lookup.
        // In the absence of TURN, a reflexive path is also sufficient. Normal
        // gathering completion still handles host-only and failed discovery.
        _candidate = (_, candidate, _, _) =>
        {
            if (candidate == 0) return;
            try
            {
                var line = Marshal.PtrToStringUTF8(candidate);
                if (line is null) return;
                if (line.Contains(" typ relay", StringComparison.Ordinal)) LateCandidate?.Gathered(line);
                if (offer.Task.IsCompleted) return;
                if (line.Contains(" typ relay", StringComparison.Ordinal) ||
                    line.Contains(" typ host", StringComparison.Ordinal) ||
                    line.Contains(" typ srflx", StringComparison.Ordinal))
                    complete(false);
            }
            catch (Exception exception) when (exception is not OutOfMemoryException)
            {
                offer.TrySetException(exception);
            }
        };
    }

    internal int Listen(int peer, DateTimeOffset? expiresAt, Action stop)
    {
        if (_candidate is null) return 0;
        if (_parallel && expiresAt is { } deadline)
            _lease = new CloudTurnLease(deadline, () => CloudTurnLease.DirectPair(peer), ReleaseBridges, stop, TimeProvider.System);
        return LibDataChannelNative.rtcSetLocalCandidateCallback(peer, _candidate);
    }

    internal bool AllowsSend => _lease?.AllowsSend() != false;

    private void ReleaseBridges()
    {
        if (_bridges is null) return;
        foreach (var bridge in _bridges) bridge.Dispose();
        _bridges.Clear();
    }

    public void Dispose()
    {
        _lease?.Dispose();
        LateCandidate?.Retire();
    }

    // Gathering can add another candidate between a size query and a copy.
    // Read one bounded, terminated snapshot while the native callback owns the peer.
    internal static string? ReadDescription(int peer)
    {
        const int Capacity = ScreenViewProtocol.MaxSdpLength + 1;
        nint buffer = Marshal.AllocHGlobal(Capacity);
        try
        {
            int copied = LibDataChannelNative.rtcGetLocalDescription(peer, buffer, Capacity);
            if (copied is <= 1 or > Capacity || Marshal.ReadByte(buffer, copied - 1) != 0) return null;
            string? sdp = Marshal.PtrToStringUTF8(buffer, copied - 1);
            return string.IsNullOrWhiteSpace(sdp) ? null : sdp;
        }
        finally
        {
            Marshal.FreeHGlobal(buffer);
        }
    }

    internal void Publish(TaskCompletionSource<string> offer, string sdp, bool final)
    {
        if (final || sdp.Contains(" typ relay", StringComparison.Ordinal) ||
            !HasTurn && sdp.Contains(" typ srflx", StringComparison.Ordinal))
        {
            offer.TrySetResult(sdp);
            return;
        }
        if (sdp.Contains(" typ host", StringComparison.Ordinal) || sdp.Contains(" typ srflx", StringComparison.Ordinal))
            Volatile.Write(ref _directSnapshot, sdp);
    }

    internal async Task<string> WaitAsync(TaskCompletionSource<string> offer, CancellationToken token)
    {
        if (_bridgesFinished is null) return await offer.Task.WaitAsync(token).ConfigureAwait(false);
        // Never access a native handle from an asynchronous continuation.
        // Only a validated snapshot captured while the callback owned it can win.
        using var lifetime = CancellationTokenSource.CreateLinkedTokenSource(token);
        try
        {
            Task discovery = Task.Delay(LateCandidate is null ? 750 : 250, lifetime.Token);
            if (LateCandidate is null && HasTurn)
            {
                Task timeout = Task.Delay(TimeSpan.FromSeconds(8), lifetime.Token);
                await Task.WhenAny(offer.Task, Task.WhenAll(discovery, _bridgesFinished), timeout).ConfigureAwait(false);
            }
            else
            {
                await Task.WhenAny(offer.Task, discovery).ConfigureAwait(false);
            }
            token.ThrowIfCancellationRequested();
            if (!offer.Task.IsCompleted && Volatile.Read(ref _directSnapshot) is { } direct)
                offer.TrySetResult(direct);
            return await offer.Task.WaitAsync(token).ConfigureAwait(false);
        }
        finally
        {
            await lifetime.CancelAsync().ConfigureAwait(false);
            Volatile.Write(ref _directSnapshot, null);
        }
    }

    internal bool Accepts(string sdp) => !AllowsDirect || RelayIceCandidateUpdates.ReadInitial(
        sdp.Split('\n', StringSplitOptions.TrimEntries | StringSplitOptions.RemoveEmptyEntries),
        _parallel ? CloudMediaMode.Parallel : CloudMediaMode.Direct, out _, out _);
}
