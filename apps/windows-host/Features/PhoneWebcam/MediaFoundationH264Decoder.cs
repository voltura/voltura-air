using System.Buffers;
using System.Buffers.Binary;
using System.Runtime.InteropServices;
using SharpGen.Runtime;
using Vortice.MediaFoundation;
using static Vortice.MediaFoundation.MediaFactory;

namespace VolturaAir.Host.Features.PhoneWebcam;

internal sealed partial class MediaFoundationH264Decoder : IDisposable
{
    internal const int Width = 1920;
    internal const int Height = 1080;
    internal const int FrameBytes = Width * Height * 3 / 2;
    private const int Maximum1080pDecoderBytes = Width * 1088 * 3 / 2;
    private const int MaximumDecodedDimension = Nv12FrameComposer.MaximumDimension;
    private const int MaximumDecodedStride = 8192;
    private const int MaximumDecodedBytes = MaximumDecodedStride * MaximumDecodedDimension * 3 / 2;
    private const int MaximumConsecutiveFormatChanges = 8;
    private const int MaximumConsecutiveEmptyOutputs = 8;
    private const int SampleDuration = 10_000_000 / 30;
    private const uint ClsctxInprocServer = 1;
    private static readonly Guid MicrosoftH264Decoder = new("62CE7E72-4C71-4D20-B15D-452831A87D9D");
    private static readonly Guid H264VideoFormat = new(0x34363248, 0x0000, 0x0010, 0x80, 0x00, 0x00, 0xaa, 0x00, 0x38, 0x9b, 0x71);
    private readonly IMFTransform _decoder;
    private readonly Func<int, IMFMediaBuffer> _allocateOutputBuffer;
    private readonly int _minimumInputBytes;
    private IMFMediaBuffer? _callerOutputBuffer;
    private IMFSample? _callerOutputSample;
    private int _callerOutputCapacity;
    private long _sampleTime;
    private int _decodedWidth = Width;
    private int _decodedHeight = Height;
    private int _decodedStride = Width;
    private int _visibleWidth = Width;
    private int _visibleHeight = Height;
    private int _visibleLeft;
    private int _visibleTop;
    private bool _decodedLayoutReported;
    private bool _disposed;

    internal (int Width, int Height) DecodedSize => (_decodedWidth, _decodedHeight);
    internal (int Width, int Height) VisibleSize => (_visibleWidth, _visibleHeight);
    internal int OutputBufferAllocationCount { get; private set; }

    internal MediaFoundationH264Decoder(Func<int, IMFMediaBuffer>? allocateOutputBuffer = null)
    {
        _allocateOutputBuffer = allocateOutputBuffer ?? (static length => MFCreateMemoryBuffer(length));
        MFStartup(true).CheckError();
        IMFTransform? transform = null;
        try
        {
            _decoder = transform = CreateMicrosoftH264Decoder();
            using (IMFAttributes decoderAttributes = _decoder.Attributes)
                decoderAttributes.Set(SinkWriterAttributeKeys.LowLatency, 1u).CheckError();
            using IMFMediaType inputType = CreateH264InputType();
            _decoder.SetInputType(0, inputType, 0);
            using IMFMediaType outputType = GetNv12OutputType();
            _decoder.SetOutputType(0, outputType, 0);
            _minimumInputBytes = _decoder.GetInputStreamInfo(0).Size;
            if (_minimumInputBytes < 0 || _minimumInputBytes > H264RtpDepacketizer.MaximumAccessUnitBytes)
                throw new InvalidOperationException("The H.264 decoder requested an oversized input buffer.");
            _decoder.ProcessMessage(TMessageType.MessageNotifyBeginStreaming, UIntPtr.Zero);
            _decoder.ProcessMessage(TMessageType.MessageNotifyStartOfStream, UIntPtr.Zero);
        }
        catch
        {
            try { transform?.Dispose(); }
            finally { MFShutdown(); }
            throw;
        }
    }

    internal byte[]? Decode(ReadOnlySpan<byte> annexBAccessUnit)
    {
        ObjectDisposedException.ThrowIf(_disposed, this);
        if (annexBAccessUnit.IsEmpty || annexBAccessUnit.Length > H264RtpDepacketizer.MaximumAccessUnitBytes)
            throw new ArgumentException("The H.264 access unit is empty or too large.", nameof(annexBAccessUnit));

        byte[]? latestFrame = null;

        try
        {
            using IMFMediaBuffer inputBuffer = MFCreateMemoryBuffer(Math.Max(annexBAccessUnit.Length, _minimumInputBytes));
            inputBuffer.Lock(out nint inputPointer, out int inputCapacity, out _);
            try
            {
                if (inputPointer == 0 || inputCapacity < annexBAccessUnit.Length)
                    throw new InvalidOperationException("The H.264 decoder input buffer cannot hold the access unit.");
                unsafe { annexBAccessUnit.CopyTo(new Span<byte>(inputPointer.ToPointer(), annexBAccessUnit.Length)); }
            }
            finally { inputBuffer.Unlock(); }
            inputBuffer.CurrentLength = annexBAccessUnit.Length;

            using IMFSample inputSample = MFCreateSample();
            inputSample.AddBuffer(inputBuffer);
            inputSample.SampleTime = _sampleTime;
            inputSample.SampleDuration = SampleDuration;
            _sampleTime += SampleDuration;
            try
            {
                _decoder.ProcessInput(0, inputSample, 0);
            }
            catch (SharpGenException exception) when (exception.ResultCode == ResultCode.Notaccepting)
            {
                latestFrame = DrainOutput();
                _decoder.ProcessInput(0, inputSample, 0);
            }

            byte[]? currentFrame = DrainOutput();
            if (currentFrame is null) return latestFrame;
            ReturnFrame(latestFrame);
            return currentFrame;
        }
        catch
        {
            ReturnFrame(latestFrame);
            throw;
        }
    }

    internal void Flush()
    {
        ObjectDisposedException.ThrowIf(_disposed, this);
        _decoder.ProcessMessage(TMessageType.MessageCommandFlush, UIntPtr.Zero);
        _decoder.ProcessMessage(TMessageType.MessageNotifyStartOfStream, UIntPtr.Zero);
    }

    private byte[]? DrainOutput()
    {
        byte[]? latestFrame = null;
        int consecutiveFormatChanges = 0;
        int consecutiveEmptyOutputs = 0;
        try
        {
            while (true)
            {
                OutputStreamInfo streamInfo = _decoder.GetOutputStreamInfo(0);
                bool decoderProvidesSample = (streamInfo.Flags & (int)OutputStreamInfoFlags.OutputStreamProvidesSamples) != 0;
                IMFSample? callerSample = decoderProvidesSample
                    ? null
                    : GetCallerOutputSample(Math.Max(Maximum1080pDecoderBytes, streamInfo.Size));
                var output = new OutputDataBuffer { StreamID = 0, Sample = callerSample };
                Result result = _decoder.ProcessOutput(ProcessOutputFlags.None, 1, ref output, out _);
                using IMFCollection? events = output.Events;
                using IMFSample? ownedSample = decoderProvidesSample ? output.Sample : null;
                if (result == ResultCode.TransformStreamChange)
                {
                    if (++consecutiveFormatChanges > MaximumConsecutiveFormatChanges)
                        throw new InvalidOperationException("The H.264 decoder could not settle on an output format.");
                    using IMFMediaType outputType = GetNv12OutputType();
                    UpdateDecodedLayout(outputType);
                    continue;
                }
                if (result == ResultCode.TransformNeedMoreInput) return latestFrame;
                result.CheckError();
                const int noSample = (int)OutputDataBufferFlags.OutputDataBufferNoSample;
                if ((output.Status & noSample) == noSample)
                {
                    if (++consecutiveEmptyOutputs > MaximumConsecutiveEmptyOutputs)
                        throw new InvalidOperationException("The H.264 decoder stopped producing output samples.");
                    continue;
                }
                consecutiveFormatChanges = 0;
                consecutiveEmptyOutputs = 0;

                using IMFMediaBuffer? contiguous = ownedSample?.ConvertToContiguousBuffer();
                // The caller sample already has exactly one contiguous buffer.
                IMFMediaBuffer decodedBuffer = contiguous ?? (callerSample is not null ? _callerOutputBuffer : null) ??
                    throw new InvalidOperationException("The H.264 decoder returned no output sample.");
                byte[] frame = ComposeFrame(decodedBuffer);
                ReturnFrame(latestFrame);
                latestFrame = frame;
            }
        }
        catch
        {
            ReturnFrame(latestFrame);
            throw;
        }
    }

    private byte[] ComposeFrame(IMFMediaBuffer buffer)
    {
        byte[] frame = ArrayPool<byte>.Shared.Rent(FrameBytes);
        try
        {
            buffer.Lock(out nint pointer, out int capacity, out int currentLength);
            try
            {
                int required = checked(_decodedStride * _decodedHeight * 3 / 2);
                if (pointer == 0 || currentLength < required || currentLength > capacity)
                    throw new InvalidOperationException($"The H.264 decoder returned an invalid NV12 frame ({currentLength} bytes; expected at least {required}).");
                if (!_decodedLayoutReported)
                {
                    string aperture = _visibleWidth == _decodedWidth && _visibleHeight == _decodedHeight
                        ? ""
                        : $"; visible {_visibleWidth}x{_visibleHeight}";
                    Console.WriteLine($"Decoder output: {_decodedWidth}x{_decodedHeight} NV12{aperture}; stride {_decodedStride}; sample bytes {currentLength}.");
                    _decodedLayoutReported = true;
                }
                // The native view cannot escape the buffer's lock lifetime.
                unsafe
                {
                    Nv12FrameComposer.FitIntoCanvas(
                        new ReadOnlySpan<byte>(pointer.ToPointer(), currentLength),
                        _visibleWidth,
                        _visibleHeight,
                        _decodedStride,
                        _visibleLeft,
                        _visibleTop,
                        _decodedHeight,
                        frame.AsSpan(0, FrameBytes),
                        Width,
                        Height);
                }
            }
            finally { buffer.Unlock(); }
            return frame;
        }
        catch
        {
            ReturnFrame(frame);
            throw;
        }
    }

    internal static void ReturnFrame(byte[]? frame)
    {
        if (frame is not null) ArrayPool<byte>.Shared.Return(frame);
    }

    private IMFSample GetCallerOutputSample(int requiredBytes)
    {
        if (requiredBytes > MaximumDecodedBytes)
            throw new InvalidOperationException("The H.264 decoder requested an oversized output buffer.");
        if (_callerOutputBuffer is null || _callerOutputCapacity < requiredBytes)
        {
            IMFMediaBuffer buffer = _allocateOutputBuffer(requiredBytes);
            IMFSample? sample = null;
            try
            {
                sample = MFCreateSample();
                sample.AddBuffer(buffer);
            }
            catch
            {
                try { sample?.Dispose(); }
                finally { buffer.Dispose(); }
                throw;
            }

            IMFSample? retiredSample = _callerOutputSample;
            IMFMediaBuffer? retiredBuffer = _callerOutputBuffer;
            _callerOutputSample = sample;
            _callerOutputBuffer = buffer;
            _callerOutputCapacity = requiredBytes;
            OutputBufferAllocationCount++;
            try { retiredSample?.Dispose(); }
            finally { retiredBuffer?.Dispose(); }
        }

        _callerOutputBuffer.CurrentLength = 0;
        return _callerOutputSample!;
    }

    private void UpdateDecodedLayout(IMFMediaType outputType)
    {
        if (outputType.GetGUID(MediaTypeAttributeKeys.Subtype) != VideoFormatGuids.NV12)
            throw new InvalidOperationException("The H.264 decoder changed to a non-NV12 output type.");
        ulong packedSize = outputType.GetUInt64(MediaTypeAttributeKeys.FrameSize);
        uint width = (uint)(packedSize >> 32);
        uint height = (uint)packedSize;
        if (width is 0 or > MaximumDecodedDimension || height is 0 or > MaximumDecodedDimension ||
            (width & 1) != 0 || (height & 1) != 0)
            throw new InvalidOperationException("The H.264 decoder returned invalid NV12 dimensions.");
        uint stride;
        try
        {
            stride = outputType.GetUInt32(MediaTypeAttributeKeys.DefaultStride);
        }
        catch (SharpGenException)
        {
            stride = width;
        }
        if (stride < width || stride > MaximumDecodedStride)
            throw new InvalidOperationException("The H.264 decoder returned an invalid NV12 stride.");
        (int left, int top, int visibleWidth, int visibleHeight) = ReadDisplayAperture(outputType, (int)width, (int)height);
        _decoder.SetOutputType(0, outputType, 0);
        if (width != _decodedWidth || height != _decodedHeight || stride != _decodedStride ||
            visibleWidth != _visibleWidth || visibleHeight != _visibleHeight)
            _decodedLayoutReported = false;
        (_decodedWidth, _decodedHeight, _decodedStride) = ((int)width, (int)height, (int)stride);
        (_visibleLeft, _visibleTop, _visibleWidth, _visibleHeight) = (left, top, visibleWidth, visibleHeight);
    }

    private static (int Left, int Top, int Width, int Height) ReadDisplayAperture(
        IMFMediaType outputType, int decodedWidth, int decodedHeight)
    {
        foreach (Guid key in new[]
                 {
                     MediaTypeAttributeKeys.MinimumDisplayAperture,
                     MediaTypeAttributeKeys.GeometricAperture,
                     MediaTypeAttributeKeys.PanScanAperture
                 })
        {
            try
            {
                byte[] value = outputType.GetBlob(key);
                if (value.Length < 16) continue;
                int left = BinaryPrimitives.ReadInt16LittleEndian(value.AsSpan(0));
                int top = BinaryPrimitives.ReadInt16LittleEndian(value.AsSpan(4));
                int width = BinaryPrimitives.ReadInt32LittleEndian(value.AsSpan(8));
                int height = BinaryPrimitives.ReadInt32LittleEndian(value.AsSpan(12));
                if (left >= 0 && top >= 0 && width > 0 && height > 0 &&
                    (left & 1) == 0 && (top & 1) == 0 && (width & 1) == 0 && (height & 1) == 0 &&
                    width <= decodedWidth - left && height <= decodedHeight - top)
                {
                    return (left, top, width, height);
                }
            }
            catch (SharpGenException) { }
        }
        return (0, 0, decodedWidth, decodedHeight);
    }

    private static IMFMediaType CreateH264InputType()
    {
        IMFMediaType type = MFCreateMediaType();
        try
        {
            type.Set(MediaTypeAttributeKeys.MajorType, MediaTypeGuids.Video).CheckError();
            type.Set(MediaTypeAttributeKeys.Subtype, H264VideoFormat).CheckError();
            MFSetAttributeRatio(type, MediaTypeAttributeKeys.FrameRate, 30, 1).CheckError();
            type.SetEnumValue(MediaTypeAttributeKeys.InterlaceMode, VideoInterlaceMode.MixedInterlaceOrProgressive).CheckError();
            MFSetAttributeRatio(type, MediaTypeAttributeKeys.PixelAspectRatio, 1, 1).CheckError();
            return type;
        }
        catch
        {
            type.Dispose();
            throw;
        }
    }

    private static IMFTransform CreateMicrosoftH264Decoder()
    {
        Guid interfaceId = typeof(IMFTransform).GUID;
        int result = CoCreateInstance(MicrosoftH264Decoder, 0, ClsctxInprocServer, interfaceId, out nint pointer);
        new Result(result).CheckError();
        return new IMFTransform(pointer);
    }

    [LibraryImport("ole32.dll")]
    private static partial int CoCreateInstance(
        in Guid classId,
        nint outer,
        uint context,
        in Guid interfaceId,
        out nint instance);

    private IMFMediaType GetNv12OutputType()
    {
        for (int typeIndex = 0; typeIndex < 32; ++typeIndex)
        {
            IMFMediaType candidate;
            try
            {
                candidate = _decoder.GetOutputAvailableType(0, typeIndex);
            }
            catch (SharpGenException)
            {
                break;
            }
            bool selected = false;
            try
            {
                selected = candidate.GetGUID(MediaTypeAttributeKeys.Subtype) == VideoFormatGuids.NV12;
                if (selected) return candidate;
            }
            finally
            {
                if (!selected) candidate.Dispose();
            }
        }
        throw new NotSupportedException("The Windows H.264 decoder exposes no NV12 output type.");
    }

    public void Dispose()
    {
        if (_disposed) return;
        _disposed = true;
        try
        {
            _decoder.ProcessMessage(TMessageType.MessageNotifyEndOfStream, UIntPtr.Zero);
            _decoder.ProcessMessage(TMessageType.MessageNotifyEndStreaming, UIntPtr.Zero);
        }
        catch (SharpGenException) { }
        try { _decoder.Dispose(); }
        finally
        {
            try { _callerOutputSample?.Dispose(); }
            finally
            {
                try { _callerOutputBuffer?.Dispose(); }
                finally { MFShutdown(); }
            }
        }
    }
}
