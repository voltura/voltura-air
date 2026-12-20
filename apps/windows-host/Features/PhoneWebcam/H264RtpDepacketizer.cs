using System.Buffers.Binary;

namespace VolturaAir.Host.Features.PhoneWebcam;

// Completed bytes belong to the assembler until the next Push. The peer
// lends them only to the synchronous receiver under the same packet lock.
internal readonly record struct H264DepacketizeResult(
    ReadOnlyMemory<byte>? AccessUnit, bool RequestKeyFrame, uint? RtpTimestamp = null, bool Discontinuity = false);

internal sealed class H264RtpDepacketizer
{
    internal const int MaximumAccessUnitBytes = 8 * 1024 * 1024;
    private const int MaximumEarlyPayloadBytes = 2048;
    private byte[] _accessUnit = [];
    private int _length;
    private ushort? _expectedSequence;
    private RtpPacketHeader? _earlyFragment;
    private byte[]? _earlyPayload;
    private uint? _timestamp;
    private byte? _fragmentNalHeader;
    private int _fragmentBodyStart;
    private bool _discardUntilMarker;
    private uint? _discardTimestamp;
    private bool _decoderDiscontinuity;

    internal H264DepacketizeResult Push(ReadOnlySpan<byte> packet) => Push(packet, out _);

    internal H264DepacketizeResult Push(ReadOnlySpan<byte> packet, out RtpPacketHeader header)
    {
        if (!RtpPacket.TryRead(packet, out header))
        {
            _earlyFragment = null;
            _expectedSequence = null;
            return Reject(null);
        }

        int offset = RtpPacket.SequenceOffset(header.Sequence, _expectedSequence);
        if (RtpPacket.IsLate(offset)) return default;
        ReadOnlySpan<byte> payload = packet.Slice(header.PayloadOffset, header.PayloadLength);
        if (_earlyFragment is { } early)
        {
            if (header.Sequence == early.Sequence) return default;
            _earlyFragment = null;
            if (offset == 0 && !header.Marker && header.Timestamp == early.Timestamp)
            {
                PushOrdered(header, payload, 0);
                return PushOrdered(early, _earlyPayload.AsSpan(0, early.PayloadLength), 0);
            }

            // The gap persisted. Drop the incomplete picture but allow a new
            // picture immediately after the saved marker to reach the decoder.
            Reject(early.Timestamp, early.Marker);
            if (offset == 0)
            {
                _expectedSequence = unchecked((ushort)(early.Sequence + 1));
                return new(null, true);
            }
            return PushOrdered(header, payload, offset - 2) with { RequestKeyFrame = true };
        }

        // The second FU-A fragment can arrive before the first. Hold only one
        // continuation and let ordered assembly validate the matching start.
        if (offset == 1 && !_discardUntilMarker && (_timestamp is null || header.Timestamp == _timestamp) &&
            payload.Length is >= 2 and <= MaximumEarlyPayloadBytes && (payload[0] & 0x9f) == 28 &&
            (payload[1] & 0x80) == 0 && (payload[1] & 0x1f) is >= 1 and <= 23 &&
            (_fragmentNalHeader is null || ((payload[0] & 0x60) | (payload[1] & 0x1f)) == _fragmentNalHeader))
        {
            _earlyPayload ??= new byte[MaximumEarlyPayloadBytes];
            payload.CopyTo(_earlyPayload);
            _earlyFragment = header;
            return default;
        }
        return PushOrdered(header, payload, offset);
    }

    private H264DepacketizeResult PushOrdered(RtpPacketHeader header, ReadOnlySpan<byte> payload, int offset)
    {
        _expectedSequence = unchecked((ushort)(header.Sequence + 1));
        uint timestamp = header.Timestamp;
        bool marker = header.Marker;
        // Padding carries no video. Its timestamp establishes a boundary only
        // when it agrees with the damaged access unit we had already identified.
        if (payload.IsEmpty)
            return offset == 0 ? default : Reject(KnownInterruptedTimestamp() == timestamp ? timestamp : null);
        if (offset != 0) return Reject(timestamp, marker);

        // After a gap, the first packet we see may belong to an already-started frame.
        // A subsequent timestamp change with continuous sequence numbers is a new boundary.
        if (_discardUntilMarker && (_discardTimestamp is null || _discardTimestamp == timestamp))
        {
            // A malformed header or padding gap left the timestamp unknown. This first
            // video packet is unsafe, but it identifies the picture being discarded.
            _discardTimestamp ??= timestamp;
            if (marker) _discardUntilMarker = false;
            return new H264DepacketizeResult(null, true);
        }
        _discardUntilMarker = false;
        bool loss = _timestamp.HasValue && timestamp != _timestamp.Value;
        if (loss)
        {
            ResetAccessUnit();
            _decoderDiscontinuity = true;
        }
        _timestamp = timestamp;

        if ((payload[0] & 0x80) != 0) return Reject(timestamp, marker);
        int nalType = payload[0] & 0x1f;
        if (!AppendPayload(payload, nalType)) return Reject(timestamp, marker);
        if (!marker) return new H264DepacketizeResult(null, loss);
        if (_fragmentNalHeader.HasValue || _length == 0) return Reject(timestamp, marker);

        var result = new H264DepacketizeResult(_accessUnit.AsMemory(0, _length), loss, timestamp, _decoderDiscontinuity);
        ResetAccessUnit();
        _decoderDiscontinuity = false;
        return result;
    }

    private bool AppendPayload(ReadOnlySpan<byte> payload, int type)
    {
        if (type is >= 1 and <= 23)
        {
            if (_fragmentNalHeader.HasValue) return false;
            return AppendNal(payload);
        }
        if (type == 24)
        {
            if (_fragmentNalHeader.HasValue || payload.Length == 1) return false;
            int offset = 1;
            while (offset < payload.Length)
            {
                if (offset + 2 > payload.Length) return false;
                int length = BinaryPrimitives.ReadUInt16BigEndian(payload.Slice(offset, 2));
                offset += 2;
                ReadOnlySpan<byte> nal = offset + length <= payload.Length ? payload.Slice(offset, length) : [];
                int nestedType = nal.IsEmpty ? 0 : nal[0] & 0x1f;
                if (length == 0 || offset + length > payload.Length || (nal[0] & 0x80) != 0 ||
                    nestedType is < 1 or > 23 || !AppendNal(nal)) return false;
                offset += length;
            }
            return offset == payload.Length;
        }
        if (type != 28 || payload.Length < 2) return false;

        byte fragmentHeader = payload[1];
        bool start = (fragmentHeader & 0x80) != 0;
        bool end = (fragmentHeader & 0x40) != 0;
        int fragmentType = fragmentHeader & 0x1f;
        // RFC 6184 permits empty fragment bodies and requires receivers to ignore the reserved bit.
        if ((start && end) || fragmentType is < 1 or > 23) return false;
        byte nalHeader = (byte)((payload[0] & 0xe0) | fragmentType);
        if (start)
        {
            if (_fragmentNalHeader.HasValue) return false;
            _fragmentNalHeader = nalHeader;
            if (!AppendStartCode() || !AppendBytes([nalHeader])) return false;
            _fragmentBodyStart = _length;
        }
        else if (_fragmentNalHeader != nalHeader)
        {
            return false;
        }
        if (!AppendBytes(payload[2..])) return false;
        if (end)
        {
            if (_length == _fragmentBodyStart) return false;
            _fragmentNalHeader = null;
        }
        return true;
    }

    private bool AppendNal(ReadOnlySpan<byte> nal) => AppendStartCode() && AppendBytes(nal);
    private bool AppendStartCode() => AppendBytes([0, 0, 0, 1]);

    private bool AppendBytes(ReadOnlySpan<byte> value)
    {
        if (value.Length > MaximumAccessUnitBytes - _length) return false;
        int required = _length + value.Length;
        if (required > _accessUnit.Length)
        {
            int capacity = Math.Max(required, Math.Max(2048, _accessUnit.Length * 2));
            Array.Resize(ref _accessUnit, Math.Min(MaximumAccessUnitBytes, capacity));
        }
        value.CopyTo(_accessUnit.AsSpan(_length));
        _length = required;
        return true;
    }

    private uint? KnownInterruptedTimestamp() => _timestamp ?? (_discardUntilMarker ? _discardTimestamp : null);

    private H264DepacketizeResult Reject(uint? timestamp, bool marker = false)
    {
        ResetAccessUnit();
        _decoderDiscontinuity = true;
        _discardUntilMarker = !marker;
        _discardTimestamp = timestamp;
        return new H264DepacketizeResult(null, true);
    }

    private void ResetAccessUnit()
    {
        _length = 0;
        _timestamp = null;
        _fragmentNalHeader = null;
    }
}
