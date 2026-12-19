using System.Buffers.Binary;

namespace VolturaAir.Host.Features.PhoneWebcam;

internal readonly record struct H264DepacketizeResult(
    byte[]? AccessUnit, bool RequestKeyFrame, uint? RtpTimestamp = null, bool Discontinuity = false);

internal sealed class H264RtpDepacketizer : IDisposable
{
    internal const int MaximumAccessUnitBytes = 8 * 1024 * 1024;
    private readonly MemoryStream _accessUnit = new();
    private ushort? _expectedSequence;
    private uint? _timestamp;
    private byte? _fragmentNalHeader;
    private int _fragmentBodyStart;
    private bool _discardUntilMarker;
    private uint? _discardTimestamp;
    private bool _decoderDiscontinuity;

    internal H264DepacketizeResult Push(ReadOnlySpan<byte> packet)
    {
        if (!RtpPacket.TryRead(packet, out RtpPacketHeader header))
        {
            _expectedSequence = null;
            return Reject(null);
        }

        int offset = RtpPacket.SequenceOffset(header.Sequence, _expectedSequence);
        if (RtpPacket.IsLate(offset)) return default;
        _expectedSequence = unchecked((ushort)(header.Sequence + 1));
        uint timestamp = header.Timestamp;
        bool marker = header.Marker;
        ReadOnlySpan<byte> payload = packet.Slice(header.PayloadOffset, header.PayloadLength);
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
        if (marker && _accessUnit.Length == 0 && nalType is >= 1 and <= 23 &&
            payload.Length <= MaximumAccessUnitBytes - 4)
        {
            // A complete single NAL only needs one copy from the native packet.
            byte[] single = GC.AllocateUninitializedArray<byte>(4 + payload.Length);
            BinaryPrimitives.WriteUInt32BigEndian(single, 1);
            payload.CopyTo(single.AsSpan(4));
            return Complete(single, loss, timestamp);
        }

        if (!AppendPayload(payload, nalType)) return Reject(timestamp, marker);
        if (!marker) return new H264DepacketizeResult(null, loss);
        if (_fragmentNalHeader.HasValue || _accessUnit.Length == 0) return Reject(timestamp, marker);

        return Complete(_accessUnit.ToArray(), loss, timestamp);
    }

    private H264DepacketizeResult Complete(byte[] completed, bool loss, uint timestamp)
    {
        ResetAccessUnit();
        var result = new H264DepacketizeResult(completed, loss, timestamp, _decoderDiscontinuity);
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
            _fragmentBodyStart = (int)_accessUnit.Length;
        }
        else if (_fragmentNalHeader != nalHeader)
        {
            return false;
        }
        if (!AppendBytes(payload[2..])) return false;
        if (end)
        {
            if (_accessUnit.Length == _fragmentBodyStart) return false;
            _fragmentNalHeader = null;
        }
        return true;
    }

    private bool AppendNal(ReadOnlySpan<byte> nal) => AppendStartCode() && AppendBytes(nal);
    private bool AppendStartCode() => AppendBytes([0, 0, 0, 1]);

    private bool AppendBytes(ReadOnlySpan<byte> value)
    {
        int length = (int)_accessUnit.Length;
        if (value.Length > MaximumAccessUnitBytes - length) return false;
        int required = length + value.Length;
        if (required > _accessUnit.Capacity)
        {
            // MemoryStream's automatic doubling may allocate beyond the access-unit limit.
            int nextCapacity = Math.Max(required, Math.Max(256, _accessUnit.Capacity * 2));
            _accessUnit.Capacity = Math.Min(MaximumAccessUnitBytes, nextCapacity);
        }
        _accessUnit.Write(value);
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
        _accessUnit.SetLength(0);
        _timestamp = null;
        _fragmentNalHeader = null;
    }

    public void Dispose() => _accessUnit.Dispose();

}
