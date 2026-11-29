using VolturaAir.Host.Features.UsageTelemetry;

namespace VolturaAir.Host.Tests;

internal sealed class RecordingUsageTelemetry : IUsageTelemetryRecorder
{
    private TaskCompletionSource _capturePaused = NewCapturePausedSource();
    private TaskCompletionSource _captureRelease = CompletedCaptureSource();
    private TaskCompletionSource _featureRecordPaused = NewCapturePausedSource();
    private TaskCompletionSource _featureRecordRelease = CompletedCaptureSource();
    private TaskCompletionSource _resetStarted = NewCapturePausedSource();
    private long _generation = 1;
    private int _enabled = 1;
    private int _pauseNextCapture;
    private int _pauseNextFeatureRecord;

    public bool IsEnabled
    {
        get => Volatile.Read(ref _enabled) != 0;
        set => SetEnabled(value);
    }

    public UsageTelemetryRecordingToken CurrentRecordingToken
    {
        get
        {
            var token = Volatile.Read(ref _enabled) == 0
                ? default
                : new UsageTelemetryRecordingToken(Volatile.Read(ref _generation));
            if (Interlocked.Exchange(ref _pauseNextCapture, 0) != 0)
            {
                _capturePaused.TrySetResult();
                Assert.True(_captureRelease.Task.Wait(TimeSpan.FromSeconds(5)));
            }
            return token;
        }
    }

    public UsageTelemetrySessionRegistry SessionRegistry { get; } = new();

    public List<UsageConnectionMethod> Connections { get; } = new(capacity: 3);

    public List<UsageFeature> Features { get; } = new(capacity: 10);

    public bool TryRecordConnection(
        UsageConnectionMethod method,
        UsageTelemetryRecordingToken token)
    {
        if (!IsCurrent(token))
        {
            return false;
        }

        Connections.Add(method);
        return true;
    }

    public bool TryRecordFeature(
        UsageFeature feature,
        UsageTelemetryRecordingToken token)
    {
        if (!IsCurrent(token))
        {
            return false;
        }

        if (Interlocked.Exchange(ref _pauseNextFeatureRecord, 0) != 0)
        {
            _featureRecordPaused.TrySetResult();
            Assert.True(_featureRecordRelease.Task.Wait(TimeSpan.FromSeconds(5)));
        }

        Features.Add(feature);
        return true;
    }

    public void SetEnabled(bool enabled)
    {
        if (!enabled)
        {
            var disabledGeneration = Volatile.Read(ref _generation);
            Volatile.Write(ref _enabled, 0);
            _resetStarted.TrySetResult();
            SessionRegistry.ResetThrough(disabledGeneration);
            return;
        }

        if (Volatile.Read(ref _enabled) == 0)
        {
            Interlocked.Increment(ref _generation);
            Volatile.Write(ref _enabled, 1);
        }
    }

    public void PauseNextTokenCapture()
    {
        _capturePaused = NewCapturePausedSource();
        _captureRelease = NewCapturePausedSource();
        Volatile.Write(ref _pauseNextCapture, 1);
    }

    public Task WaitForPausedCaptureAsync() =>
        _capturePaused.Task.WaitAsync(TimeSpan.FromSeconds(5));

    public void ReleaseTokenCapture() => _captureRelease.TrySetResult();

    public void PauseNextFeatureRecord()
    {
        _featureRecordPaused = NewCapturePausedSource();
        _featureRecordRelease = NewCapturePausedSource();
        _resetStarted = NewCapturePausedSource();
        Volatile.Write(ref _pauseNextFeatureRecord, 1);
    }

    public Task WaitForFeatureRecordPauseAsync() =>
        _featureRecordPaused.Task.WaitAsync(TimeSpan.FromSeconds(5));

    public Task WaitForResetStartAsync() =>
        _resetStarted.Task.WaitAsync(TimeSpan.FromSeconds(5));

    public void ReleaseFeatureRecord() => _featureRecordRelease.TrySetResult();

    public (long Generation, int Features) ReadSessionState()
    {
        var sessionsField = typeof(UsageTelemetrySessionRegistry).GetField(
            "_sessions",
            System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.NonPublic);
        Assert.NotNull(sessionsField);
        var sessions = Assert.IsType<UsageTelemetrySession?[]>(sessionsField.GetValue(SessionRegistry));
        return Assert.Single(sessions.OfType<UsageTelemetrySession>()).ReadStateForTesting();
    }

    private bool IsCurrent(UsageTelemetryRecordingToken token) =>
        token.IsEnabled &&
        Volatile.Read(ref _enabled) != 0 &&
        token.Generation == Volatile.Read(ref _generation);

    private static TaskCompletionSource NewCapturePausedSource() =>
        new(TaskCreationOptions.RunContinuationsAsynchronously);

    private static TaskCompletionSource CompletedCaptureSource()
    {
        var source = NewCapturePausedSource();
        source.SetResult();
        return source;
    }
}
