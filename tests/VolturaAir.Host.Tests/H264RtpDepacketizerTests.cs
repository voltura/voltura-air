using System.Buffers.Binary;
using VolturaAir.Host.Features.PhoneWebcam;
using Xunit;

namespace VolturaAir.Host.Tests;

public sealed class H264RtpDepacketizerTests
{
    [Fact]
    public void AssemblesSingleNalAndStapA()
    {
        var depacketizer = new H264RtpDepacketizer();
        H264DepacketizeResult single = depacketizer.Push(Packet(1, 10, true, [0x65, 1, 2]));
        Assert.Equal(new byte[] { 0, 0, 0, 1, 0x65, 1, 2 }, single.AccessUnit?.ToArray());
        Assert.Equal(10u, single.RtpTimestamp);

        byte[] stap = [0x78, 0, 2, 0x67, 3, 0, 3, 0x68, 4, 5];
        H264DepacketizeResult aggregated = depacketizer.Push(Packet(2, 11, true, stap));
        Assert.Equal(new byte[] { 0, 0, 0, 1, 0x67, 3, 0, 0, 0, 1, 0x68, 4, 5 }, aggregated.AccessUnit?.ToArray());
    }

    [Fact]
    public void AssemblesFuA()
    {
        var depacketizer = new H264RtpDepacketizer();
        Assert.Null(depacketizer.Push(Packet(10, 22, false, [0x7c, 0x85, 1, 2])).AccessUnit);
        Assert.Null(depacketizer.Push(Packet(11, 22, false, [0x7c, 0x05, 3])).AccessUnit);
        H264DepacketizeResult result = depacketizer.Push(Packet(12, 22, true, [0x7c, 0x45, 4]));
        Assert.False(result.RequestKeyFrame);
        Assert.Equal(new byte[] { 0, 0, 0, 1, 0x65, 1, 2, 3, 4 }, result.AccessUnit?.ToArray());
    }

    [Theory]
    [InlineData(10)]
    [InlineData(65534)]
    public void AdjacentSwappedFragmentsRecoverWithoutRequestingAnotherKeyFrame(int first)
    {
        var depacketizer = new H264RtpDepacketizer();
        depacketizer.Push(Packet((ushort)first, 22, false, [0x7c, 0x85, 1, 2]));
        byte[] end = Packet(unchecked((ushort)(first + 2)), 22, true, [0x7c, 0x45, 4]);
        Assert.Equal(default, depacketizer.Push(end));
        Assert.Equal(default, depacketizer.Push(end));
        end[^1] = 99; // native packet storage is borrowed only during Push
        var result = depacketizer.Push(Packet((ushort)(first + 1), 22, false, [0x7c, 0x05, 3]));
        Assert.False(result.RequestKeyFrame);
        Assert.False(result.Discontinuity);
        Assert.Equal([0, 0, 0, 1, 0x65, 1, 2, 3, 4], result.AccessUnit?.ToArray());
    }

    [Theory]
    [InlineData(10, false)]
    [InlineData(65534, true)]
    public void SwappedOpeningFragmentsCanRecoverAfterAPictureBoundary(int previous, bool secondIsLast)
    {
        var depacketizer = new H264RtpDepacketizer();
        Assert.NotNull(depacketizer.Push(Packet((ushort)previous, 20, true, [0x61, 1])).AccessUnit);
        byte continuation = secondIsLast ? (byte)0x45 : (byte)0x05;
        Assert.Equal(default, depacketizer.Push(Packet(unchecked((ushort)(previous + 2)), 21, secondIsLast, [0x7c, continuation, 3])));
        var result = depacketizer.Push(Packet((ushort)(previous + 1), 21, false, [0x7c, 0x85, 2]));
        if (!secondIsLast)
        {
            Assert.Equal(default, result);
            result = depacketizer.Push(Packet((ushort)(previous + 3), 21, true, [0x7c, 0x45]));
        }
        Assert.False(result.Discontinuity);
        Assert.False(result.RequestKeyFrame);
        Assert.Equal(21u, result.RtpTimestamp);
        Assert.Equal([0, 0, 0, 1, 0x65, 2, 3], result.AccessUnit?.ToArray());
    }

    [Fact]
    public void ADelayedStartCannotJoinAContinuationFromADifferentPicture()
    {
        var depacketizer = new H264RtpDepacketizer();
        depacketizer.Push(Packet(10, 20, true, [0x61, 1]));
        depacketizer.Push(Packet(12, 22, true, [0x7c, 0x45, 3]));
        var dropped = depacketizer.Push(Packet(11, 21, false, [0x7c, 0x85, 2]));
        Assert.Null(dropped.AccessUnit);
        Assert.True(dropped.RequestKeyFrame);
        var recovered = depacketizer.Push(Packet(13, 23, true, [0x65, 4]));
        Assert.True(recovered.Discontinuity);
        Assert.Equal([0, 0, 0, 1, 0x65, 4], recovered.AccessUnit?.ToArray());
    }

    [Fact]
    public void PermanentGapStillDiscardsDamagedPictureAndKeepsFollowingKeyFrame()
    {
        var depacketizer = new H264RtpDepacketizer();
        depacketizer.Push(Packet(10, 22, false, [0x7c, 0x85, 1]));
        Assert.Equal(default, depacketizer.Push(Packet(12, 22, true, [0x7c, 0x45, 3])));
        var recovered = depacketizer.Push(Packet(13, 23, true, [0x65, 4]));
        Assert.True(recovered.Discontinuity);
        Assert.Equal([0, 0, 0, 1, 0x65, 4], recovered.AccessUnit?.ToArray());
    }

    [Fact]
    public void MalformedMissingFragmentNeverSplicesPartialPictures()
    {
        var depacketizer = new H264RtpDepacketizer();
        depacketizer.Push(Packet(10, 22, false, [0x7c, 0x85, 1]));
        depacketizer.Push(Packet(12, 22, true, [0x7c, 0x45, 3]));
        var rejected = depacketizer.Push(Packet(11, 22, false, [0x7c, 0x01, 2]));
        Assert.True(rejected.RequestKeyFrame);
        Assert.Null(rejected.AccessUnit);
        Assert.True(depacketizer.Push(Packet(13, 23, true, [0x65, 4])).Discontinuity);
    }

    [Theory]
    [InlineData(0x85, 0x05, 0x45)]
    [InlineData(0xa5, 0x25, 0x65)]
    public void AcceptsEmptyFuABodiesAndIgnoresTheReservedBit(byte start, byte middle, byte end)
    {
        var depacketizer = new H264RtpDepacketizer();
        Assert.False(depacketizer.Push(Packet(1, 10, false, [0x7c, start])).RequestKeyFrame);
        Assert.False(depacketizer.Push(Packet(2, 10, false, [0x7c, middle, 1, 2])).RequestKeyFrame);
        H264DepacketizeResult result = depacketizer.Push(Packet(3, 10, true, [0x7c, end]));

        Assert.False(result.RequestKeyFrame);
        Assert.Equal([0, 0, 0, 1, 0x65, 1, 2], result.AccessUnit?.ToArray());
    }

    [Fact]
    public void RejectsFuAThatNeverReceivesAnyNalData()
    {
        var depacketizer = new H264RtpDepacketizer();
        Assert.False(depacketizer.Push(Packet(1, 10, false, [0x7c, 0x85])).RequestKeyFrame);
        H264DepacketizeResult result = depacketizer.Push(Packet(2, 10, true, [0x7c, 0x45]));
        Assert.True(result.RequestKeyFrame);
        Assert.Null(result.AccessUnit);
        Assert.NotNull(depacketizer.Push(Packet(3, 11, true, [0x65, 1])).AccessUnit);
    }

    [Fact]
    public void RejectsOversizedFragmentedUnitsAndRecoversAtTheNextFrame()
    {
        var depacketizer = new H264RtpDepacketizer();
        Assert.Null(depacketizer.Push(Packet(1, 10, false, [0x7c, 0x85])).AccessUnit);
        byte[] continuation = Packet(2, 10, false, new byte[60_002]);
        continuation[12] = 0x7c;
        continuation[13] = 0x05;
        int packetsThatFit = (H264RtpDepacketizer.MaximumAccessUnitBytes - 5) / 60_000;
        ushort sequence = 2;
        for (int index = 0; index < packetsThatFit; ++index)
        {
            BinaryPrimitives.WriteUInt16BigEndian(continuation.AsSpan(2), sequence++);
            Assert.False(depacketizer.Push(continuation).RequestKeyFrame);
        }
        BinaryPrimitives.WriteUInt16BigEndian(continuation.AsSpan(2), sequence++);
        Assert.True(depacketizer.Push(continuation).RequestKeyFrame);
        H264DepacketizeResult recovered = depacketizer.Push(Packet(sequence, 11, true, [0x65, 1]));
        Assert.True(recovered.Discontinuity);
        Assert.Equal([0, 0, 0, 1, 0x65, 1], recovered.AccessUnit?.ToArray());
    }

    [Theory]
    [InlineData(10)]
    [InlineData(ushort.MaxValue)]
    public void DuplicateFragmentDoesNotInterruptAssembly(int firstSequence)
    {
        var depacketizer = new H264RtpDepacketizer();
        byte[] first = Packet((ushort)firstSequence, 22, false, [0x7c, 0x85, 1, 2]);
        Assert.Null(depacketizer.Push(first).AccessUnit);
        H264DepacketizeResult duplicate = depacketizer.Push(first);
        Assert.Null(duplicate.AccessUnit);
        Assert.False(duplicate.RequestKeyFrame);

        ushort lastSequence = unchecked((ushort)(firstSequence + 1));
        H264DepacketizeResult complete = depacketizer.Push(Packet(lastSequence, 22, true, [0x7c, 0x45, 3]));
        Assert.False(complete.Discontinuity);
        Assert.Equal(new byte[] { 0, 0, 0, 1, 0x65, 1, 2, 3 }, complete.AccessUnit?.ToArray());
    }

    [Fact]
    public void MissingMarkerOnDiscardedFrameDoesNotDiscardTheNextFrame()
    {
        var depacketizer = new H264RtpDepacketizer();
        Assert.Null(depacketizer.Push(Packet(30, 40, false, [0x61, 1])).AccessUnit);
        Assert.True(depacketizer.Push(Packet(32, 40, false, [0x61, 2])).RequestKeyFrame);
        H264DepacketizeResult late = depacketizer.Push(Packet(31, 40, false, [0x61, 3]));
        Assert.Null(late.AccessUnit);
        Assert.False(late.RequestKeyFrame);

        H264DepacketizeResult recovered = depacketizer.Push(Packet(33, 41, true, [0x65, 4]));
        Assert.True(recovered.Discontinuity);
        Assert.Equal(new byte[] { 0, 0, 0, 1, 0x65, 4 }, recovered.AccessUnit?.ToArray());
        Assert.False(depacketizer.Push(Packet(34, 42, true, [0x61, 5])).Discontinuity);
    }

    [Fact]
    public void PaddingConsumesASequenceNumberWithoutTriggeringVideoRecovery()
    {
        var depacketizer = new H264RtpDepacketizer();
        Assert.NotNull(depacketizer.Push(Packet(10, 20, true, [0x65, 1])).AccessUnit);
        byte[] padding = Packet(11, 20, false, [0, 2]);
        padding[0] |= 0x20;
        H264DepacketizeResult ignored = depacketizer.Push(padding);
        Assert.Null(ignored.AccessUnit);
        Assert.False(ignored.RequestKeyFrame);

        H264DepacketizeResult next = depacketizer.Push(Packet(12, 21, true, [0x61, 2]));
        Assert.False(next.Discontinuity);
        Assert.Equal(new byte[] { 0, 0, 0, 1, 0x61, 2 }, next.AccessUnit?.ToArray());
    }

    [Fact]
    public void PaddingGapWithAKnownTimestampCanRecoverAtTheNextFrameBoundary()
    {
        var depacketizer = new H264RtpDepacketizer();
        Assert.Null(depacketizer.Push(Packet(1, 10, false, [0x61, 1])).AccessUnit);
        byte[] packet = Packet(3, 10, false, [0, 2]);
        packet[0] |= 0x20;
        Assert.True(depacketizer.Push(packet).RequestKeyFrame);

        H264DepacketizeResult recovered = depacketizer.Push(Packet(4, 11, true, [0x65, 2]));
        Assert.True(recovered.Discontinuity);
        Assert.Equal([0, 0, 0, 1, 0x65, 2], recovered.AccessUnit?.ToArray());
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void MissingMarkerAfterUnknownLossDoesNotSwallowTheNextRecoveryKeyFrame(bool paddingGap)
    {
        var depacketizer = new H264RtpDepacketizer();
        Assert.Null(depacketizer.Push(Packet(1, 10, false, [0x61, 1])).AccessUnit);
        byte[] interrupted = paddingGap ? Packet(3, 99, false, [0, 2]) : [0x80];
        if (paddingGap) interrupted[0] |= 0x20;
        Assert.True(depacketizer.Push(interrupted).RequestKeyFrame);
        Assert.Null(depacketizer.Push(Packet(4, 11, false, [0x61, 2])).AccessUnit);
        Assert.Null(depacketizer.Push(Packet(5, 11, false, [0x61, 3])).AccessUnit);
        byte[] padding = Packet(6, 12, false, [0, 2]);
        padding[0] |= 0x20;
        Assert.Null(depacketizer.Push(padding).AccessUnit);

        Assert.Null(depacketizer.Push(Packet(7, 12, false, [0x7c, 0x85, 4])).AccessUnit);
        var recovered = depacketizer.Push(Packet(8, 12, true, [0x7c, 0x45, 5]));
        Assert.True(recovered.Discontinuity);
        Assert.Equal([0, 0, 0, 1, 0x65, 4, 5], recovered.AccessUnit?.ToArray());
        Assert.False(depacketizer.Push(Packet(9, 13, true, [0x61, 6])).Discontinuity);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void UnknownGapBoundaryDoesNotPublishAPartialPicture(bool paddingGap)
    {
        var depacketizer = new H264RtpDepacketizer();
        Assert.Null(depacketizer.Push(Packet(1, 10, false, [0x61, 1])).AccessUnit);
        byte[] interrupted = paddingGap ? Packet(3, 99, false, [0, 2]) : [0x80];
        if (paddingGap) interrupted[0] |= 0x20;
        Assert.True(depacketizer.Push(interrupted).RequestKeyFrame);

        // This packet is the last slice of a later access unit whose first slice may be missing.
        Assert.Null(depacketizer.Push(Packet(4, 11, true, [0x65, 2])).AccessUnit);
        H264DepacketizeResult recovered = depacketizer.Push(Packet(5, 12, true, [0x65, 3]));
        Assert.True(recovered.Discontinuity);
        Assert.Equal([0, 0, 0, 1, 0x65, 3], recovered.AccessUnit?.ToArray());
    }

    [Fact]
    public void DropsAccessUnitOnSequenceGapOrTimestampChange()
    {
        var depacketizer = new H264RtpDepacketizer();
        Assert.Null(depacketizer.Push(Packet(30, 40, false, [0x61, 1])).AccessUnit);
        H264DepacketizeResult gap = depacketizer.Push(Packet(32, 40, true, [0x61, 2]));
        Assert.True(gap.RequestKeyFrame);
        Assert.Null(gap.AccessUnit);

        Assert.Null(depacketizer.Push(Packet(33, 41, false, [0x61, 3])).AccessUnit);
        H264DepacketizeResult changed = depacketizer.Push(Packet(34, 42, true, [0x61, 4]));
        Assert.True(changed.RequestKeyFrame);
        Assert.True(changed.Discontinuity);
        Assert.Equal(new byte[] { 0, 0, 0, 1, 0x61, 4 }, changed.AccessUnit?.ToArray());
    }

    [Fact]
    public void DiscardsCurrentAccessUnitWhenGapStartsAtANewTimestamp()
    {
        var depacketizer = new H264RtpDepacketizer();
        Assert.NotNull(depacketizer.Push(Packet(10, 20, true, [0x61, 1])).AccessUnit);

        H264DepacketizeResult gap = depacketizer.Push(Packet(12, 21, true, [0x65, 2]));
        Assert.True(gap.RequestKeyFrame);
        Assert.Null(gap.AccessUnit);
        Assert.NotNull(depacketizer.Push(Packet(13, 22, true, [0x65, 3])).AccessUnit);
    }

    [Fact]
    public void DiscardsRemainderAfterMalformedPayload()
    {
        var depacketizer = new H264RtpDepacketizer();
        H264DepacketizeResult malformed = depacketizer.Push(Packet(1, 10, false, [0x78, 0, 5, 0x67]));
        Assert.True(malformed.RequestKeyFrame);
        Assert.Null(malformed.AccessUnit);

        H264DepacketizeResult remainder = depacketizer.Push(Packet(2, 10, true, [0x61, 2]));
        Assert.True(remainder.RequestKeyFrame);
        Assert.Null(remainder.AccessUnit);
        Assert.NotNull(depacketizer.Push(Packet(3, 11, true, [0x65, 3])).AccessUnit);
    }

    [Theory]
    [InlineData(new byte[] { 0x78, 0, 2, 0x78, 1 })]
    [InlineData(new byte[] { 0x7c, 0x80, 1 })]
    [InlineData(new byte[] { 0x7c, 0x98, 1 })]
    public void RejectsInvalidAggregatedOrFragmentedNalTypes(byte[] payload)
    {
        var depacketizer = new H264RtpDepacketizer();
        H264DepacketizeResult result = depacketizer.Push(Packet(1, 10, true, payload));
        Assert.True(result.RequestKeyFrame);
        Assert.Null(result.AccessUnit);
    }

    [Theory]
    [InlineData(new byte[] { 0x80 })]
    [InlineData(new byte[] { 0x80, 0x60, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1 })]
    [InlineData(new byte[] { 0x80, 0x60, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0x7c, 0xc5, 1 })]
    public void RejectsMalformedPackets(byte[] packet)
    {
        var depacketizer = new H264RtpDepacketizer();
        H264DepacketizeResult result = depacketizer.Push(packet);
        Assert.Null(result.AccessUnit);
        Assert.True(result.RequestKeyFrame);
    }

    [Theory]
    [InlineData(0x7c, 0x41)]
    [InlineData(0x5c, 0x45)]
    public void RejectsFuAWhoseFragmentsDisagreeOnTheNalHeader(byte indicator, byte header)
    {
        var depacketizer = new H264RtpDepacketizer();
        Assert.Null(depacketizer.Push(Packet(1, 10, false, [0x7c, 0x85, 1])).AccessUnit);
        H264DepacketizeResult malformed = depacketizer.Push(Packet(2, 10, true, [indicator, header, 2]));
        Assert.True(malformed.RequestKeyFrame);
        Assert.Null(malformed.AccessUnit);
    }

    [Fact]
    public void RejectsEmptyStapAEvenWithoutTheMarker()
    {
        var depacketizer = new H264RtpDepacketizer();
        Assert.True(depacketizer.Push(Packet(1, 10, false, [0x78])).RequestKeyFrame);
        Assert.Null(depacketizer.Push(Packet(2, 10, true, [0x61, 1])).AccessUnit);
    }

    private static byte[] Packet(ushort sequence, uint timestamp, bool marker, byte[] payload)
    {
        byte[] packet = new byte[12 + payload.Length];
        packet[0] = 0x80;
        packet[1] = (byte)(102 | (marker ? 0x80 : 0));
        BinaryPrimitives.WriteUInt16BigEndian(packet.AsSpan(2), sequence);
        BinaryPrimitives.WriteUInt32BigEndian(packet.AsSpan(4), timestamp);
        BinaryPrimitives.WriteUInt32BigEndian(packet.AsSpan(8), 1234);
        payload.CopyTo(packet, 12);
        return packet;
    }
}
