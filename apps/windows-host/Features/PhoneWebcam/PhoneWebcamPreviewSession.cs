using System.Buffers;
using System.Diagnostics;
using System.Diagnostics.CodeAnalysis;
using System.Numerics;
using SharpGen.Runtime;
using Vortice.MediaFoundation;
using static Vortice.MediaFoundation.MediaFactory;

namespace VolturaAir.Host.Features.PhoneWebcam;

internal sealed class PhoneWebcamPreviewFrame : IDisposable
{
    private byte[]? _buffer;

    internal PhoneWebcamPreviewFrame(byte[] buffer)
    {
        _buffer = buffer;
    }

    internal byte[] Buffer => _buffer ?? throw new ObjectDisposedException(nameof(PhoneWebcamPreviewFrame));

    public void Dispose()
    {
        byte[]? buffer = Interlocked.Exchange(ref _buffer, null);
        if (buffer is not null)
        {
            ArrayPool<byte>.Shared.Return(buffer);
        }
    }
}

internal interface IPhoneWebcamPreviewSession : IDisposable
{
    Task StopAsync();
}

[SuppressMessage("Usage", "CA2213:Disposable fields should be disposed", Justification = "Dispose cancels capture and a worker continuation disposes the cancellation source after the worker stops using its token.")]
internal sealed class PhoneWebcamPreviewSession : IPhoneWebcamPreviewSession
{
    private const string CameraName = "Voltura Air Webcam";
    private const int ExactCameraNamePriority = 3;
    private static readonly TimeSpan PreviewSampleTimeout = TimeSpan.FromSeconds(5);
    private static readonly TimeSpan ReaderStopGracePeriod = TimeSpan.FromMilliseconds(500);
    private const int SourceWidth = 1920;
    private const int SourceHeight = 1080;
    private const int SourceBytes = SourceWidth * SourceHeight * 3 / 2;
    internal const int PreviewWidth = SourceWidth / 2;
    internal const int PreviewHeight = SourceHeight / 2;
    internal const int PreviewStride = PreviewWidth * 4;
    private const int PreviewBytes = PreviewStride * PreviewHeight;

    private readonly Action<PhoneWebcamPreviewFrame> _publish;
    private readonly Action<string> _reportFailure;
    private readonly CancellationTokenSource _shutdown = new();
    private readonly Lock _sourceLock = new();
    private readonly Lock _stopLock = new();
    private readonly Task _worker;
    private IMFMediaSource? _source;
    private Task? _stopTask;

    internal PhoneWebcamPreviewSession(
        Action<PhoneWebcamPreviewFrame> publish,
        Action<string> reportFailure)
    {
        _publish = publish;
        _reportFailure = reportFailure;
        _worker = Task.Run(Capture);
    }

    public void Dispose() => _ = StopAsync();

    public Task StopAsync()
    {
        lock (_stopLock)
        {
            if (_stopTask is not null)
            {
                return _stopTask;
            }

            _stopTask = Task.Run(CompleteStopAsync);
            return _stopTask;
        }
    }

    private async Task CompleteStopAsync()
    {
        try
        {
            await _shutdown.CancelAsync().ConfigureAwait(false);
            // Let the reader finish its in-flight sample and release it before shutting
            // down the source. Shutting down during ReadSample can strand that read.
            if (await Task.WhenAny(_worker, Task.Delay(ReaderStopGracePeriod)).ConfigureAwait(false) != _worker)
            {
                lock (_sourceLock)
                {
                    if (TryShutdown(_source)) _source = null;
                }
            }
            await _worker.ConfigureAwait(false);
        }
        finally
        {
            _shutdown.Dispose();
        }
    }

    private void Capture()
    {
        try
        {
            CaptureCore(_shutdown.Token);
        }
        catch (OperationCanceledException)
        {
        }
        catch (Exception exception) when (exception is not OutOfMemoryException)
        {
            if (!_shutdown.IsCancellationRequested)
                _reportFailure($"Voltura Air could not open its Windows camera preview: {exception.Message}");
        }
    }

    private void CaptureCore(CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        MFStartup(true).CheckError();
        try
        {
            using IMFActivateCollection devices = MFEnumVideoDeviceSources();
            IMFActivate activate = FindLocalCamera(devices)
                ?? throw new InvalidOperationException("Voltura Air Webcam is not available to Windows camera consumers.");
            cancellationToken.ThrowIfCancellationRequested();
            using IMFMediaSource source = activate.ActivateObject<IMFMediaSource>();
            bool publishedSource = false;
            try
            {
                SetSource(source, cancellationToken);
                publishedSource = true;
                using IMFAttributes attributes = MFCreateAttributes(2);
                attributes.Set(SourceReaderAttributeKeys.EnableVideoProcessing, false).CheckError();
                attributes.Set(SourceReaderAttributeKeys.DisconnectMediasourceOnShutdown, true).CheckError();
                using IMFSourceReader reader = MFCreateSourceReaderFromMediaSource(source, attributes);
                using IMFMediaType requestedType = CreateCaptureType();
                reader.SetCurrentMediaType(SourceReaderIndex.FirstVideoStream, requestedType);
                ValidateCurrentCaptureType(reader);
                CaptureFrames(reader, cancellationToken);
            }
            finally
            {
                lock (_sourceLock)
                {
                    if (!publishedSource || ReferenceEquals(_source, source)) TryShutdown(source);
                    _source = null;
                }
            }
        }
        finally
        {
            MFShutdown();
        }
    }

    private void SetSource(IMFMediaSource source, CancellationToken cancellationToken)
    {
        lock (_sourceLock)
        {
            cancellationToken.ThrowIfCancellationRequested();
            _source = source;
        }
    }

    private void CaptureFrames(IMFSourceReader reader, CancellationToken cancellationToken)
    {
        long lastSampleAt = Stopwatch.GetTimestamp();
        while (true)
        {
            cancellationToken.ThrowIfCancellationRequested();
            using IMFSample? sample = reader.ReadSample(
                SourceReaderIndex.FirstVideoStream,
                SourceReaderControlFlag.None,
                out _,
                out SourceReaderFlag flags,
                out _);
            cancellationToken.ThrowIfCancellationRequested();
            ValidateCaptureFlags(flags);
            if ((flags & SourceReaderFlag.CurrentMediaTypeChanged) != 0)
                ValidateCurrentCaptureType(reader);
            if (sample is null)
            {
                if (Stopwatch.GetElapsedTime(lastSampleAt) >= PreviewSampleTimeout)
                {
                    throw new InvalidOperationException("The Windows camera did not send a preview frame.");
                }
                // Some readers return empty stream ticks without blocking on the next frame.
                cancellationToken.WaitHandle.WaitOne(TimeSpan.FromMilliseconds(10));
                continue;
            }
            lastSampleAt = Stopwatch.GetTimestamp();

            using IMFMediaBuffer buffer = sample.ConvertToContiguousBuffer();
            byte[]? preview = null;
            PhoneWebcamPreviewFrame? frame = null;
            try
            {
                buffer.Lock(out nint pointer, out int capacity, out int length);
                try
                {
                    if (pointer == 0 || length != SourceBytes || capacity < SourceBytes)
                    {
                        throw new InvalidOperationException(
                            $"The Windows camera returned an invalid NV12 buffer ({length} bytes; expected {SourceBytes}).");
                    }

                    preview = ArrayPool<byte>.Shared.Rent(PreviewBytes);
                    ConvertNv12ToPreview(pointer, preview);
                }
                finally
                {
                    buffer.Unlock();
                }

                cancellationToken.ThrowIfCancellationRequested();
                frame = new PhoneWebcamPreviewFrame(preview);
                preview = null;
                _publish(frame);
                frame = null;
            }
            finally
            {
                frame?.Dispose();
                if (preview is not null)
                {
                    ArrayPool<byte>.Shared.Return(preview);
                }
            }
        }
    }

    private static IMFActivate? FindLocalCamera(IMFActivateCollection devices)
    {
        IMFActivate? candidate = null;
        int bestPriority = 0;
        foreach (IMFActivate device in devices)
        {
            int priority = GetLocalCameraNamePriority(device.FriendlyName);
            if (priority == ExactCameraNamePriority) return device;
            if (priority > bestPriority)
            {
                candidate = device;
                bestPriority = priority;
            }
        }
        return candidate;
    }

    internal static int GetLocalCameraNamePriority(string? name) => name switch
    {
        CameraName => ExactCameraNamePriority,
        CameraName + " (Windows Virtual Camera)" => 2,
        { } value when value.StartsWith(CameraName + " (", StringComparison.Ordinal) &&
            !value.EndsWith(" (redirected)", StringComparison.OrdinalIgnoreCase) => 1,
        _ => 0
    };

    internal static void ValidateCaptureFlags(SourceReaderFlag flags)
    {
        if ((flags & SourceReaderFlag.Error) != 0)
            throw new InvalidOperationException("The Windows camera consumer reported a capture error.");
        if ((flags & SourceReaderFlag.EndOfStream) != 0)
            throw new InvalidOperationException("The Windows camera stopped sending preview frames.");
    }

    private static void ValidateCurrentCaptureType(IMFSourceReader reader)
    {
        using IMFMediaType currentType = reader.GetCurrentMediaType(SourceReaderIndex.FirstVideoStream);
        ValidateCaptureType(currentType.GetGUID(MediaTypeAttributeKeys.Subtype),
            currentType.GetUInt64(MediaTypeAttributeKeys.FrameSize));
    }

    internal static void ValidateCaptureType(Guid subtype, ulong frameSize)
    {
        const ulong expectedSize = ((ulong)SourceWidth << 32) | SourceHeight;
        if (subtype != VideoFormatGuids.NV12 || frameSize != expectedSize)
            throw new InvalidOperationException("The Windows camera did not provide the expected 1920 × 1080 NV12 preview format.");
    }

    private static IMFMediaType CreateCaptureType()
    {
        IMFMediaType type = MFCreateMediaType();
        try
        {
            type.Set(MediaTypeAttributeKeys.MajorType, MediaTypeGuids.Video).CheckError();
            type.Set(MediaTypeAttributeKeys.Subtype, VideoFormatGuids.NV12).CheckError();
            MFSetAttributeSize(type, MediaTypeAttributeKeys.FrameSize, SourceWidth, SourceHeight).CheckError();
            MFSetAttributeRatio(type, MediaTypeAttributeKeys.FrameRate, 30, 1).CheckError();
            return type;
        }
        catch
        {
            type.Dispose();
            throw;
        }
    }

    internal static unsafe void ConvertNv12ToPreview(nint sourcePointer, byte[] target)
    {
        ArgumentOutOfRangeException.ThrowIfZero(sourcePointer);
        if (target.Length < PreviewBytes) throw new ArgumentException("The preview buffer is too small.", nameof(target));
        // A preview pixel covers exactly one NV12 chroma pair and four luma samples.
        byte* source = (byte*)sourcePointer;
        fixed (byte* destinationStart = target)
        {
            byte* destination = destinationStart;
            for (int row = 0; row < PreviewHeight; row++)
            {
                byte* upper = source + 2 * row * SourceWidth;
                byte* lower = upper + SourceWidth;
                byte* uv = source + SourceWidth * SourceHeight + row * SourceWidth;
                int x = 0;
                if (Vector.IsHardwareAccelerated && BitConverter.IsLittleEndian)
                {
                    for (; x <= SourceWidth - Vector<byte>.Count; x += Vector<byte>.Count)
                    {
                        var a = Vector.AsVectorUInt16(Vector.Load(upper + x));
                        var b = Vector.AsVectorUInt16(Vector.Load(lower + x));
                        var chroma = Vector.AsVectorUInt16(Vector.Load(uv + x));
                        var mask = new Vector<ushort>(255);
                        var mean = ((a & mask) + (a >> 8) + (b & mask) + (b >> 8) + new Vector<ushort>(2)) >> 2;
                        Vector.Widen(Vector.AsVectorInt16(Vector.Max(mean, new Vector<ushort>(16))), out var y0, out var y1);
                        Vector.Widen(Vector.AsVectorInt16(chroma & mask), out var u0, out var u1);
                        Vector.Widen(Vector.AsVectorInt16(chroma >> 8), out var v0, out var v1);
                        ConvertPixels(y0, u0, v0).Store(destination);
                        destination += Vector<byte>.Count;
                        ConvertPixels(y1, u1, v1).Store(destination);
                        destination += Vector<byte>.Count;
                    }
                }
                for (; x < SourceWidth; x += 2)
                {
                    int mean = (upper[x] + upper[x + 1] + lower[x] + lower[x + 1] + 2) >> 2;
                    int luminance = Math.Max(0, mean - 16);
                    int blueChroma = uv[x] - 128;
                    int redChroma = uv[x + 1] - 128;
                    destination[0] = Clamp((298 * luminance + 516 * blueChroma + 128) >> 8);
                    destination[1] = Clamp((298 * luminance - 100 * blueChroma - 208 * redChroma + 128) >> 8);
                    destination[2] = Clamp((298 * luminance + 409 * redChroma + 128) >> 8);
                    destination[3] = byte.MaxValue;
                    destination += 4;
                }
            }
        }

        static Vector<byte> ConvertPixels(Vector<int> y, Vector<int> u, Vector<int> v)
        {
            var scaled = y * 298 + new Vector<int>(128 - 16 * 298);
            u -= new Vector<int>(128);
            v -= new Vector<int>(128);
            var blue = ToByte(scaled + u * 516);
            var green = ToByte(scaled - u * 100 - v * 208);
            var red = ToByte(scaled + v * 409);
            return Vector.AsVectorByte(blue | (green << 8) | (red << 16) | new Vector<int>(unchecked((int)0xff000000)));
        }

        static Vector<int> ToByte(Vector<int> value) =>
            Vector.Clamp(value >> 8, Vector<int>.Zero, new Vector<int>(255));
    }

    private static byte Clamp(int value) => (byte)Math.Clamp(value, byte.MinValue, byte.MaxValue);

    private static bool TryShutdown(IMFMediaSource? source)
    {
        if (source is null)
        {
            return true;
        }

        try
        {
            source.Shutdown();
        }
        catch (SharpGenException exception) when (exception.ResultCode == ResultCode.Shutdown)
        {
        }
        catch (Exception exception) when (exception is not OutOfMemoryException)
        {
            Console.Error.WriteLine("Voltura Air Phone webcam preview source shutdown failed ({0}).", exception.GetType().Name);
            return false;
        }
        return true;
    }
}
