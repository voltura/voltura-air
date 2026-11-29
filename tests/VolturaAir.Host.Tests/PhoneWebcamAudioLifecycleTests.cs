using NAudio.CoreAudioApi;
using NAudio.Wave;
using VolturaAir.Host.Features.PhoneWebcam;

namespace VolturaAir.Host.Tests;

public sealed partial class PhoneWebcamAudioLifecycleTests
{
    [Fact]
    public async Task MonitorPartialConstructionReleasesTheRecorder()
    {
        var recorder = new FakeRecorder();
        var factory = new FakeDeviceFactory(recorder)
        {
            PlayerFailure = new InvalidOperationException("Injected player construction failure.")
        };

        InvalidOperationException failure = await Assert.ThrowsAsync<InvalidOperationException>(
            () => PhoneWebcamAudioMonitor.CreateAsync(static _ => { }, factory));

        Assert.Contains("Injected player construction failure", failure.Message, StringComparison.Ordinal);
        Assert.Equal(1, recorder.DisposeCalls);
    }

    [Fact]
    public async Task MonitorReleasesRecorderWhenCaptureFormatIsUnavailable()
    {
        var recorder = new FakeRecorder { FormatFailure = new InvalidOperationException("Injected format failure.") };
        var factory = new FakeDeviceFactory(recorder);

        InvalidOperationException error = await Assert.ThrowsAsync<InvalidOperationException>(
            () => PhoneWebcamAudioMonitor.CreateAsync(static _ => { }, factory));

        Assert.Same(recorder.FormatFailure, error);
        Assert.Equal(1, recorder.DisposeCalls);
        Assert.Null(factory.DefaultSource);
    }

    [Fact]
    public async Task MonitorStartFailureStopsAndReleasesEveryCreatedEndpoint()
    {
        var recorder = new FakeRecorder { StartFailure = new InvalidOperationException("Injected start failure.") };
        var player = new FakePlayer();
        await using IPhoneWebcamAudioMonitor monitor = PhoneWebcamAudioMonitor.CreateForTest(static _ => { }, recorder, player);

        Assert.Throws<InvalidOperationException>(monitor.Start);

        Assert.Equal(1, player.PlayCalls);
        Assert.Equal(1, recorder.StartCalls);
        Assert.Equal(1, recorder.StopCalls);
        Assert.Equal(1, player.StopCalls);
        await monitor.DisposeAsync();
        Assert.Equal(1, recorder.DisposeCalls);
        Assert.Equal(1, player.DisposeCalls);
    }

    [Fact]
    public async Task MonitorStartsOnlyOnceAndReportsUnexpectedStopOnlyOnce()
    {
        var recorder = new FakeRecorder();
        var player = new FakePlayer();
        var failures = new List<string>();
        await using IPhoneWebcamAudioMonitor monitor = PhoneWebcamAudioMonitor.CreateForTest(failures.Add, recorder, player);

        monitor.Start();
        monitor.Start();
        recorder.RaiseStopped();
        player.RaiseStopped(new InvalidOperationException("Injected playback failure."));

        Assert.Equal(1, player.PlayCalls);
        Assert.Equal(1, recorder.StartCalls);
        Assert.Single(failures);
        Assert.Equal("Audio test stopped because Windows could not continue monitoring CABLE Output.", failures[0]);
    }

    [Fact]
    public async Task MonitorNormalStopDoesNotReportFailure()
    {
        var recorder = new FakeRecorder { RaiseStoppedWhenStopped = true };
        var player = new FakePlayer { RaiseStoppedWhenStopped = true };
        var failures = new List<string>();
        IPhoneWebcamAudioMonitor monitor = PhoneWebcamAudioMonitor.CreateForTest(failures.Add, recorder, player);
        monitor.Start();

        await monitor.DisposeAsync();

        Assert.Empty(failures);
        Assert.Equal(1, recorder.DisposeCalls);
        Assert.Equal(1, player.DisposeCalls);
    }

    [Fact]
    public async Task MonitorDisposalExceptionsDoNotPreventOtherEndpointRelease()
    {
        var recorder = new FakeRecorder { DisposeFailure = new InvalidOperationException("Recorder dispose failure.") };
        var player = new FakePlayer { DisposeFailure = new InvalidOperationException("Player dispose failure.") };
        IPhoneWebcamAudioMonitor monitor = PhoneWebcamAudioMonitor.CreateForTest(static _ => { }, recorder, player);

        await monitor.DisposeAsync();
        await monitor.DisposeAsync();

        Assert.Equal(1, recorder.DisposeCalls);
        Assert.Equal(1, player.DisposeCalls);
    }

    [Fact]
    public async Task ConcurrentMonitorDisposalWaitsForBothDevicesAndDiscardsCapturedAudio()
    {
        var releasePlayer = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var player = new FakePlayer { DisposeGate = releasePlayer.Task };
        var recorder = new FakeRecorder();
        var factory = new FakeDeviceFactory(recorder) { DefaultPlayer = player };
        await using IPhoneWebcamAudioMonitor monitor = await PhoneWebcamAudioMonitor.CreateAsync(static _ => { }, factory);
        var buffer = Assert.IsType<BufferedWaveProvider>(factory.DefaultSource);
        monitor.Start();
        recorder.RaiseData(new byte[buffer.WaveFormat.BlockAlign]);
        Assert.NotEqual(0, buffer.BufferedBytes);

        Task first = monitor.DisposeAsync().AsTask();
        Task concurrent = monitor.DisposeAsync().AsTask();
        try
        {
            await player.DisposeEntered.Task.WaitAsync(TimeSpan.FromSeconds(5));
            Assert.Same(first, concurrent);
            Assert.False(concurrent.IsCompleted);
            Assert.Equal(0, buffer.BufferedBytes);
            recorder.RaiseData(new byte[buffer.WaveFormat.BlockAlign]);
            Assert.Equal(0, buffer.BufferedBytes);
        }
        finally
        {
            releasePlayer.TrySetResult();
        }
        await first;
        Assert.Equal(1, recorder.DisposeCalls);
        Assert.Equal(1, player.DisposeCalls);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task MonitorOverrunKeepsTheNewestCompleteSamples(bool oversizedCapture)
    {
        var recorder = new FakeRecorder();
        var factory = new FakeDeviceFactory(recorder);
        await using IPhoneWebcamAudioMonitor monitor = await PhoneWebcamAudioMonitor.CreateAsync(static _ => { }, factory);
        var buffer = Assert.IsType<BufferedWaveProvider>(factory.DefaultSource);
        int blockAlign = buffer.WaveFormat.BlockAlign;
        monitor.Start();
        recorder.RaiseData(new byte[buffer.BufferLength - blockAlign]);

        int expectedLength = oversizedCapture ? buffer.BufferLength : blockAlign * 2;
        int oldPrefix = oversizedCapture ? blockAlign : 0;
        byte[] data = new byte[oldPrefix + expectedLength + 1];
        data.AsSpan(oldPrefix, expectedLength).Fill(42);
        recorder.RaiseData(data);

        Assert.Equal(expectedLength, buffer.BufferedBytes);
        byte[] played = new byte[expectedLength];
        Assert.Equal(expectedLength, buffer.Read(played));
        Assert.Equal(data.AsSpan(oldPrefix, expectedLength).ToArray(), played);
    }

    [Theory]
    [InlineData(AudioClientBufferFlags.Silent, new byte[] { 5, 5, 5, 5, 0, 0, 0, 0 })]
    [InlineData(AudioClientBufferFlags.DataDiscontinuity, new byte[] { 9, 9, 9, 9 })]
    public async Task MonitorHonorsWasapiPacketFlags(AudioClientBufferFlags flags, byte[] expected)
    {
        var recorder = new FakeRecorder();
        var factory = new FakeDeviceFactory(recorder);
        await using IPhoneWebcamAudioMonitor monitor = await PhoneWebcamAudioMonitor.CreateAsync(static _ => { }, factory);
        var buffer = Assert.IsType<BufferedWaveProvider>(factory.DefaultSource);
        monitor.Start();
        recorder.RaiseData([5, 5, 5, 5]);

        recorder.RaiseData([9, 9, 9, 9], flags);

        Assert.Equal(expected.Length, buffer.BufferedBytes);
        byte[] played = new byte[expected.Length];
        Assert.Equal(played.Length, buffer.Read(played));
        Assert.Equal(expected, played);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task PipelineReportsUnexpectedPlaybackStopAndIgnoresDisposal(bool hasError)
    {
        var player = new FakePlayer { RaiseStoppedWhenStopped = true };
        PhoneWebcamAudioPipeline pipeline = PhoneWebcamAudioPipeline.CreateForTest(player);
        int failures = 0;
        pipeline.Failed += (_, _) => failures++;
        pipeline.Start();
        pipeline.Start();

        player.RaiseStopped(hasError ? new InvalidOperationException("Injected playback failure.") : null);
        await pipeline.DisposeAsync();
        await pipeline.DisposeAsync();

        Assert.Equal(1, failures);
        Assert.Equal(1, player.PlayCalls);
        Assert.Equal(1, player.DisposeCalls);
    }

    [Fact]
    public async Task ConcurrentPipelineStopsWaitForTheSameOutputRetirement()
    {
        var releasePlayer = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var player = new FakePlayer { DisposeGate = releasePlayer.Task };
        var factory = new FakeDeviceFactory(new FakeRecorder())
        {
            CablePlayer = Task.FromResult<IPhoneWebcamAudioPlayer>(player)
        };
        await using PhoneWebcamAudioPipeline pipeline = await PhoneWebcamAudioPipeline.CreateAsync(new FakeTarget(), factory);
        var buffer = Assert.IsType<BufferedWaveProvider>(factory.CableSource);
        buffer.AddSamples(new byte[buffer.WaveFormat.BlockAlign]);
        pipeline.Start();

        Task first = pipeline.DisposeAsync().AsTask();
        Task concurrent = pipeline.DisposeAsync().AsTask();
        try
        {
            await player.DisposeEntered.Task.WaitAsync(TimeSpan.FromSeconds(5));
            Assert.Same(first, concurrent);
            Assert.False(concurrent.IsCompleted);
            Assert.Equal(0, buffer.BufferedBytes);
        }
        finally
        {
            releasePlayer.TrySetResult();
        }
        await Task.WhenAll(first, concurrent);
        Assert.Equal(1, player.StopCalls);
        Assert.Equal(1, player.DisposeCalls);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task RetirementWaitsForAnInFlightDeviceStart(bool localMonitor)
    {
        var opening = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        using var release = new ManualResetEventSlim();
        var player = new FakePlayer
        {
            OnPlay = () =>
            {
                opening.TrySetResult();
                Assert.True(release.Wait(TimeSpan.FromSeconds(5)));
            }
        };
        var recorder = new FakeRecorder();
        IAsyncDisposable audioRun;
        Action start;
        if (localMonitor)
        {
            IPhoneWebcamAudioMonitor monitor = PhoneWebcamAudioMonitor.CreateForTest(static _ => { }, recorder, player);
            audioRun = monitor;
            start = monitor.Start;
        }
        else
        {
            PhoneWebcamAudioPipeline pipeline = PhoneWebcamAudioPipeline.CreateForTest(player);
            audioRun = pipeline;
            start = pipeline.Start;
        }

        Task starting = Task.Run(start);
        Task? retirement = null;
        try
        {
            await opening.Task.WaitAsync(TimeSpan.FromSeconds(5));
            start();
            retirement = audioRun.DisposeAsync().AsTask();
            Assert.False(retirement.IsCompleted);
            Assert.Equal(0, player.StopCalls);
        }
        finally
        {
            release.Set();
            await starting;
            await (retirement ?? audioRun.DisposeAsync().AsTask());
        }

        Assert.Equal(1, player.PlayCalls);
        Assert.Equal(1, player.StopCalls);
        Assert.Equal(1, player.DisposeCalls);
        Assert.Equal(0, recorder.StartCalls);
    }

    [Fact]
    public async Task PlaybackFailureDoesNotStopTheDeviceInsideItsOwnCallback()
    {
        int callbackThread = Environment.CurrentManagedThreadId;
        int callbackReturned = 0;
        bool stoppedInline = false;
        var player = new FakePlayer
        {
            OnStop = () => stoppedInline =
                Environment.CurrentManagedThreadId == callbackThread && Volatile.Read(ref callbackReturned) == 0
        };
        await using PhoneWebcamAudioPipeline pipeline = PhoneWebcamAudioPipeline.CreateForTest(player);
        Task? retirement = null;
        pipeline.Failed += (_, _) => retirement = pipeline.DisposeAsync().AsTask();

        player.RaiseStopped();
        Volatile.Write(ref callbackReturned, 1);
        Assert.NotNull(retirement);
        await retirement.WaitAsync(TimeSpan.FromSeconds(5));
        Assert.False(stoppedInline);
        Assert.Equal(1, player.StopCalls);
    }

    [Fact]
    public async Task PipelineConstructionAwaitsTheInjectedPlayerBoundary()
    {
        var playerReady = new TaskCompletionSource<IPhoneWebcamAudioPlayer>(TaskCreationOptions.RunContinuationsAsynchronously);
        var factory = new FakeDeviceFactory(new FakeRecorder()) { CablePlayer = playerReady.Task };
        Task<PhoneWebcamAudioPipeline> construction = PhoneWebcamAudioPipeline.CreateAsync(new FakeTarget(), factory);
        Assert.False(construction.IsCompleted);

        var player = new FakePlayer();
        playerReady.SetResult(player);
        await using PhoneWebcamAudioPipeline pipeline = await construction;

        Assert.Equal(1, factory.CablePlayerCalls);
    }

    private sealed class FakeDeviceFactory(FakeRecorder recorder) : IPhoneWebcamAudioDeviceFactory
    {
        internal Exception? PlayerFailure { get; init; }
        internal FakePlayer? DefaultPlayer { get; init; }
        internal Task<IPhoneWebcamAudioPlayer>? CablePlayer { get; init; }
        internal int CablePlayerCalls { get; private set; }
        internal IWaveProvider? CableSource { get; private set; }
        internal IWaveProvider? DefaultSource { get; private set; }

        public Task<IPhoneWebcamAudioPlayer> CreateCablePlayerAsync(
            IPhoneWebcamAudioTarget target,
            IWaveProvider source)
        {
            CablePlayerCalls++;
            CableSource = source;
            return CablePlayer ?? Task.FromResult<IPhoneWebcamAudioPlayer>(new FakePlayer());
        }

        public Task<IPhoneWebcamAudioRecorder> CreateCableRecorderAsync() =>
            Task.FromResult<IPhoneWebcamAudioRecorder>(recorder);

        public Task<IPhoneWebcamAudioPlayer> CreateDefaultPlayerAsync(IWaveProvider source)
        {
            DefaultSource = source;
            return PlayerFailure is null
                ? Task.FromResult<IPhoneWebcamAudioPlayer>(DefaultPlayer ?? new FakePlayer())
                : Task.FromException<IPhoneWebcamAudioPlayer>(PlayerFailure);
        }
    }

    private sealed class FakePlayer : IPhoneWebcamAudioPlayer
    {
        internal Exception? DisposeFailure { get; init; }
        internal Task? DisposeGate { get; init; }
        internal Action? OnPlay { get; init; }
        internal Action? OnStop { get; init; }
        internal TaskCompletionSource DisposeEntered { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        internal bool RaiseStoppedWhenStopped { get; init; }
        internal int PlayCalls { get; private set; }
        internal int StopCalls { get; private set; }
        internal int DisposeCalls { get; private set; }
        public event EventHandler<PhoneWebcamAudioStoppedEventArgs>? Stopped;
        public void Play()
        {
            PlayCalls++;
            OnPlay?.Invoke();
        }
        public void Stop()
        {
            StopCalls++;
            OnStop?.Invoke();
            if (RaiseStoppedWhenStopped) RaiseStopped();
        }
        internal void RaiseStopped(Exception? exception = null) =>
            Stopped?.Invoke(this, new PhoneWebcamAudioStoppedEventArgs(exception));
        public ValueTask DisposeAsync()
        {
            DisposeCalls++;
            DisposeEntered.TrySetResult();
            if (DisposeFailure is not null) return ValueTask.FromException(DisposeFailure);
            return DisposeGate is null ? ValueTask.CompletedTask : new ValueTask(DisposeGate);
        }
    }

    private sealed class FakeRecorder : IPhoneWebcamAudioRecorder
    {
        private PhoneWebcamAudioDataAvailableHandler? _dataAvailable;
        private readonly WaveFormat _format = new(48000, 16, 2);
        internal Exception? FormatFailure { get; init; }
        internal Exception? StartFailure { get; init; }
        internal Exception? DisposeFailure { get; init; }
        internal bool RaiseStoppedWhenStopped { get; init; }
        internal int StartCalls { get; private set; }
        internal int StopCalls { get; private set; }
        internal int DisposeCalls { get; private set; }
        public WaveFormat WaveFormat => FormatFailure is null ? _format : throw FormatFailure;
        public event PhoneWebcamAudioDataAvailableHandler? DataAvailable
        {
            add => _dataAvailable += value;
            remove => _dataAvailable -= value;
        }
        public event EventHandler<PhoneWebcamAudioStoppedEventArgs>? Stopped;
        public void Start()
        {
            StartCalls++;
            if (StartFailure is not null) throw StartFailure;
        }
        public void Stop()
        {
            StopCalls++;
            if (RaiseStoppedWhenStopped) RaiseStopped();
        }
        internal void RaiseStopped(Exception? exception = null) =>
            Stopped?.Invoke(this, new PhoneWebcamAudioStoppedEventArgs(exception));
        internal void RaiseData(ReadOnlySpan<byte> bytes, AudioClientBufferFlags flags = 0) => _dataAvailable?.Invoke(bytes, flags);
        public ValueTask DisposeAsync()
        {
            DisposeCalls++;
            return DisposeFailure is null ? ValueTask.CompletedTask : ValueTask.FromException(DisposeFailure);
        }
    }

    private sealed class FakeTarget : IPhoneWebcamAudioTarget
    {
        public PhoneWebcamAudioTargetStatus Status => new(PhoneWebcamAudioTargetState.Ready, "Ready.", "fake");
        public event EventHandler? StatusChanged { add { } remove { } }
        public PhoneWebcamAudioTargetStatus Refresh() => Status;
        public PhoneWebcamAudioTargetStatus ReportDetectionFailure() => Status;
        public void InvalidateRefresh() { }
        public NAudio.CoreAudioApi.MMDevice OpenReadyEndpoint() => throw new NotSupportedException();
    }
}
