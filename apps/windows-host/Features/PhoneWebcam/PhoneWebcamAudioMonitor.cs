using System.Buffers;
using NAudio.CoreAudioApi;
using NAudio.Wave;

namespace VolturaAir.Host.Features.PhoneWebcam;

internal interface IPhoneWebcamAudioMonitor : IAsyncDisposable
{
    void Start();
}

internal sealed class PhoneWebcamAudioMonitor : IPhoneWebcamAudioMonitor
{
    private static readonly TimeSpan MaximumBufferedAudio = TimeSpan.FromMilliseconds(200);
    private readonly Action<string> _reportFailure;
    private readonly IPhoneWebcamAudioRecorder _capture;
    private readonly IPhoneWebcamAudioPlayer _output;
    private readonly BufferedWaveProvider _buffer;
    private readonly Lock _lifecycleGate = new();
    private readonly TaskCompletionSource _startFinished = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private Task? _disposal;
    private bool _started;
    private int _stopping;
    private int _failed;

    private PhoneWebcamAudioMonitor(
        Action<string> reportFailure,
        IPhoneWebcamAudioRecorder capture,
        IPhoneWebcamAudioPlayer output,
        BufferedWaveProvider buffer)
    {
        _reportFailure = reportFailure;
        _capture = capture;
        _output = output;
        _buffer = buffer;
        _capture.DataAvailable += OnDataAvailable;
        _capture.Stopped += OnRecordingStopped;
        _output.Stopped += OnPlaybackStopped;
    }

    internal static async Task<IPhoneWebcamAudioMonitor> CreateAsync(
        Action<string> reportFailure,
        IPhoneWebcamAudioDeviceFactory? deviceFactory = null)
    {
        IPhoneWebcamAudioDeviceFactory factory = deviceFactory ?? PhoneWebcamAudioDeviceFactory.Instance;
        IPhoneWebcamAudioRecorder capture = await factory.CreateCableRecorderAsync().ConfigureAwait(false);
        IPhoneWebcamAudioPlayer? output = null;
        try
        {
            BufferedWaveProvider buffer = CreateBuffer(capture.WaveFormat);
            output = await factory.CreateDefaultPlayerAsync(buffer).ConfigureAwait(false);
            return new PhoneWebcamAudioMonitor(reportFailure, capture, output, buffer);
        }
        catch
        {
            await TryDisposeAsync(capture).ConfigureAwait(false);
            if (output is not null) await TryDisposeAsync(output).ConfigureAwait(false);
            throw;
        }
    }

    internal static IPhoneWebcamAudioMonitor CreateForTest(
        Action<string> reportFailure,
        IPhoneWebcamAudioRecorder capture,
        IPhoneWebcamAudioPlayer output) =>
        new PhoneWebcamAudioMonitor(reportFailure, capture, output, CreateBuffer(capture.WaveFormat));

    private static BufferedWaveProvider CreateBuffer(WaveFormat format) =>
        new(format, MaximumBufferedAudio)
        {
            DiscardOnBufferOverflow = true,
            ReadFully = true
        };

    public void Start()
    {
        lock (_lifecycleGate)
        {
            ObjectDisposedException.ThrowIf(_disposal is not null, this);
            if (_started) return;
            _started = true;
        }

        try
        {
            _output.Play();
            if (Volatile.Read(ref _stopping) == 0 && Volatile.Read(ref _failed) == 0)
                _capture.Start();
        }
        catch
        {
            Interlocked.Exchange(ref _stopping, 1);
            TryStop(_capture.Stop);
            TryStop(_output.Stop);
            throw;
        }
        finally
        {
            _startFinished.TrySetResult();
        }
    }

    private void OnDataAvailable(ReadOnlySpan<byte> data, AudioClientBufferFlags flags)
    {
        if (Volatile.Read(ref _stopping) != 0 || Volatile.Read(ref _failed) != 0 || data.IsEmpty)
        {
            return;
        }

        try
        {
            int blockAlign = _buffer.WaveFormat.BlockAlign;
            int alignedLength = data.Length - data.Length % blockAlign;
            int capacity = _buffer.BufferLength - _buffer.BufferLength % blockAlign;
            int retainedLength = Math.Min(alignedLength, capacity);
            if (retainedLength == 0) return;
            data = data.Slice(alignedLength - retainedLength, retainedLength);
            if ((flags & AudioClientBufferFlags.DataDiscontinuity) != 0 ||
                data.Length > _buffer.BufferLength - _buffer.BufferedBytes)
            {
                _buffer.ClearBuffer();
            }
            if ((flags & AudioClientBufferFlags.Silent) == 0)
            {
                _buffer.AddSamples(data);
                return;
            }

            byte[] silence = ArrayPool<byte>.Shared.Rent(retainedLength);
            try
            {
                Span<byte> samples = silence.AsSpan(0, retainedLength);
                samples.Clear();
                _buffer.AddSamples(samples);
            }
            finally { ArrayPool<byte>.Shared.Return(silence); }
        }
        catch (Exception exception) when (exception is not OutOfMemoryException)
        {
            ReportFailure();
        }
    }

    private void OnRecordingStopped(object? sender, PhoneWebcamAudioStoppedEventArgs args)
    {
        if (Volatile.Read(ref _stopping) == 0)
        {
            ReportFailure();
        }
    }

    private void OnPlaybackStopped(object? sender, PhoneWebcamAudioStoppedEventArgs args)
    {
        if (Volatile.Read(ref _stopping) == 0)
        {
            ReportFailure();
        }
    }

    private void ReportFailure()
    {
        if (Volatile.Read(ref _stopping) == 0 && Interlocked.Exchange(ref _failed, 1) == 0)
        {
            _reportFailure("Audio test stopped because Windows could not continue monitoring CABLE Output.");
        }
    }

    public ValueTask DisposeAsync()
    {
        lock (_lifecycleGate)
        {
            if (_disposal is null)
            {
                Volatile.Write(ref _stopping, 1);
                if (!_started) _startFinished.TrySetResult();
                // Monitor retirement can be requested by the UI or by a device callback.
                _disposal = Task.Run(DisposeCoreAsync);
            }
            return new ValueTask(_disposal);
        }
    }

    private async Task DisposeCoreAsync()
    {
        await _startFinished.Task.ConfigureAwait(false);
        _capture.DataAvailable -= OnDataAvailable;
        _capture.Stopped -= OnRecordingStopped;
        _output.Stopped -= OnPlaybackStopped;
        TryStop(_capture.Stop);
        _buffer.ClearBuffer();
        TryStop(_output.Stop);
        await TryDisposeAsync(_capture).ConfigureAwait(false);
        await TryDisposeAsync(_output).ConfigureAwait(false);
        _buffer.ClearBuffer();
    }

    private static void TryStop(Action stop)
    {
        try
        {
            stop();
        }
        catch (Exception exception) when (exception is not OutOfMemoryException)
        {
        }
    }

    private static async ValueTask TryDisposeAsync(IAsyncDisposable disposable)
    {
        try
        {
            await disposable.DisposeAsync().ConfigureAwait(false);
        }
        catch (Exception exception) when (exception is not OutOfMemoryException)
        {
        }
    }
}
