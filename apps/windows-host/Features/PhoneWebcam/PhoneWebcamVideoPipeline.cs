using System.Buffers;
using System.Threading.Channels;
using System.Diagnostics.CodeAnalysis;

namespace VolturaAir.Host.Features.PhoneWebcam;

internal sealed record PhoneWebcamVideoQuality(int Width, int Height);

[SuppressMessage("Reliability", "CA2000:Dispose objects before losing scope", Justification = "The publication callback takes ownership of every PhoneWebcamFrame and either queues or disposes it.")]
internal sealed class PhoneWebcamVideoPipeline : IAsyncDisposable
{
    private readonly Channel<EncodedAccessUnit> _accessUnits = Channel.CreateBounded<EncodedAccessUnit>(
        new BoundedChannelOptions(1)
        {
            FullMode = BoundedChannelFullMode.DropOldest,
            SingleReader = true,
            SingleWriter = false
        });
    private readonly Action<PhoneWebcamFrame> _publish;
    private readonly Lock _lifecycleGate = new();
    private readonly PhoneWebcamFrameSequence _frameSequence;
    private readonly CancellationTokenSource _shutdown = new();
    private Task _worker = Task.CompletedTask;
    private Task? _disposal;
    private byte[]? _sequenceParameterSet;
    private byte[]? _pictureParameterSet;
    private int _lastWidth;
    private int _lastHeight;
    private ulong _submittedAccessUnits;
    private bool _waitingForKeyFrame = true;
    private bool _started;
    private bool _stopped;

    internal PhoneWebcamVideoPipeline(Action<PhoneWebcamFrame> publish, PhoneWebcamFrameSequence frameSequence)
    {
        _publish = publish;
        _frameSequence = frameSequence;
    }

    internal event EventHandler? KeyFrameRequested;
    internal event EventHandler? Failed;
    internal event Action<PhoneWebcamVideoQuality>? QualityChanged;

    internal ulong AllocateFrameSequence() => _frameSequence.Next();

    internal void Start()
    {
        lock (_lifecycleGate)
        {
            ObjectDisposedException.ThrowIf(_disposal is not null, this);
            if (_started)
            {
                throw new InvalidOperationException("The Phone webcam decoder pipeline is already running.");
            }
            _started = true;
            _worker = Task.Run(() => DecodeAsync(_shutdown.Token));
        }
    }

    internal void Submit(byte[] accessUnit, uint rtpTimestamp, bool discontinuity = false)
    {
        ArgumentNullException.ThrowIfNull(accessUnit);
        lock (_lifecycleGate)
        {
            if (_disposal is not null || _stopped) return;
            AccessUnitLayout layout = UpdateParameterSets(accessUnit);
            // Configuration NALs can be sent separately from the first IDR.
            // Carry their snapshot with the frame even if the original record is displaced.
            _accessUnits.Writer.TryWrite(new EncodedAccessUnit(
                accessUnit, rtpTimestamp, ++_submittedAccessUnits, discontinuity,
                layout, new CodecConfiguration(_sequenceParameterSet, _pictureParameterSet)));
        }
    }

    public ValueTask DisposeAsync()
    {
        lock (_lifecycleGate)
        {
            return new ValueTask(_disposal ??= DisposeCoreAsync());
        }
    }

    private async Task DisposeCoreAsync()
    {
        _accessUnits.Writer.TryComplete();
        try
        {
            await _shutdown.CancelAsync().ConfigureAwait(false);
        }
        finally
        {
            try { await _worker.ConfigureAwait(false); }
            finally
            {
                // A pipeline may be retired before its worker starts.
                StopAcceptingAccessUnits();
                _shutdown.Dispose();
            }
        }
    }

    private async Task DecodeAsync(CancellationToken cancellationToken)
    {
        try
        {
            using var decoder = new MediaFoundationH264Decoder();
            ulong previousAccessUnit = 0;
            while (await _accessUnits.Reader.WaitToReadAsync(cancellationToken).ConfigureAwait(false))
            {
                while (_accessUnits.Reader.TryRead(out EncodedAccessUnit accessUnit))
                {
                    cancellationToken.ThrowIfCancellationRequested();
                    if (!_waitingForKeyFrame && (accessUnit.Discontinuity || accessUnit.Sequence != previousAccessUnit + 1))
                        RecoverDecoder(decoder);
                    previousAccessUnit = accessUnit.Sequence;

                    byte[] decoderInput = accessUnit.Bytes;
                    if (_waitingForKeyFrame)
                    {
                        if (!accessUnit.Layout.HasKeyFrame)
                        {
                            KeyFrameRequested?.Invoke(this, EventArgs.Empty);
                            continue;
                        }

                        byte[]? configured = AddRequiredParameterSets(accessUnit);
                        if (configured is null)
                        {
                            KeyFrameRequested?.Invoke(this, EventArgs.Empty);
                            continue;
                        }

                        decoderInput = configured;
                    }

                    byte[]? frame;
                    try
                    {
                        frame = decoder.Decode(decoderInput);
                    }
                    catch (Exception exception) when (exception is InvalidOperationException or ArgumentException or SharpGen.Runtime.SharpGenException)
                    {
                        RecoverDecoder(decoder);
                        KeyFrameRequested?.Invoke(this, EventArgs.Empty);
                        continue;
                    }

                    _waitingForKeyFrame = false;
                    if (frame is null) continue;
                    if (cancellationToken.IsCancellationRequested)
                    {
                        MediaFoundationH264Decoder.ReturnFrame(frame);
                        return;
                    }

                    PublishDecodedFrame(frame, accessUnit.RtpTimestamp);
                    var visible = decoder.VisibleSize;
                    if (visible.Width != _lastWidth || visible.Height != _lastHeight)
                    {
                        _lastWidth = visible.Width;
                        _lastHeight = visible.Height;
                        QualityChanged?.Invoke(new PhoneWebcamVideoQuality(visible.Width, visible.Height));
                    }
                }
            }
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
        }
        catch (Exception exception) when (exception is not OutOfMemoryException)
        {
            Failed?.Invoke(this, EventArgs.Empty);
        }
        finally
        {
            StopAcceptingAccessUnits();
        }
    }

    private void PublishDecodedFrame(byte[] frame, uint rtpTimestamp)
    {
        var owner = new PooledFrameOwner(frame, MediaFoundationH264Decoder.FrameBytes);
        try { _publish(new PhoneWebcamFrame(AllocateFrameSequence(), rtpTimestamp, owner)); }
        catch
        {
            owner.Dispose();
            throw;
        }
    }

    private void StopAcceptingAccessUnits()
    {
        lock (_lifecycleGate)
        {
            if (_stopped) return;
            _stopped = true;
            _accessUnits.Writer.TryComplete();
            _sequenceParameterSet = null;
            _pictureParameterSet = null;
        }

        while (_accessUnits.Reader.TryRead(out _)) { }
    }

    private void RecoverDecoder(MediaFoundationH264Decoder decoder)
    {
        decoder.Flush();
        _waitingForKeyFrame = true;
    }

    private AccessUnitLayout UpdateParameterSets(ReadOnlySpan<byte> accessUnit)
    {
        bool hasKeyFrame = false;
        bool hasPps = false;
        int afterSps = 0;
        int configurationStart = 0;
        int offset = FindStartCode(accessUnit, 0);
        while (offset >= 0)
        {
            int nalStart = offset + 4;
            int next = FindStartCode(accessUnit, nalStart);
            int nalEnd = next >= 0 ? next : accessUnit.Length;
            if (nalStart < nalEnd)
            {
                int nalType = accessUnit[nalStart] & 0x1f;
                ReadOnlySpan<byte> nal = accessUnit[offset..nalEnd];
                if (nalType == 7)
                {
                    afterSps = nalEnd;
                    if (!nal.SequenceEqual(_sequenceParameterSet)) _sequenceParameterSet = nal.ToArray();
                }
                else if (nalType == 8)
                {
                    hasPps = true;
                    if (!nal.SequenceEqual(_pictureParameterSet)) _pictureParameterSet = nal.ToArray();
                }
                else if (nalType == 5) hasKeyFrame = true;
                else if (nalType == 9 && offset == 0) configurationStart = nalEnd;
            }

            offset = next;
        }
        return new AccessUnitLayout(hasKeyFrame, hasPps, afterSps, configurationStart);
    }

    private static byte[]? AddRequiredParameterSets(EncodedAccessUnit unit)
    {
        (byte[]? sequenceParameterSet, byte[]? pictureParameterSet) = unit.Configuration;
        if (sequenceParameterSet is null || pictureParameterSet is null)
        {
            return null;
        }

        AccessUnitLayout layout = unit.Layout;
        byte[] accessUnit = unit.Bytes;
        bool hasSps = layout.AfterSequenceParameterSet != 0;
        bool hasPps = layout.HasPictureParameterSet;
        if (hasSps && hasPps)
        {
            return accessUnit;
        }

        int prefixLength = (hasSps ? 0 : sequenceParameterSet.Length) +
            (hasPps ? 0 : pictureParameterSet.Length);
        if (prefixLength > H264RtpDepacketizer.MaximumAccessUnitBytes - accessUnit.Length)
        {
            return null;
        }

        // Preserve the access-unit delimiter and put PPS after the SPS it depends on.
        int offset = hasSps ? layout.AfterSequenceParameterSet : layout.ConfigurationStart;
        byte[] configured = GC.AllocateUninitializedArray<byte>(prefixLength + accessUnit.Length);
        accessUnit.AsSpan(0, offset).CopyTo(configured);
        ReadOnlySpan<byte> suffix = accessUnit.AsSpan(offset);
        if (!hasSps)
        {
            sequenceParameterSet.CopyTo(configured, offset);
            offset += sequenceParameterSet.Length;
        }

        if (!hasPps)
        {
            pictureParameterSet.CopyTo(configured, offset);
            offset += pictureParameterSet.Length;
        }

        suffix.CopyTo(configured.AsSpan(offset));
        return configured;
    }

    private static int FindStartCode(ReadOnlySpan<byte> value, int start)
    {
        ReadOnlySpan<byte> startCode = [0, 0, 0, 1];
        int offset = value[start..].IndexOf(startCode);
        return offset < 0 ? -1 : start + offset;
    }

    private readonly record struct AccessUnitLayout(
        bool HasKeyFrame, bool HasPictureParameterSet, int AfterSequenceParameterSet, int ConfigurationStart);

    private readonly record struct CodecConfiguration(byte[]? SequenceParameterSet, byte[]? PictureParameterSet);

    private readonly record struct EncodedAccessUnit(
        byte[] Bytes, uint RtpTimestamp, ulong Sequence, bool Discontinuity,
        AccessUnitLayout Layout, CodecConfiguration Configuration);

    private sealed class PooledFrameOwner(byte[] frame, int length) : IMemoryOwner<byte>
    {
        private byte[]? _frame = frame;
        public Memory<byte> Memory => (_frame ?? throw new ObjectDisposedException(nameof(PooledFrameOwner))).AsMemory(0, length);
        public void Dispose()
        {
            byte[]? released = Interlocked.Exchange(ref _frame, null);
            MediaFoundationH264Decoder.ReturnFrame(released);
        }
    }
}
