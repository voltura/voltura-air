using System.Buffers;
using System.Diagnostics;
using System.Diagnostics.CodeAnalysis;
using System.Runtime.Intrinsics;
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
    private const int SourceWidth = 1920;
    private const int SourceHeight = 1080;
    private const int SourceBytes = SourceWidth * SourceHeight * 3 / 2;
    internal const int PreviewWidth = 640;
    internal const int PreviewHeight = 360;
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
            lock (_sourceLock)
            {
                if (TryShutdown(_source)) _source = null;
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
        bool skipNextSample = false;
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
            if (skipNextSample)
            {
                skipNextSample = false;
                continue;
            }
            skipNextSample = true;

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
        // A shuffle index of 255 zeroes the upper bytes of each 32-bit sample.
        var yIndices = SampleIndices(0, 3, 6, 9);
        var uIndices = SampleIndices(0, 2, 6, 8);
        var vIndices = SampleIndices(1, 3, 7, 9);
        byte* source = (byte*)sourcePointer;
        fixed (byte* destinationStart = target)
        {
            byte* destination = destinationStart;
            for (int previewY = 0; previewY < PreviewHeight; previewY += 1)
            {
                int sourceY = previewY * 3;
                byte* yRow = source + sourceY * SourceWidth;
                byte* uvRow = source + SourceWidth * SourceHeight + (sourceY / 2) * SourceWidth;
                int previewX = 0;
                if (Vector128.IsHardwareAccelerated)
                {
                    // Four output pixels sample twelve source pixels. Leave the last group
                    // to the scalar loop so neither 16-byte load crosses the end of its row.
                    for (; previewX * 3 <= SourceWidth - Vector128<byte>.Count; previewX += 4)
                    {
                        int x = previewX * 3;
                        var y = Vector128.Load(yRow + x);
                        var uv = Vector128.Load(uvRow + x);
                        var samples = Vector128.Shuffle(y, yIndices).AsInt32();
                        var luminance = Vector128.Max(samples - Vector128.Create(16), Vector128<int>.Zero);
                        var u = Vector128.Shuffle(uv, uIndices).AsInt32() - Vector128.Create(128);
                        var v = Vector128.Shuffle(uv, vIndices).AsInt32() - Vector128.Create(128);
                        var scaled = luminance * 298 + Vector128.Create(128);
                        var blue = ClampFour(scaled + u * 516);
                        var green = ClampFour(scaled - u * 100 - v * 208);
                        var red = ClampFour(scaled + v * 409);
                        var bgra = blue | (green << 8) | (red << 16) | Vector128.Create(unchecked((int)0xff000000));
                        bgra.AsByte().Store(destination);
                        destination += 16;
                    }
                }
                for (; previewX < PreviewWidth; previewX += 1)
                {
                    int sourceX = previewX * 3;
                    int luminance = Math.Max(0, yRow[sourceX] - 16);
                    int chromaOffset = sourceX & ~1;
                    int blueChroma = uvRow[chromaOffset] - 128;
                    int redChroma = uvRow[chromaOffset + 1] - 128;
                    destination[0] = Clamp((298 * luminance + 516 * blueChroma + 128) >> 8);
                    destination[1] = Clamp((298 * luminance - 100 * blueChroma - 208 * redChroma + 128) >> 8);
                    destination[2] = Clamp((298 * luminance + 409 * redChroma + 128) >> 8);
                    destination[3] = byte.MaxValue;
                    destination += 4;
                }
            }
        }
    }

    private static Vector128<byte> SampleIndices(byte a, byte b, byte c, byte d) =>
        Vector128.Create(a, 255, 255, 255, b, 255, 255, 255, c, 255, 255, 255, d, 255, 255, 255);

    private static Vector128<int> ClampFour(Vector128<int> value) =>
        Vector128.Clamp(value >> 8, Vector128<int>.Zero, Vector128.Create(255));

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
