using SharpGen.Runtime;
using Vortice.MediaFoundation;

namespace VolturaAir.Host;

// One reader and one timer per transform. Only a blocked event read may be
// interrupted. Never shut down the encoder while submitting or consuming a sample.
internal sealed class ScreenViewEncoderEventReader : IDisposable
{
    private static readonly TimeSpan FrameLimit = TimeSpan.FromSeconds(2);
    private readonly Lock _gate = new();
    private readonly Func<int, IMFMediaEvent> _read;
    private readonly Action _interrupt;
    private readonly TimeProvider _clock;
    private readonly ITimer _timer;
    private long? _blockedFrame;
    private volatile bool _interrupted;

    internal ScreenViewEncoderEventReader(Func<int, IMFMediaEvent> read, Action interrupt, TimeProvider? clock = null)
    {
        _read = read;
        _interrupt = interrupt;
        _clock = clock ?? TimeProvider.System;
        _timer = _clock.CreateTimer(OnDeadline, null, Timeout.InfiniteTimeSpan, Timeout.InfiniteTimeSpan);
    }

    internal bool Interrupted => _interrupted;

    internal MediaEventTypes Read(long frameStart)
    {
        lock (_gate)
        {
            TimeSpan remaining = FrameLimit - _clock.GetElapsedTime(frameStart);
            if (_interrupted || remaining <= TimeSpan.Zero) throw Stalled();
            _blockedFrame = frameStart;
            _timer.Change(remaining, Timeout.InfiniteTimeSpan);
        }

        MediaEventTypes type;
        try
        {
            using IMFMediaEvent mediaEvent = _read(0);
            mediaEvent.Status.CheckError();
            type = mediaEvent.EventType;
        }
        catch (SharpGenException ex) when (_interrupted)
        {
            throw Stalled(ex);
        }
        finally
        {
            lock (_gate)
            {
                _blockedFrame = null;
                _timer.Change(Timeout.InfiniteTimeSpan, Timeout.InfiniteTimeSpan);
            }
        }
        if (_interrupted) throw Stalled();
        return type;
    }

    internal bool DiscardPendingEvents()
    {
        // A flush invalidates queued input requests. No fresh request can arrive
        // before StartOfStream. Bound the work even for a misbehaving transform.
        const int noWait = 1;
        for (int i = 0; i < 32; i++)
        {
            try
            {
                using IMFMediaEvent pending = _read(noWait);
                pending.Status.CheckError();
            }
            catch (SharpGenException ex) when (ex.ResultCode == Vortice.MediaFoundation.ResultCode.NoEventsAvailable)
            {
                return true;
            }
        }
        return false;
    }

    private void OnDeadline(object? state)
    {
        lock (_gate)
        {
            // A callback queued before disarming may run during a later frame.
            if (_blockedFrame is not long start || _interrupted) return;
            TimeSpan remaining = FrameLimit - _clock.GetElapsedTime(start);
            if (remaining > TimeSpan.Zero)
            {
                _timer.Change(TimeSpan.FromMilliseconds(Math.Ceiling(remaining.TotalMilliseconds)), Timeout.InfiniteTimeSpan);
                return;
            }
            _interrupted = true;
            _interrupt();
        }
    }

    private static ScreenViewCaptureException Stalled(Exception? cause = null) =>
        new("encoder-failed", "The Windows H.264 encoder stopped responding.", cause) { CanRetryCapture = true };

    public void Dispose()
    {
        lock (_gate)
        {
            _blockedFrame = null;
            _timer.Dispose();
        }
    }
}
