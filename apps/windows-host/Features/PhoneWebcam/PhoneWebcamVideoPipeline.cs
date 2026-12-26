using System.Buffers;
using System.Security.Cryptography;
using System.Threading.Channels;
using System.Diagnostics.CodeAnalysis;

namespace VolturaAir.Host.Features.PhoneWebcam;

internal sealed record PhoneWebcamVideoQuality(int Width, int Height);

[SuppressMessage("Reliability", "CA2000:Dispose objects before losing scope", Justification = "The publication callback takes ownership of every PhoneWebcamFrame and either queues or disposes it.")]
internal sealed class PhoneWebcamVideoPipeline : IAsyncDisposable
{
    private const int MaximumBurstFrames = 4;
    private const uint MaximumBurstTicks = 90_000 / 10; // 100 ms of the RTP video clock.
    private readonly Channel<EncodedAccessUnit> _accessUnits = Channel.CreateBounded<EncodedAccessUnit>(
        MaximumBurstFrames);
    private readonly Action<PhoneWebcamFrame> _publish;
    private readonly Lock _lifecycleGate = new();
    private readonly PhoneWebcamFrameSequence _frameSequence;
    private readonly CancellationTokenSource _shutdown = new();
    private Task _worker = Task.CompletedTask;
    private Task? _disposal;
    private byte[]? _sequenceParameterSet;
    private byte[]? _pictureParameterSet;
    private byte[]? _recoveryPicture;
    private int _recoveryRequested;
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

    internal void ExpectRecoveryFrame() => Volatile.Write(ref _recoveryRequested, 1);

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

    internal void Submit(ReadOnlySpan<byte> accessUnit, uint rtpTimestamp, bool discontinuity = false)
    {
        if (accessUnit.IsEmpty || accessUnit.Length > H264RtpDepacketizer.MaximumAccessUnitBytes) return;
        lock (_lifecycleGate)
        {
            if (_disposal is not null || _stopped) return;
            AccessUnitLayout layout = UpdateParameterSets(accessUnit);
            ulong sequence = ++_submittedAccessUnits;
            // A delta needs all previous references. Absorb short bursts without
            // waiting for another frame. An IDR always supersedes the backlog.
            if (_accessUnits.Reader.TryPeek(out var oldest) &&
                (layout.HasKeyFrame || discontinuity ||
                 unchecked(rtpTimestamp - oldest.RtpTimestamp) > MaximumBurstTicks ||
                 _accessUnits.Reader.Count >= MaximumBurstFrames))
            {
                if (!layout.HasKeyFrame && oldest.Layout.HasKeyFrame) return;
                DiscardPendingAccessUnits();
            }
            // Configuration NALs can be sent separately from the first IDR.
            // Carry their snapshot with the frame even if the original record is displaced.
            byte[] rented = ArrayPool<byte>.Shared.Rent(accessUnit.Length);
            accessUnit.CopyTo(rented);
            var pending = new EncodedAccessUnit(rented, accessUnit.Length, rtpTimestamp, sequence, discontinuity,
                layout, new CodecConfiguration(_sequenceParameterSet, _pictureParameterSet));
            if (!_accessUnits.Writer.TryWrite(pending)) pending.Dispose();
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
                while (_accessUnits.Reader.TryRead(out EncodedAccessUnit pending))
                {
                    using var accessUnit = pending;
                    cancellationToken.ThrowIfCancellationRequested();
                    if (!_waitingForKeyFrame && (accessUnit.Discontinuity || accessUnit.Sequence != previousAccessUnit + 1))
                        RecoverDecoder(decoder);
                    previousAccessUnit = accessUnit.Sequence;

                    ReadOnlyMemory<byte> decoderInput = accessUnit.Bytes;
                    if (_waitingForKeyFrame)
                    {
                        if (!accessUnit.Layout.HasKeyFrame)
                        {
                            KeyFrameRequested?.Invoke(this, EventArgs.Empty);
                            continue;
                        }

                        if (AddRequiredParameterSets(accessUnit) is not { } configured)
                        {
                            KeyFrameRequested?.Invoke(this, EventArgs.Empty);
                            continue;
                        }

                        decoderInput = configured;
                    }

                    byte[]? frame;
                    try
                    {
                        frame = decoder.Decode(decoderInput.Span);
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

                    var visible = decoder.VisibleSize;
                    PublishDecodedFrame(frame, accessUnit.RtpTimestamp, accessUnit.Layout.HasKeyFrame, visible);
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

    private void PublishDecodedFrame(byte[] frame, uint rtpTimestamp, bool keyFrame, (int Width, int Height) visible)
    {
        var owner = new PooledFrameOwner(frame, MediaFoundationH264Decoder.FrameBytes);
        try
        {
            _publish(new PhoneWebcamFrame(AllocateFrameSequence(), rtpTimestamp, owner)
            {
                DecodedSize = visible,
                IsRepeatedRecoveryFrame = IsRepeatedRecoveryFrame(frame, keyFrame)
            });
        }
        catch
        {
            owner.Dispose();
            throw;
        }
    }

    // A browser can re-encode its frozen camera with a new RTP timestamp.
    // Compare decoded pixels only for isolated replies to the idle watchdog.
    // Any intervening frame, even a motionless one, confirms continuous capture.
    private bool IsRepeatedRecoveryFrame(byte[] picture, bool keyFrame)
    {
        if (Volatile.Read(ref _recoveryRequested) == 0)
        {
            _recoveryPicture = null;
            return false;
        }
        Volatile.Write(ref _recoveryRequested, 0);
        byte[]? digest = keyFrame ? SHA256.HashData(picture.AsSpan(0, MediaFoundationH264Decoder.FrameBytes)) : null;
        bool repeated = digest is not null && digest.AsSpan().SequenceEqual(_recoveryPicture);
        _recoveryPicture = digest;
        return repeated;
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

        DiscardPendingAccessUnits();
    }

    private void DiscardPendingAccessUnits()
    {
        while (_accessUnits.Reader.TryRead(out var pending)) pending.Dispose();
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

    private static ReadOnlyMemory<byte>? AddRequiredParameterSets(EncodedAccessUnit unit)
    {
        (byte[]? sequenceParameterSet, byte[]? pictureParameterSet) = unit.Configuration;
        if (sequenceParameterSet is null || pictureParameterSet is null)
        {
            return null;
        }

        AccessUnitLayout layout = unit.Layout;
        ReadOnlyMemory<byte> accessUnit = unit.Bytes;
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
        accessUnit.Span[..offset].CopyTo(configured);
        ReadOnlySpan<byte> suffix = accessUnit.Span[offset..];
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
        byte[] Buffer, int Length, uint RtpTimestamp, ulong Sequence, bool Discontinuity,
        AccessUnitLayout Layout, CodecConfiguration Configuration) : IDisposable
    {
        public ReadOnlyMemory<byte> Bytes => Buffer.AsMemory(0, Length);
        public void Dispose() => ArrayPool<byte>.Shared.Return(Buffer);
    }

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
