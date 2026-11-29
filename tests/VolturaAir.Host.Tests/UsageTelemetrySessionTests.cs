using VolturaAir.Host.Features.UsageTelemetry;

namespace VolturaAir.Host.Tests;

public sealed class UsageTelemetrySessionTests
{
    [Fact]
    public async Task FirstFeatureUseCompletesWhileDisableWaitsOnlyOnTheControlPath()
    {
        var recorder = new RecordingUsageTelemetry();
        using var session = new UsageTelemetrySession(recorder);
        Assert.True(session.TryRegister(recorder.SessionRegistry));
        var token = recorder.CurrentRecordingToken;
        recorder.PauseNextFeatureRecord();

        var recordTask = Task.Run(() => session.RecordOnce(UsageFeature.Trackpad, token));
        await recorder.WaitForFeatureRecordPauseAsync();
        var disableTask = Task.Run(() => recorder.SetEnabled(false));
        await recorder.WaitForResetStartAsync();
        Assert.False(disableTask.IsCompleted);

        recorder.ReleaseFeatureRecord();
        await recordTask.WaitAsync(TimeSpan.FromSeconds(5));
        await disableTask.WaitAsync(TimeSpan.FromSeconds(5));

        Assert.Equal(default, session.ReadStateForTesting());
    }

    [Fact]
    public async Task ConcurrentFirstUseRecordsTheFeatureOnlyOncePerSession()
    {
        var recorder = new RecordingUsageTelemetry();
        using var session = new UsageTelemetrySession(recorder);
        Assert.True(session.TryRegister(recorder.SessionRegistry));
        var token = recorder.CurrentRecordingToken;
        recorder.PauseNextFeatureRecord();

        var first = Task.Run(() => session.RecordOnce(UsageFeature.Trackpad, token));
        try
        {
            await recorder.WaitForFeatureRecordPauseAsync();
            session.RecordOnce(UsageFeature.Trackpad, token);
        }
        finally
        {
            recorder.ReleaseFeatureRecord();
            await first.WaitAsync(TimeSpan.FromSeconds(5));
        }

        Assert.Equal([UsageFeature.Trackpad], recorder.Features);
    }

    [Fact]
    public void DuplicateSessionRegistrationCannotDeactivateTheOriginalRegistration()
    {
        var recorder = new RecordingUsageTelemetry();
        using var session = new UsageTelemetrySession(recorder);
        Assert.True(session.TryRegister(recorder.SessionRegistry));
        Assert.False(session.TryRegister(recorder.SessionRegistry));

        session.RecordOnce(UsageFeature.Trackpad, recorder.CurrentRecordingToken);

        Assert.Equal([UsageFeature.Trackpad], recorder.Features);
    }

    [Fact]
    public void FirstFeatureUseInAReplacementGenerationAllocatesNoManagedState()
    {
        var recorder = new RecordingUsageTelemetry();
        using var session = new UsageTelemetrySession(recorder);
        Assert.True(session.TryRegister(recorder.SessionRegistry));
        session.RecordOnce(UsageFeature.Trackpad, recorder.CurrentRecordingToken);
        recorder.SetEnabled(false);
        recorder.SetEnabled(true);

        var replacementToken = recorder.CurrentRecordingToken;
        var allocatedBefore = GC.GetAllocatedBytesForCurrentThread();
        session.RecordOnce(UsageFeature.Keyboard, replacementToken);
        var allocatedAfter = GC.GetAllocatedBytesForCurrentThread();

        Assert.Equal(allocatedBefore, allocatedAfter);
    }

    [Fact]
    public void SessionDisposeReleasesItsSlotEvenWhenTheOwningScopeThrows()
    {
        var recorder = new RecordingUsageTelemetry();

        Assert.Throws<InvalidOperationException>((Action)(() =>
        {
            using var failedSession = new UsageTelemetrySession(recorder);
            Assert.True(failedSession.TryRegister(recorder.SessionRegistry));
            throw new InvalidOperationException("Injected disconnect cleanup failure.");
        }));

        var replacements = Enumerable.Range(0, UsageTelemetrySessionRegistry.Capacity)
            .Select(_ => new UsageTelemetrySession(recorder))
            .ToArray();
        try
        {
            Assert.All(replacements, session => Assert.True(session.TryRegister(recorder.SessionRegistry)));
            using var overflow = new UsageTelemetrySession(recorder);
            Assert.False(overflow.TryRegister(recorder.SessionRegistry));
        }
        finally
        {
            foreach (var session in replacements)
            {
                session.Dispose();
            }
        }
    }

    [Fact]
    public void SessionClassifierAcceptsOnlyContentFreeInputEnums()
    {
        var sessionType = typeof(UsageTelemetrySession);
        var classifier = sessionType.GetMethod(
            "RecordInputCommand",
            System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.Public);
        Assert.NotNull(classifier);
        var parameters = classifier.GetParameters();

        Assert.Equal(
            [
                typeof(InputCommandKind),
                typeof(InputCommandContext?),
                typeof(UsageTelemetryRecordingToken)
            ],
            parameters.Select(parameter => parameter.ParameterType));
        Assert.DoesNotContain(
            parameters,
            parameter => parameter.ParameterType == typeof(ValidatedInputCommand));
        Assert.DoesNotContain(
            sessionType.GetFields(System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.NonPublic),
            field => field.FieldType == typeof(Lock));
    }
}
