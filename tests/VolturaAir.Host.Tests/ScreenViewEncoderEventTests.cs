using SharpGen.Runtime;
using Vortice.MediaFoundation;
using static Vortice.MediaFoundation.MediaFactory;

namespace VolturaAir.Host.Tests;

public sealed class ScreenViewEncoderEventTests : IsolatedHostSettingsTest
{
    [Fact]
    public async Task SilentWindowsQueueIsReleasedAndTriggersCaptureRecovery()
    {
        MFStartup(true).CheckError();
        try
        {
            using var queue = MFCreateEventQueue();
            using var reader = new ScreenViewEncoderEventReader(queue.GetEvent, queue.Shutdown);
            var pending = Task.Run(() => reader.Read(TimeProvider.System.GetTimestamp()));
            try
            {
                var failure = await Assert.ThrowsAsync<ScreenViewCaptureException>(
                    () => pending.WaitAsync(TimeSpan.FromSeconds(8)));
                Assert.Equal("encoder-failed", failure.Code);
                Assert.IsType<SharpGenException>(failure.InnerException);
                Assert.True(failure.CanRetryCapture);
                Assert.True(reader.Interrupted);
            }
            finally
            {
                if (!reader.Interrupted) queue.Shutdown();
                await ((Task)pending).ConfigureAwait(ConfigureAwaitOptions.SuppressThrowing | ConfigureAwaitOptions.ContinueOnCapturedContext);
            }
        }
        finally { MFShutdown(); }
    }

    [Fact]
    public void DelayedTimeoutCannotInterruptAnIdleEncoderOrItsNextFrame()
    {
        MFStartup(true).CheckError();
        try
        {
            var clock = new EventClock();
            int shutdowns = 0;
            using var reader = new ScreenViewEncoderEventReader(_ =>
            {
                clock.Fire();
                return MFCreateMediaEvent((int)MediaEventTypes.TransformNeedInput, Guid.Empty, Result.Ok, null);
            }, () => shutdowns++, clock);
            Assert.Equal(MediaEventTypes.TransformNeedInput, reader.Read(clock.GetTimestamp()));
            clock.Advance(TimeSpan.FromMinutes(1));
            clock.Fire();
            Assert.Equal(MediaEventTypes.TransformNeedInput, reader.Read(clock.GetTimestamp()));
            Assert.False(reader.Interrupted);
            Assert.Equal(0, shutdowns);
        }
        finally { MFShutdown(); }
    }

    [Fact]
    public void RepeatedEventsCannotExtendTheDeadlineOfOneFrame()
    {
        var clock = new EventClock();
        int reads = 0;
        using var reader = new ScreenViewEncoderEventReader(
            _ => { reads++; throw new InvalidOperationException(); }, () => Assert.Fail("No blocked read"), clock);
        long started = clock.GetTimestamp();
        clock.Advance(TimeSpan.FromSeconds(2));
        Assert.True(Assert.Throws<ScreenViewCaptureException>(() => reader.Read(started)).CanRetryCapture);
        Assert.Equal(0, reads);
        Assert.False(reader.Interrupted);
    }

    [Theory]
    [InlineData(0, true)]
    [InlineData(3, true)]
    [InlineData(1000, false)]
    public void FlushedTransformDiscardsOnlyQueuedEventsWithoutWaiting(int pending, bool emptied)
    {
        MFStartup(true).CheckError();
        try
        {
            using var queue = MFCreateEventQueue();
            try
            {
                int reads = 0;
                using var reader = new ScreenViewEncoderEventReader(flags =>
                {
                    Assert.Equal(1, flags);
                    return ++reads > pending ? queue.GetEvent(flags)
                        : MFCreateMediaEvent((int)MediaEventTypes.TransformNeedInput, Guid.Empty, Result.Ok, null);
                }, () => Assert.Fail("Draining must never need the blocking watchdog."));
                Assert.Equal(emptied, reader.DiscardPendingEvents());
                Assert.Equal(Math.Min(pending + 1, 32), reads);
            }
            finally { queue.Shutdown(); }
        }
        finally { MFShutdown(); }
    }

    [Fact]
    public void DrainingAnInvalidatedQueueIsNotMistakenForAnEmptyQueue()
    {
        MFStartup(true).CheckError();
        try
        {
            using var queue = MFCreateEventQueue();
            queue.Shutdown();
            using var reader = new ScreenViewEncoderEventReader(queue.GetEvent, queue.Shutdown);
            Assert.Throws<SharpGenException>(() => reader.DiscardPendingEvents());
        }
        finally { MFShutdown(); }
    }

    private sealed class EventClock : TimeProvider, ITimer
    {
        private TimerCallback? _callback;
        private long _time;
        public override long TimestampFrequency => TimeSpan.TicksPerSecond;
        public override long GetTimestamp() => _time;
        public void Advance(TimeSpan by) => _time += by.Ticks;
        public void Fire() => _callback!(null);
        public override ITimer CreateTimer(TimerCallback callback, object? state, TimeSpan dueTime, TimeSpan period)
        {
            _callback = callback;
            return this;
        }
        public bool Change(TimeSpan dueTime, TimeSpan period) => true;
        public void Dispose() => _callback = null;
        public ValueTask DisposeAsync() { Dispose(); return ValueTask.CompletedTask; }
    }
}
