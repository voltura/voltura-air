namespace VolturaAir.Host.Features.PhoneWebcam;

// Serialized by the video packet lock. Rates are in bits/s and times in milliseconds.
internal sealed class PhoneWebcamReceiveRate
{
    internal const int DirectMaximumBitrate = 12_000_000;
    private const int MinimumRate = 300_000;
    private const int Window = 400;
    private readonly int _ceiling;
    private ushort? _next;
    private long _start;
    private int _expected;
    private int _received;
    private long _bytes;
    private bool _damage;
    private int _limit;
    private long _lastCut;
    private long _probeAt;
    private long _lastProbe;

    internal PhoneWebcamReceiveRate(int ceiling)
    {
        _limit = _ceiling = ceiling;
    }

    internal int Observe(ushort sequence, int bytes, bool damaged, long now)
    {
        int gap = RtpPacket.SequenceOffset(sequence, _next);
        if (!_next.HasValue || now - _start > Window * 2 || gap > 4096 || (gap < 0 && !RtpPacket.IsLate(gap)))
        {
            Reset(now);
            gap = 0;
        }
        // Count packets over a whole window so a late fragment can close a gap.
        if (gap >= 0)
        {
            _expected += gap + 1;
            _next = unchecked((ushort)(sequence + 1));
        }
        _received++;
        _bytes += bytes;
        _damage |= damaged;
        long elapsed = now - _start;
        if (elapsed < Window) return 0;

        int missing = _expected - _received;
        bool congested = _damage && missing >= 3 && missing * 20 >= _expected;
        bool clean = !_damage && missing <= 0;
        long delivered = _bytes * 8000 / elapsed;
        Reset(now);

        int prior = _limit;
        if (congested && (_lastCut == 0 || now - _lastCut >= 1000))
        {
            // Reserve room for audio, headers and the recovery picture.
            _limit = (int)Math.Max(MinimumRate, Math.Min(_limit, delivered) * 17 / 20);
            _lastCut = now;
            _probeAt = now + (_lastProbe != 0 && now - _lastProbe < 4000 ? 14000 : 4000);
        }
        else if (_limit < _ceiling)
        {
            if (!clean) _probeAt = Math.Max(_probeAt, now + 4000);
            if (now >= _probeAt && delivered >= _limit / 2)
            {
                _limit = Math.Min(_ceiling, _limit + _limit / (now - _lastProbe > 3000 ? 8 : 4));
                _lastProbe = now;
                _probeAt = now + 1600;
            }
        }
        return prior != _limit ? _limit : 0;
    }

    private void Reset(long now)
    {
        _start = now;
        _expected = _received = 0;
        _bytes = 0;
        _damage = false;
    }
}
