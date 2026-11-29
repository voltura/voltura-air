using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;

namespace VolturaAir.Host;

internal static class CursorTemplateBitmap
{
    private const int DirectorySize = 22;
    private const int BitmapHeaderSize = 40;
    private const int MaximumDimension = 256;
    private const int MaximumFileSize = 1024 * 1024;

    internal static Bitmap Load(string path, string name, out (uint X, uint Y) hotspot)
    {
        using var stream = File.OpenRead(path);
        long length = stream.Length;
        if (length < DirectorySize || length > MaximumFileSize)
        {
            throw InvalidTemplate(name);
        }

        var bytes = new byte[(int)length];
        stream.ReadExactly(bytes);
        if (BitConverter.ToUInt16(bytes, 0) != 0 || BitConverter.ToUInt16(bytes, 2) != 2 || BitConverter.ToUInt16(bytes, 4) == 0)
        {
            throw InvalidTemplate(name);
        }

        int width = bytes[6] == 0 ? MaximumDimension : bytes[6];
        int height = bytes[7] == 0 ? MaximumDimension : bytes[7];
        int imageLength = BitConverter.ToInt32(bytes, 14);
        int imageOffset = BitConverter.ToInt32(bytes, 18);
        if (width != height || imageOffset < DirectorySize || imageLength < BitmapHeaderSize || imageLength > bytes.Length - imageOffset)
        {
            throw InvalidTemplate(name);
        }

        int headerLength = BitConverter.ToInt32(bytes, imageOffset);
        int rowLength = width * 4;
        if (headerLength < BitmapHeaderSize || headerLength > imageLength - rowLength * height ||
            BitConverter.ToInt32(bytes, imageOffset + 4) != width || BitConverter.ToInt32(bytes, imageOffset + 8) != 2 * height ||
            BitConverter.ToUInt16(bytes, imageOffset + 12) != 1 || BitConverter.ToUInt16(bytes, imageOffset + 14) != 32 ||
            BitConverter.ToInt32(bytes, imageOffset + 16) != 0)
        {
            throw InvalidTemplate(name);
        }

        hotspot = (BitConverter.ToUInt16(bytes, 10), BitConverter.ToUInt16(bytes, 12));
        if (hotspot.X >= width || hotspot.Y >= height)
        {
            throw InvalidTemplate(name);
        }

        var bitmap = new Bitmap(width, height, PixelFormat.Format32bppArgb);
        try
        {
            var data = bitmap.LockBits(new Rectangle(0, 0, width, height), ImageLockMode.WriteOnly, PixelFormat.Format32bppArgb);
            try
            {
                int pixelsOffset = imageOffset + headerLength;
                for (var y = 0; y < height; y++)
                {
                    // The cursor's DIB stores its bottom scan line first.
                    int rowOffset = pixelsOffset + (height - 1 - y) * rowLength;
                    Marshal.Copy(bytes, rowOffset, data.Scan0 + y * data.Stride, rowLength);
                }
            }
            finally
            {
                bitmap.UnlockBits(data);
            }

            return bitmap;
        }
        catch
        {
            bitmap.Dispose();
            throw;
        }
    }

    private static InvalidOperationException InvalidTemplate(string name) => new($"The {name} cursor template is invalid.");
}
