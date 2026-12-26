namespace VolturaAir.Host;

// A negotiated direct path can outlive the TURN grant. Retire the TLS
// allocations at expiry even if the browser is asleep. After that point
// only a positively identified direct pair may carry the existing session.
internal sealed class CloudTurnLease : IDisposable
{
    private readonly Lock _gate = new();
    private readonly Func<bool> _isDirect;
    private readonly Action _retireBridges;
    private readonly Action _stop;
    private readonly ITimer _expiry;
    private readonly TimeProvider _clock;
    private readonly long _started;
    private readonly TimeSpan _remaining;
    private bool _expired;
    private bool _disposed;

    internal CloudTurnLease(DateTimeOffset expiresAt, Func<bool> isDirect, Action retireBridges, Action stop, TimeProvider clock)
    {
        _isDirect = isDirect;
        _retireBridges = retireBridges;
        _stop = stop;
        _clock = clock;
        _started = clock.GetTimestamp();
        _remaining = expiresAt - clock.GetUtcNow();
        _expiry = clock.CreateTimer(Check, null, Timeout.InfiniteTimeSpan, Timeout.InfiniteTimeSpan);
        _expiry.Change(_remaining > TimeSpan.Zero ? _remaining : TimeSpan.Zero, Timeout.InfiniteTimeSpan);
    }

    internal bool AllowsSend()
    {
        if (_clock.GetElapsedTime(_started) < _remaining) return true;
        lock (_gate) return !_disposed && _isDirect();
    }

    private void Check(object? state)
    {
        lock (_gate)
        {
            if (_disposed) return;
            if (!_expired)
            {
                _retireBridges();
                _expired = true;
            }
            if (_isDirect())
            {
                _expiry.Change(TimeSpan.FromSeconds(1), Timeout.InfiniteTimeSpan);
                return;
            }
        }
        // Stopping may synchronously dispose the peer. Never hold the native
        // lifetime lock during callbacks into a feature.
        _stop();
    }

    public void Dispose()
    {
        lock (_gate)
        {
            _disposed = true;
            _expiry.Dispose();
        }
    }

    internal static bool DirectPair(int peer)
    {
        Span<byte> local = stackalloc byte[1024];
        Span<byte> remote = stackalloc byte[1024];
        return LibDataChannelNative.rtcGetSelectedCandidatePair(peer, local, local.Length, remote, remote.Length) >= 0 &&
            IsDirect(local) && IsDirect(remote);
    }

    internal static bool IsDirect(ReadOnlySpan<byte> candidate)
    {
        int end = candidate.IndexOf((byte)0);
        if (end < 0) return false;
        candidate = candidate[..end];
        int index = candidate.IndexOf(" typ "u8);
        if (index < 0) return false;
        var type = candidate[(index + 5)..];
        int space = type.IndexOf((byte)' ');
        if (space >= 0) type = type[..space];
        return type.SequenceEqual("host"u8) || type.SequenceEqual("srflx"u8) || type.SequenceEqual("prflx"u8);
    }
}
