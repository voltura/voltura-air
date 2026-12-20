using System.Buffers;
using System.Runtime.InteropServices;
using System.Threading.Channels;
using Concentus;
using NAudio.CoreAudioApi;
using NAudio.Wave;

namespace VolturaAir.Host;

// The synchronous sender borrows only the encoded slice until it returns.
internal delegate bool ScreenViewAudioSender(ReadOnlySpan<byte> packet, uint rtpTimestamp);

internal readonly record struct ScreenViewAudioAvailability(bool Available, string Code, string Message);

internal enum ScreenViewAudioRunEnd
{
    CaptureStopped,
    DefaultDeviceChanged
}

internal interface IScreenViewSystemAudioCapture : IAsyncDisposable
{
    Task RunAsync(
        ScreenViewAudioSender send,
        Action<ScreenViewAudioAvailability> reportAvailability,
        Func<ScreenViewSoundQuality> getSoundQuality,
        CancellationToken cancellationToken);
}

internal interface IScreenViewSystemAudioCaptureFactory
{
    IScreenViewSystemAudioCapture Create();
}

internal sealed class ScreenViewSystemAudioCaptureFactory : IScreenViewSystemAudioCaptureFactory
{
    public IScreenViewSystemAudioCapture Create() => new ScreenViewSystemAudioCapture();
}

internal sealed class UnavailableScreenViewSystemAudioCaptureFactory : IScreenViewSystemAudioCaptureFactory
{
    public IScreenViewSystemAudioCapture Create() => new UnavailableScreenViewSystemAudioCapture();

    private sealed class UnavailableScreenViewSystemAudioCapture : IScreenViewSystemAudioCapture
    {
        public async Task RunAsync(
            ScreenViewAudioSender send,
            Action<ScreenViewAudioAvailability> reportAvailability,
            Func<ScreenViewSoundQuality> getSoundQuality,
            CancellationToken cancellationToken)
        {
            _ = send;
            _ = getSoundQuality;
            reportAvailability(new(false, "audio-unavailable", "PC sound is unavailable in isolated test mode."));
            await Task.Delay(Timeout.InfiniteTimeSpan, cancellationToken).ConfigureAwait(false);
        }

        public ValueTask DisposeAsync() => ValueTask.CompletedTask;
    }
}

internal sealed class ScreenViewSystemAudioCapture : IScreenViewSystemAudioCapture
{
    internal const int SampleRate = OpusCodecs.SampleRate;
    internal const int Channels = OpusCodecs.Channels;
    internal const int FrameSamples = 960;
    internal const int TransportAllowance = 128_000;
    private const int SampleBytes = Channels * sizeof(short);
    private const int FrameBytes = FrameSamples * SampleBytes;
    private const int MaximumQueuedFrames = 5;
    private const int MaximumOpusPacketBytes = 1275;
    private const int CaptureGapTolerance = FrameSamples;
    private static readonly byte[] Silence = new byte[FrameBytes * MaximumQueuedFrames];
    private readonly Channel<bool> _defaultDeviceChanges = Channel.CreateBounded<bool>(
        new BoundedChannelOptions(1) { FullMode = BoundedChannelFullMode.DropOldest, SingleReader = true });
    private readonly AudioFrameClock _frameClock = new();
    private int _disposed;

    internal static long TimestampFromPosition(long qpcPosition)
    {
        var (seconds, remainder) = Math.DivRem(qpcPosition, TimeSpan.TicksPerSecond);
        return seconds * SampleRate + remainder * SampleRate / TimeSpan.TicksPerSecond;
    }

    internal static AudioBlock? CopyAudioBlock(ReadOnlySpan<byte> data, AudioClientBufferFlags flags, long qpcPosition, long samplePosition)
    {
        int alignedLength = data.Length - data.Length % SampleBytes;
        int length = Math.Min(alignedLength, FrameBytes * MaximumQueuedFrames);
        if (length == 0) return null;

        int discarded = alignedLength - length;
        ReadOnlySpan<byte> retained = data.Slice(discarded, length);
        bool silent = (flags & AudioClientBufferFlags.Silent) != 0 || !retained.ContainsAnyExcept((byte)0);
        long? timestamp = qpcPosition >= 0 && (flags & AudioClientBufferFlags.TimestampError) == 0
            ? TimestampFromPosition(qpcPosition) + discarded / SampleBytes
            : null;
        bool discontinuity = discarded > 0 || (flags & AudioClientBufferFlags.DataDiscontinuity) != 0;
        return new(retained, timestamp, samplePosition + discarded / SampleBytes, discontinuity, silent);
    }

    internal sealed class AudioBlock : IDisposable
    {
        private byte[]? _buffer;
        private readonly int _length;

        internal AudioBlock(ReadOnlySpan<byte> data, long? timestamp, long samplePosition, bool discontinuity, bool silent = false)
        {
            Timestamp = timestamp;
            SamplePosition = samplePosition;
            Discontinuity = discontinuity;
            _length = data.Length;
            _buffer = silent ? Silence : ArrayPool<byte>.Shared.Rent(data.Length);
            if (!silent) data.CopyTo(_buffer);
        }

        internal ReadOnlyMemory<byte> Bytes =>
            (_buffer ?? throw new ObjectDisposedException(nameof(AudioBlock))).AsMemory(0, _length);
        internal long? Timestamp { get; }
        internal long SamplePosition { get; }
        internal bool Discontinuity { get; }

        public void Dispose()
        {
            byte[]? buffer = Interlocked.Exchange(ref _buffer, null);
            if (buffer is not null && buffer != Silence) ArrayPool<byte>.Shared.Return(buffer, clearArray: true);
        }
    }

    // The same RTP track survives output-device changes, so each new run keeps this floor.
    internal sealed class AudioFrameClock
    {
        private long _nextTimestamp;

        public void StartRun(long? captureTimestamp) => _nextTimestamp = Math.Max(_nextTimestamp,
            captureTimestamp ?? TimestampFromPosition(TimeProvider.System.GetElapsedTime(0).Ticks));

        public void Skip(long samples) => _nextTimestamp += samples;

        public uint TakeFrame()
        {
            uint timestamp = unchecked((uint)_nextTimestamp);
            _nextTimestamp += FrameSamples;
            return timestamp;
        }
    }

    internal static Channel<AudioBlock> CreatePendingAudioQueue() =>
        Channel.CreateBounded<AudioBlock>(new BoundedChannelOptions(MaximumQueuedFrames)
        {
            FullMode = BoundedChannelFullMode.DropOldest,
            SingleReader = true,
            SingleWriter = true
        }, static dropped => dropped.Dispose());

    internal static void DiscardPendingAudio(ChannelReader<AudioBlock> reader)
    {
        while (reader.TryRead(out var block)) block.Dispose();
    }

    internal static async Task EncodeAsync(
        ChannelReader<AudioBlock> blocks,
        AudioFrameClock frameClock,
        ScreenViewAudioSender send,
        Func<ScreenViewSoundQuality> getSoundQuality,
        CancellationToken cancellationToken)
    {
        ScreenViewSoundQuality appliedSoundQuality = getSoundQuality();
        using IOpusEncoder encoder = OpusCodecs.CreateScreenEncoder(appliedSoundQuality);
        byte[] pending = new byte[FrameBytes];
        byte[] encodedPacket = new byte[MaximumOpusPacketBytes];
        int pendingLength = 0;
        long? expectedCaptureTimestamp = null;
        long? expectedSamplePosition = null;
        await foreach (AudioBlock captured in blocks.ReadAllAsync(cancellationToken).ConfigureAwait(false))
        {
            using var block = captured;
            cancellationToken.ThrowIfCancellationRequested();
            // Count dropped PCM from the capture sample positions. Use QPC only for gaps in
            // the capture itself, comparing adjacent blocks so ordinary clock drift stays local.
            long droppedSamples = (block.SamplePosition - expectedSamplePosition) ?? 0;
            long? predictedCaptureTimestamp = expectedCaptureTimestamp + droppedSamples;
            long captureGap = (block.Timestamp - predictedCaptureTimestamp) ?? 0;
            if (expectedSamplePosition is null)
            {
                frameClock.StartRun(block.Timestamp);
            }
            else if (block.Discontinuity || droppedSamples > 0 || captureGap >= CaptureGapTolerance)
            {
                frameClock.Skip(pendingLength / SampleBytes + droppedSamples + Math.Max(captureGap, 0));
                pendingLength = 0;
                encoder.ResetState();
            }

            // Keep predicting from the last usable observation when WASAPI reports a bad timestamp.
            int samples = block.Bytes.Length / SampleBytes;
            long? observedTimestamp = captureGap >= -CaptureGapTolerance ? block.Timestamp : null;
            expectedCaptureTimestamp = (observedTimestamp ?? predictedCaptureTimestamp) + samples;
            expectedSamplePosition = block.SamplePosition + samples;
            ReadOnlySpan<byte> remaining = block.Bytes.Span;
            while (!remaining.IsEmpty)
            {
                // A canceled channel reader can still yield buffered blocks. Stop between
                // frames even when a single WASAPI callback supplied several of them.
                cancellationToken.ThrowIfCancellationRequested();
                ReadOnlySpan<byte> frame;
                if (pendingLength == 0 && remaining.Length >= FrameBytes)
                {
                    frame = remaining[..FrameBytes];
                    remaining = remaining[FrameBytes..];
                }
                else
                {
                    int take = Math.Min(FrameBytes - pendingLength, remaining.Length);
                    remaining[..take].CopyTo(pending.AsSpan(pendingLength));
                    pendingLength += take;
                    remaining = remaining[take..];
                    if (pendingLength < FrameBytes) break;
                    frame = pending;
                    pendingLength = 0;
                }
                ScreenViewSoundQuality soundQuality = getSoundQuality();
                if (soundQuality != appliedSoundQuality)
                {
                    OpusCodecs.ApplyScreenProfile(encoder, soundQuality);
                    appliedSoundQuality = soundQuality;
                }
                int encoded = encoder.Encode(MemoryMarshal.Cast<byte, short>(frame), FrameSamples, encodedPacket, MaximumOpusPacketBytes);
                cancellationToken.ThrowIfCancellationRequested();
                uint timestamp = frameClock.TakeFrame();
                if (encoded > 0) _ = send(encodedPacket.AsSpan(0, encoded), timestamp);
            }
        }
    }

    public async Task RunAsync(
        ScreenViewAudioSender send,
        Action<ScreenViewAudioAvailability> reportAvailability,
        Func<ScreenViewSoundQuality> getSoundQuality,
        CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(send);
        ArgumentNullException.ThrowIfNull(reportAvailability);
        ArgumentNullException.ThrowIfNull(getSoundQuality);
        ObjectDisposedException.ThrowIf(Volatile.Read(ref _disposed) != 0, this);

        using var enumerator = new MMDeviceEnumerator();
        using MMDeviceNotificationClient notifications = enumerator.CreateNotificationClient(false);
        notifications.DefaultDeviceChanged += OnDefaultDeviceChanged;
        bool recovered = false;
        try
        {
            while (true)
            {
                cancellationToken.ThrowIfCancellationRequested();
                while (_defaultDeviceChanges.Reader.TryRead(out _)) { }
                try
                {
                    ScreenViewAudioRunEnd runEnd = await RunCurrentDeviceAsync(
                        enumerator,
                        send,
                        reportAvailability,
                        getSoundQuality,
                        recovered,
                        cancellationToken)
                        .ConfigureAwait(false);
                    recovered = true;
                    if (runEnd == ScreenViewAudioRunEnd.CaptureStopped)
                    {
                        reportAvailability(new(false, "audio-unavailable", "PC sound stopped. Video is still available."));
                        await _defaultDeviceChanges.Reader.ReadAsync(cancellationToken).ConfigureAwait(false);
                    }
                }
                catch (Exception exception) when (
                    exception is not OutOfMemoryException && !cancellationToken.IsCancellationRequested)
                {
                    reportAvailability(new(false, "audio-unavailable", "PC sound is unavailable. Video is still available."));
                    await _defaultDeviceChanges.Reader.ReadAsync(cancellationToken).ConfigureAwait(false);
                    recovered = true;
                }
            }
        }
        finally
        {
            notifications.DefaultDeviceChanged -= OnDefaultDeviceChanged;
        }
    }

    private async Task<ScreenViewAudioRunEnd> RunCurrentDeviceAsync(
        MMDeviceEnumerator enumerator,
        ScreenViewAudioSender send,
        Action<ScreenViewAudioAvailability> reportAvailability,
        Func<ScreenViewSoundQuality> getSoundQuality,
        bool recovered,
        CancellationToken cancellationToken)
    {
        await using CaptureRun capture = await CaptureRun.CreateAsync(
            enumerator,
            _frameClock,
            send,
            getSoundQuality,
            cancellationToken).ConfigureAwait(false);
        reportAvailability(new(true, recovered ? "audio-recovered" : "audio-ready",
            recovered ? "PC sound is available again." : "PC sound is available."));

        return await WaitForCaptureOrDeviceChangeAsync(
            capture.Completion,
            _defaultDeviceChanges.Reader,
            cancellationToken).ConfigureAwait(false);
    }

    internal static async Task<ScreenViewAudioRunEnd> WaitForCaptureOrDeviceChangeAsync(
        Task captureCompletion,
        ChannelReader<bool> defaultDeviceChanges,
        CancellationToken cancellationToken)
    {
        using var changeCancellation = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        Task<bool> changed = defaultDeviceChanges.WaitToReadAsync(changeCancellation.Token).AsTask();
        try
        {
            Task completed = await Task.WhenAny(captureCompletion, changed).ConfigureAwait(false);
            if (ReferenceEquals(completed, changed))
            {
                if (!await changed.ConfigureAwait(false) || !defaultDeviceChanges.TryRead(out _))
                    throw new ChannelClosedException();
                return ScreenViewAudioRunEnd.DefaultDeviceChanged;
            }

            await captureCompletion.ConfigureAwait(false);
            return ScreenViewAudioRunEnd.CaptureStopped;
        }
        finally
        {
            await changeCancellation.CancelAsync().ConfigureAwait(false);
            try { await changed.ConfigureAwait(false); }
            catch (Exception exception) when (exception is OperationCanceledException or ChannelClosedException) { }
        }
    }

    private void OnDefaultDeviceChanged(object? sender, DefaultDeviceChangedEventArgs args)
    {
        if (args.Flow == DataFlow.Render && args.Role == Role.Multimedia)
            _defaultDeviceChanges.Writer.TryWrite(true);
    }

    public ValueTask DisposeAsync()
    {
        Interlocked.Exchange(ref _disposed, 1);
        _defaultDeviceChanges.Writer.TryComplete();
        return ValueTask.CompletedTask;
    }

    private sealed class CaptureRun : IAsyncDisposable
    {
        private readonly MMDevice _endpoint;
        private readonly WasapiRecorder _recorder;
        private readonly CancellationTokenSource _stop;
        private readonly Channel<AudioBlock> _blocks;
        private long _samplePosition;
        private int _disposed;

        private CaptureRun(
            MMDevice endpoint,
            WasapiRecorder recorder,
            AudioFrameClock frameClock,
            ScreenViewAudioSender send,
            Func<ScreenViewSoundQuality> getSoundQuality,
            CancellationToken cancellationToken)
        {
            _endpoint = endpoint;
            _recorder = recorder;
            _stop = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
            _blocks = CreatePendingAudioQueue();
            _recorder.DataAvailable += OnDataAvailable;
            _recorder.RecordingStopped += OnRecordingStopped;
            Completion = EncodeAsync(_blocks.Reader, frameClock, send, getSoundQuality, _stop.Token);
        }

        public Task Completion { get; }

        public static async Task<CaptureRun> CreateAsync(
            MMDeviceEnumerator enumerator,
            AudioFrameClock frameClock,
            ScreenViewAudioSender send,
            Func<ScreenViewSoundQuality> getSoundQuality,
            CancellationToken cancellationToken)
        {
            MMDevice endpoint = enumerator.GetDefaultAudioEndpoint(DataFlow.Render, Role.Multimedia);
            WasapiRecorder? recorder = null;
            CaptureRun? run = null;
            try
            {
                recorder = await new WasapiRecorderBuilder()
                    .WithDevice(endpoint)
                    .WithSharedMode()
                    .WithEventSync()
                    .WithLoopbackCapture()
                    .WithFormat(new WaveFormat(SampleRate, 16, Channels))
                    .WithBufferLength(20)
                    .WithMmcssThreadPriority("Audio")
                    .BuildAsync()
                    .ConfigureAwait(false);
                cancellationToken.ThrowIfCancellationRequested();
                run = new CaptureRun(endpoint, recorder, frameClock, send, getSoundQuality, cancellationToken);
                recorder.StartRecording();
                return run;
            }
            catch
            {
                if (run is not null)
                {
                    try { await run.DisposeAsync().ConfigureAwait(false); }
                    catch (Exception exception) when (exception is not OutOfMemoryException) { }
                }
                else
                {
                    try
                    {
                        if (recorder is not null) await recorder.DisposeAsync().ConfigureAwait(false);
                    }
                    catch (Exception exception) when (exception is not OutOfMemoryException) { }
                    finally { endpoint.Dispose(); }
                }
                throw;
            }
        }

        private void OnDataAvailable(ReadOnlySpan<byte> data, AudioClientBufferFlags flags, long devicePosition, long qpcPosition)
        {
            _ = devicePosition;
            AudioBlock? block = null;
            try
            {
                block = CopyAudioBlock(data, flags, qpcPosition, _samplePosition);
                _samplePosition += data.Length / SampleBytes;
                if (block is not null && _blocks.Writer.TryWrite(block)) block = null;
            }
            finally { block?.Dispose(); }
        }

        private void OnRecordingStopped(object? sender, StoppedEventArgs args) =>
            _blocks.Writer.TryComplete(args.Exception);

        public async ValueTask DisposeAsync()
        {
            if (Interlocked.Exchange(ref _disposed, 1) != 0) return;
            _recorder.DataAvailable -= OnDataAvailable;
            _recorder.RecordingStopped -= OnRecordingStopped;
            await _stop.CancelAsync().ConfigureAwait(false);
            _blocks.Writer.TryComplete();
            try { _recorder.StopRecording(); }
            catch (Exception exception) when (exception is not OutOfMemoryException) { }
            try { await Completion.ConfigureAwait(false); }
            catch (Exception exception) when (exception is not OutOfMemoryException) { }
            DiscardPendingAudio(_blocks.Reader);
            try { await _recorder.DisposeAsync().ConfigureAwait(false); }
            finally
            {
                _endpoint.Dispose();
                _stop.Dispose();
            }
        }

    }
}
