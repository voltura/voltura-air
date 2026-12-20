using System.Runtime.InteropServices;

namespace VolturaAir.Host;

internal sealed class ScreenViewFramePacer(long timestampFrequency)
{
    private long _nextTimestamp;
    private int _framesPerSecond;
    private bool _hasDeadline;

    public uint WaitMilliseconds(long timestamp, int framesPerSecond)
    {
        if (!_hasDeadline || _framesPerSecond != framesPerSecond || timestamp >= _nextTimestamp)
            return 0;
        return (uint)Math.Clamp(Math.Ceiling((_nextTimestamp - timestamp) * 1000d / timestampFrequency), 1, 250);
    }

    public bool ShouldEncode(long timestamp, int framesPerSecond)
    {
        if (timestamp < 0 || framesPerSecond is < 1 or > 60 || timestampFrequency <= 0)
            throw new ArgumentOutOfRangeException(nameof(framesPerSecond));
        if (_framesPerSecond != framesPerSecond)
            Reset();
        _framesPerSecond = framesPerSecond;
        if (_hasDeadline && timestamp < _nextTimestamp) return false;
        long interval = Math.Max(1, (long)Math.Ceiling(timestampFrequency / (double)framesPerSecond));
        if (!_hasDeadline)
        {
            _nextTimestamp = AddIntervals(timestamp, interval, 1);
        }
        else
        {
            long elapsedIntervals = ((timestamp - _nextTimestamp) / interval) + 1;
            _nextTimestamp = AddIntervals(_nextTimestamp, interval, elapsedIntervals);
        }
        _hasDeadline = true;
        return true;
    }

    private static long AddIntervals(long timestamp, long interval, long count) =>
        count > (long.MaxValue - timestamp) / interval ? long.MaxValue : timestamp + interval * count;

    public void Reset()
    {
        _nextTimestamp = 0;
        _framesPerSecond = 0;
        _hasDeadline = false;
    }
}

// Scope the hint to the synchronous encode. Windows can decline it, in which
// case the normal encoder deadline and capture pacing still apply.
internal ref partial struct ScreenViewEncodeTimer
{
    private const uint PeriodMilliseconds = 4;
    private Func<uint, uint>? _release;

    internal static ScreenViewEncodeTimer Request() =>
        OperatingSystem.IsWindowsVersionAtLeast(10, 0, 19041)
            ? new(BeginPeriod, EndPeriod)
            : default;

    internal ScreenViewEncodeTimer(Func<uint, uint> request, Func<uint, uint> release) =>
        _release = request(PeriodMilliseconds) == 0 ? release : null;

    public void Dispose()
    {
        var release = _release;
        _release = null;
        release?.Invoke(PeriodMilliseconds);
    }

    [LibraryImport("winmm.dll", EntryPoint = "timeBeginPeriod")]
    private static partial uint BeginPeriod(uint period);

    [LibraryImport("winmm.dll", EntryPoint = "timeEndPeriod")]
    private static partial uint EndPeriod(uint period);
}
