using System.Buffers.Binary;
using System.Text;

namespace VolturaAir.Host;

internal static class ScreenViewRecordEncoder
{
    private const int CursorHeaderBytes = 39;
    internal const int MaximumCursorShapeBytes = ScreenViewWebRtcPeer.MaximumEventBytes - CursorHeaderBytes;
    public static byte[] EncodeCursor(long sequence, ScreenViewCursorUpdate cursor)
    {
        byte[] image = cursor.PngBytes ?? [];
        var payload = new byte[CursorHeaderBytes + image.Length];
        payload[0] = 4;
        BinaryPrimitives.WriteInt64BigEndian(payload.AsSpan(1, 8), sequence);
        payload[9] = cursor.Visible ? (byte)1 : (byte)0;
        BinaryPrimitives.WriteInt32BigEndian(payload.AsSpan(10, 4), cursor.X);
        BinaryPrimitives.WriteInt32BigEndian(payload.AsSpan(14, 4), cursor.Y);
        BinaryPrimitives.WriteInt32BigEndian(payload.AsSpan(18, 4), cursor.HotSpotX);
        BinaryPrimitives.WriteInt32BigEndian(payload.AsSpan(22, 4), cursor.HotSpotY);
        BinaryPrimitives.WriteInt32BigEndian(payload.AsSpan(26, 4), cursor.Width);
        BinaryPrimitives.WriteInt32BigEndian(payload.AsSpan(30, 4), cursor.Height);
        payload[34] = image.Length > 0 ? (byte)2 : (byte)0;
        BinaryPrimitives.WriteInt32BigEndian(payload.AsSpan(35, 4), image.Length);
        image.CopyTo(payload, CursorHeaderBytes);
        return payload;
    }

    public static byte[] EncodeStatus(string code, string message)
    {
        byte[] codeBytes = Encoding.UTF8.GetBytes(code);
        byte[] messageBytes = Encoding.UTF8.GetBytes(message);
        var payload = new byte[4 + codeBytes.Length + messageBytes.Length];
        payload[0] = 5;
        payload[1] = checked((byte)codeBytes.Length);
        BinaryPrimitives.WriteUInt16BigEndian(payload.AsSpan(2, 2), checked((ushort)messageBytes.Length));
        codeBytes.CopyTo(payload, 4);
        messageBytes.CopyTo(payload, 4 + codeBytes.Length);
        return payload;
    }

    public static byte[] EncodeAudioAvailability(bool available, string code, string message)
    {
        byte[] codeBytes = Encoding.UTF8.GetBytes(code);
        byte[] messageBytes = Encoding.UTF8.GetBytes(message);
        if (codeBytes.Length is < 1 or > 64 || messageBytes.Length is < 1 or > 512)
            throw new ArgumentException("The screen audio status exceeded its bounded payload.");
        var payload = new byte[5 + codeBytes.Length + messageBytes.Length];
        payload[0] = 7;
        payload[1] = available ? (byte)1 : (byte)0;
        payload[2] = checked((byte)codeBytes.Length);
        BinaryPrimitives.WriteUInt16BigEndian(payload.AsSpan(3, 2), checked((ushort)messageBytes.Length));
        codeBytes.CopyTo(payload, 5);
        messageBytes.CopyTo(payload, 5 + codeBytes.Length);
        return payload;
    }

}
