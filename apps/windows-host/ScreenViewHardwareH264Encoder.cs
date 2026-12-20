using System.Buffers.Binary;
using System.Runtime.InteropServices;
using SharpGen.Runtime;
using Vortice.Direct3D11;
using Vortice.MediaFoundation;
using static Vortice.MediaFoundation.MediaFactory;

namespace VolturaAir.Host;

internal sealed class ScreenViewHardwareH264Encoder : IScreenViewFrameEncoder
{
    private const int MaximumParameterSetBytes = 128 * 1024;
    private static readonly Guid H264VideoFormat = new(0x34363248, 0x0000, 0x0010, 0x80, 0x00, 0x00, 0xaa, 0x00, 0x38, 0x9b, 0x71);
    private readonly IMFTransform _transform;
    private readonly IMFMediaEventGenerator _events;
    private readonly ScreenViewEncoderEventReader _reader;
    private readonly IMFDXGIDeviceManager _deviceManager;
    private readonly ScreenViewEncoderControls _controls;
    private long _frameDuration;
    private int _inputRequests;
    private long _nextTimestamp;
    private byte[] _parameterSets = [];
    private bool _lengthPrefixed;
    private bool _disposed;

    public ScreenViewHardwareH264Encoder(ID3D11Device device, int width, int height, int framesPerSecond, int bitrate, bool enableOptionalControls = true)
    {
        ArgumentNullException.ThrowIfNull(device);
        if (width < 2 || height < 2 || framesPerSecond is < 1 or > 60 || bitrate <= 0)
            throw new ArgumentOutOfRangeException(nameof(width));
        Width = width & ~1;
        Height = height & ~1;
        FramesPerSecond = framesPerSecond;
        Bitrate = bitrate;
        _frameDuration = 10_000_000L / framesPerSecond;
        MFStartup(true).CheckError();
        IMFTransform? transform = null;
        IMFMediaEventGenerator? events = null;
        IMFDXGIDeviceManager? manager = null;
        ScreenViewEncoderControls? controls = null;
        try
        {
            manager = MFCreateDXGIDeviceManager();
            manager.ResetDevice(device).CheckError();
            transform = CreateTransform(manager, Width, Height, framesPerSecond, bitrate);
            controls = new ScreenViewEncoderControls(transform.NativePointer);
            if (enableOptionalControls) controls.TryConfigure(bitrate, framesPerSecond);
            events = transform.QueryInterface<IMFMediaEventGenerator>();
            transform.ProcessMessage(TMessageType.MessageNotifyBeginStreaming, 0);
            transform.ProcessMessage(TMessageType.MessageNotifyStartOfStream, 0);
            _deviceManager = manager;
            _transform = transform;
            _events = events;
            _controls = controls;
            _reader = new(_events.GetEvent, () => MFShutdownObject(_transform));
            controls = null;
            manager = null;
            transform = null;
            events = null;
        }
        catch
        {
            controls?.Dispose();
            events?.Dispose();
            if (transform is not null) MFShutdownObject(transform);
            transform?.Dispose();
            manager?.Dispose();
            MFShutdown();
            throw;
        }
    }

    public int Width { get; }
    public int Height { get; }
    public int FramesPerSecond { get; private set; }
    public int Bitrate { get; private set; }

    // A failed change leaves the transform unusable. The session replaces it
    // before submitting another frame, including when the first output is not an IDR.
    public ScreenViewRateChange ChangeRate(int framesPerSecond, int bitrate)
    {
        _transform.ProcessMessage(TMessageType.MessageCommandFlush, 0);
        if (!_reader.DiscardPendingEvents()) return ScreenViewRateChange.Unsupported;
        _transform.SetInputType(0, null!, 0);
        _transform.SetOutputType(0, null!, 0);
        SetMediaTypes(_transform, Width, Height, framesPerSecond, bitrate);
        if (!_controls.TryConfigure(bitrate, framesPerSecond)) return ScreenViewRateChange.RestartRequired;
        _inputRequests = 0;
        _parameterSets = [];
        _lengthPrefixed = false;
        _frameDuration = 10_000_000L / framesPerSecond;
        FramesPerSecond = framesPerSecond;
        Bitrate = bitrate;
        _transform.ProcessMessage(TMessageType.MessageNotifyStartOfStream, 0);
        return ScreenViewRateChange.Applied;
    }

    private static void SetMediaTypes(IMFTransform transform, int width, int height, int framesPerSecond, int bitrate)
    {
        using IMFMediaType outputType = CreateVideoType(H264VideoFormat, width, height, framesPerSecond, bitrate);
        using IMFMediaType inputType = CreateVideoType(VideoFormatGuids.NV12, width, height, framesPerSecond, 0);
        transform.SetOutputType(0, outputType, 0);
        transform.SetInputType(0, inputType, 0);
    }

    public bool TryRequestKeyFrame() => _controls.TryRequestKeyFrame();

    public bool TrySetBitrate(int bitrate)
    {
        if (!_controls.TrySetBitrate(bitrate)) return false;
        Bitrate = bitrate;
        return true;
    }

    public ScreenViewEncodedFrame Encode(ID3D11Texture2D source)
    {
        ObjectDisposedException.ThrowIf(_disposed, this);
        ArgumentNullException.ThrowIfNull(source);
        Texture2DDescription description = source.Description;
        if (description.Width != Width || description.Height != Height)
            throw new ArgumentException("The GPU surface dimensions do not match the H.264 encoder.", nameof(source));

        // Some hardware transforms wait for a timer tick before reporting output.
        // Leave Windows timing alone between frames, including a static desktop.
        using var precision = ScreenViewEncodeTimer.Request();
        ScreenViewDevelopmentTrace.Stage("encoder-input");
        long started = TimeProvider.System.GetTimestamp();
        WaitForInputRequest(started);
        using (IMFMediaBuffer buffer = MFCreateDXGISurfaceBuffer(typeof(ID3D11Texture2D).GUID, source, 0, false))
        {
            buffer.CurrentLength = checked(Width * Height * 3 / 2);
            using IMFSample sample = MFCreateSample();
            sample.AddBuffer(buffer);
            sample.SampleTime = _nextTimestamp;
            sample.SampleDuration = _frameDuration;
            _nextTimestamp += _frameDuration;
            _transform.ProcessInput(0, sample, 0);
            _inputRequests--;
        }

        while (true)
        {
            ScreenViewDevelopmentTrace.Stage("encoder-output");
            MediaEventTypes eventType = _reader.Read(started);
            if (eventType == MediaEventTypes.TransformNeedInput)
            {
                _inputRequests++;
                continue;
            }
            if (eventType != MediaEventTypes.TransformHaveOutput) continue;

            var output = new OutputDataBuffer { StreamID = 0 };
            Result result = _transform.ProcessOutput(ProcessOutputFlags.None, 1, ref output, out _);
            using IMFCollection? events = output.Events;
            using IMFSample? encodedSample = output.Sample;
            if (result == Vortice.MediaFoundation.ResultCode.TransformStreamChange)
            {
                using IMFMediaType changedType = _transform.GetOutputAvailableType(0, 0);
                _transform.SetOutputType(0, changedType, 0);
                _lengthPrefixed = false;
                RefreshParameterSets();
                continue;
            }
            result.CheckError();
            if (encodedSample is null)
                throw new ScreenViewCaptureException("encoder-failed", "The Windows H.264 encoder returned no video sample.");
            return ReadSample(encodedSample);
        }
    }

    public void Dispose()
    {
        if (_disposed) return;
        _disposed = true;
        _reader.Dispose();
        if (!_reader.Interrupted)
        {
            try { _transform.ProcessMessage(TMessageType.MessageCommandFlush, 0); }
            catch (SharpGenException) { }
            try { _transform.ProcessMessage(TMessageType.MessageNotifyEndOfStream, 0); }
            catch (SharpGenException) { }
            try { _transform.ProcessMessage(TMessageType.MessageNotifyEndStreaming, 0); }
            catch (SharpGenException) { }
            MFShutdownObject(_transform);
        }
        _events.Dispose();
        _controls.Dispose();
        _transform.Dispose();
        _deviceManager.Dispose();
        MFShutdown();
    }

    private void WaitForInputRequest(long started)
    {
        while (_inputRequests == 0)
        {
            MediaEventTypes eventType = _reader.Read(started);
            if (eventType == MediaEventTypes.TransformNeedInput) _inputRequests++;
        }
    }

    private void RefreshParameterSets()
    {
        _parameterSets = [];
        using IMFMediaType currentType = _transform.GetOutputCurrentType(0);
        byte[] configuration;
        try
        {
            configuration = currentType.GetBlob(MediaTypeAttributeKeys.MpegSequenceHeader);
        }
        catch (SharpGenException)
        {
            return;
        }
        byte[] parameterSets = ReadParameterSets(configuration);
        if (parameterSets.Length > 0) _parameterSets = ScreenViewH264ColorMetadata.Apply(parameterSets);
    }

    private static IMFTransform CreateTransform(
        IMFDXGIDeviceManager manager,
        int width,
        int height,
        int framesPerSecond,
        int bitrate)
    {
        using IMFActivateCollection activations = EnumerateHardwareEncoders();
        IEnumerable<Func<IMFTransform>> candidates = activations.Select<IMFActivate, Func<IMFTransform>>(
            activation => () => activation.ActivateObject<IMFTransform>());
        return SelectFirstCompatible(
            candidates,
            candidate =>
            {
                using IMFAttributes attributes = candidate.Attributes;
                attributes.Set(TransformAttributeKeys.TransformAsyncUnlock, 1u).CheckError();
                attributes.Set(SinkWriterAttributeKeys.LowLatency, 1u).CheckError();
                candidate.ProcessMessage(TMessageType.MessageSetD3DManager, (nuint)manager.NativePointer);
                SetMediaTypes(candidate, width, height, framesPerSecond, bitrate);
            },
            lastFailure => new ScreenViewCaptureException(
                "encoder-unavailable",
                "This Windows graphics configuration has no compatible hardware H.264 screen encoder.",
                lastFailure));
    }

    internal static T SelectFirstCompatible<T>(
        IEnumerable<Func<T>> activators,
        Action<T> configure,
        Func<Exception?, Exception> createFailure)
        where T : class, IDisposable
    {
        Exception? lastFailure = null;
        foreach (Func<T> activate in activators)
        {
            T? candidate = default;
            try
            {
                candidate = activate();
                configure(candidate);
                T configured = candidate;
                candidate = null;
                return configured;
            }
            catch (Exception ex) when (ex is SharpGenException or InvalidOperationException)
            {
                lastFailure = ex;
            }
            finally
            {
                candidate?.Dispose();
            }
        }

        throw createFailure(lastFailure);
    }

    private static IMFActivateCollection EnumerateHardwareEncoders()
    {
        var input = new RegisterTypeInfo
        {
            GuidMajorType = MediaTypeGuids.Video,
            GuidSubtype = VideoFormatGuids.NV12
        };
        var output = new RegisterTypeInfo
        {
            GuidMajorType = MediaTypeGuids.Video,
            GuidSubtype = H264VideoFormat
        };
        uint flags = (uint)(EnumFlag.EnumFlagAsyncmft | EnumFlag.EnumFlagHardware | EnumFlag.EnumFlagSortandfilter);
        return MFTEnumEx(TransformCategoryGuids.VideoEncoder, flags, input, output);
    }

    private static IMFMediaType CreateVideoType(Guid subtype, int width, int height, int framesPerSecond, int bitrate)
    {
        IMFMediaType type = MFCreateMediaType();
        try
        {
            type.Set(MediaTypeAttributeKeys.MajorType, MediaTypeGuids.Video).CheckError();
            type.Set(MediaTypeAttributeKeys.Subtype, subtype).CheckError();
            MFSetAttributeSize(type, MediaTypeAttributeKeys.FrameSize, (uint)width, (uint)height).CheckError();
            MFSetAttributeRatio(type, MediaTypeAttributeKeys.FrameRate, (uint)framesPerSecond, 1).CheckError();
            MFSetAttributeRatio(type, MediaTypeAttributeKeys.PixelAspectRatio, 1, 1).CheckError();
            type.SetEnumValue(MediaTypeAttributeKeys.InterlaceMode, VideoInterlaceMode.Progressive).CheckError();
            type.SetEnumValue(MediaTypeAttributeKeys.VideoPrimaries, VideoPrimaries.Bt709).CheckError();
            type.SetEnumValue(MediaTypeAttributeKeys.TransferFunction, VideoTransferFunction.FuncSRGB).CheckError();
            type.SetEnumValue(MediaTypeAttributeKeys.YuvMatrix, VideoTransferMatrix.Bt709).CheckError();
            type.SetEnumValue(MediaTypeAttributeKeys.VideoNominalRange, NominalRange.Range16_235).CheckError();
            if (bitrate > 0)
            {
                type.Set(MediaTypeAttributeKeys.AvgBitrate, (uint)bitrate).CheckError();
                type.Set(MediaTypeAttributeKeys.Mpeg2Profile, 66u).CheckError();
                type.Set(MediaTypeAttributeKeys.MaxKeyframeSpacing, (uint)(framesPerSecond * 2)).CheckError();
            }
            return type;
        }
        catch
        {
            type.Dispose();
            throw;
        }
    }

    private ScreenViewEncodedFrame ReadSample(IMFSample sample)
    {
        ScreenViewEncodedFrame? frame = null;
        try
        {
            using (IMFMediaBuffer buffer = sample.ConvertToContiguousBuffer())
            {
                buffer.Lock(out nint pointer, out int capacity, out int length);
                try
                {
                    if (pointer == 0 || length <= 0 || length > capacity || length > 16 * 1024 * 1024)
                        throw new ScreenViewCaptureException("encoder-failed", "The Windows H.264 encoder returned an invalid video sample.");
                    frame = new ScreenViewEncodedFrame(length, Width, Height, FramesPerSecond);
                    unsafe
                    {
                        NormalizeToAnnexB(new ReadOnlySpan<byte>(pointer.ToPointer(), length), frame.WritableBytes, ref _lengthPrefixed);
                    }
                }
                finally
                {
                    buffer.Unlock();
                }
            }

            var (hasSequence, hasPicture, keyFrame) = InspectAnnexB(frame.Bytes);
            frame.IsKeyFrame = keyFrame;
            if (hasSequence)
            {
                ReadOnlySpan<byte> header = ScreenViewH264ColorMetadata.RewriteHeader(frame.Bytes, out int consumed);
                frame.ReplacePrefix(consumed, header);
            }
            if (keyFrame && !(hasSequence && hasPicture) && _parameterSets.Length == 0)
                RefreshParameterSets();
            ApplyKeyFrameParameters(frame, hasSequence, hasPicture, ref _parameterSets);
            ScreenViewDevelopmentTrace.Encoded(keyFrame);
            return frame;
        }
        catch
        {
            frame?.Dispose();
            throw;
        }
    }

    internal static (bool HasSequence, bool HasPicture, bool KeyFrame) InspectAnnexB(ReadOnlySpan<byte> accessUnit)
    {
        uint types = 0;
        ReadOnlySpan<byte> startCode = [0, 0, 1];
        while (accessUnit.Length >= 4)
        {
            // A four-byte start code contains the same three-byte suffix.
            int prefix = accessUnit.IndexOf(startCode);
            if (prefix < 0 || prefix + 3 >= accessUnit.Length) break;
            accessUnit = accessUnit[(prefix + 3)..];
            types |= 1u << (accessUnit[0] & 0x1f);
        }
        return ((types & (1u << 7)) != 0, (types & (1u << 8)) != 0, (types & (1u << 5)) != 0);
    }

    internal static byte[] ReadParameterSets(ReadOnlySpan<byte> configuration)
    {
        if (configuration.Length > MaximumParameterSetBytes) return [];
        byte[] annexB = StartsWithAnnexB(configuration) ? configuration.ToArray() : ConvertAvcConfiguration(configuration);
        return InspectAnnexB(annexB) is (true, true, _) ? annexB : [];
    }

    internal static void ApplyKeyFrameParameters(ScreenViewEncodedFrame frame, bool hasSequence, bool hasPicture,
        ref byte[] cachedParameterSets)
    {
        if (hasSequence && hasPicture)
        {
            cachedParameterSets = ExtractInBandParameterSets(frame.Bytes);
        }
        else if (frame.IsKeyFrame && cachedParameterSets.Length > 0)
        {
            frame.ReplacePrefix(0, cachedParameterSets);
        }
    }

    private static byte[] ExtractInBandParameterSets(ReadOnlySpan<byte> accessUnit)
    {
        using var parameterSets = new MemoryStream();
        while (StartsWithAnnexB(accessUnit))
        {
            int prefixLength = accessUnit[2] == 1 ? 3 : 4;
            int end = prefixLength + ScreenViewH264ColorMetadata.NextStartCode(accessUnit[prefixLength..]);
            if (end > prefixLength && (accessUnit[prefixLength] & 0x1f) is 7 or 8)
            {
                if (end > MaximumParameterSetBytes - parameterSets.Length) return [];
                parameterSets.Write(accessUnit[..end]);
            }
            accessUnit = accessUnit[end..];
        }
        return parameterSets.ToArray();
    }

    private static byte[] ConvertAvcConfiguration(ReadOnlySpan<byte> configuration)
    {
        if (configuration.Length < 7 || configuration[0] != 1) return [];
        int offset = 5;
        int sequenceCount = configuration[offset++] & 0x1f;
        using var output = new MemoryStream();
        for (int index = 0; index < sequenceCount; index++)
        {
            if (!CopyNal(configuration, ref offset, output)) return [];
        }
        if (offset >= configuration.Length) return [];
        int pictureCount = configuration[offset++];
        for (int index = 0; index < pictureCount; index++)
        {
            if (!CopyNal(configuration, ref offset, output)) return [];
        }
        return output.ToArray();
    }

    internal static void NormalizeToAnnexB(ReadOnlySpan<byte> accessUnit, Span<byte> output, ref bool lengthPrefixed)
    {
        // A length of 256..511 looks like a three-byte start code. Once a sample
        // proves this media type uses lengths, keep parsing lengths until a format change.
        accessUnit.CopyTo(output);
        if (!lengthPrefixed && StartsWithAnnexB(accessUnit)) return;

        // Four-byte NAL lengths become four-byte start codes, so the size is unchanged.
        int offset = 0;
        while (offset + 4 <= accessUnit.Length)
        {
            uint length = BinaryPrimitives.ReadUInt32BigEndian(accessUnit.Slice(offset, 4));
            if (length == 0 || length > accessUnit.Length - offset - 4)
                throw new ScreenViewCaptureException("encoder-failed", "The Windows H.264 encoder returned invalid NAL units.");
            BinaryPrimitives.WriteUInt32BigEndian(output.Slice(offset, 4), 1);
            offset += 4 + checked((int)length);
        }
        if (offset != accessUnit.Length || accessUnit.IsEmpty)
            throw new ScreenViewCaptureException("encoder-failed", "The Windows H.264 encoder returned invalid NAL units.");
        lengthPrefixed = true;
    }

    private static bool StartsWithAnnexB(ReadOnlySpan<byte> accessUnit) =>
        accessUnit is [0, 0, 1, _, ..] or [0, 0, 0, 1, _, ..];

    private static bool CopyNal(ReadOnlySpan<byte> source, ref int offset, MemoryStream output)
    {
        if (offset + 2 > source.Length) return false;
        int length = BinaryPrimitives.ReadUInt16BigEndian(source.Slice(offset, 2));
        offset += 2;
        if (length <= 0 || offset + length > source.Length) return false;
        output.Write([0, 0, 0, 1]);
        output.Write(source.Slice(offset, length));
        offset += length;
        return true;
    }
}
