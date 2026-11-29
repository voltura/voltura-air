using System.ComponentModel;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;

namespace VolturaAir.Host.Features.Apps;

internal static class AppsWindowPreviewCapture
{
    private const uint PrintWindowClientOnly = 0x00000001;
    private const uint PrintWindowRenderFullContent = 0x00000002;
    private static readonly ImageCodecInfo JpegEncoder = ImageCodecInfo.GetImageEncoders()
        .Single(codec => codec.FormatID == ImageFormat.Jpeg.Guid);

    internal static AppsPreviewCaptureResult Capture(
        nint windowHandle,
        Size windowSize,
        Size clientSize,
        CancellationToken cancellationToken,
        Func<nint, nint, uint, bool>? printWindow = null)
    {
        cancellationToken.ThrowIfCancellationRequested();
        printWindow ??= AppsWindowNativeMethods.PrintWindow;
        try
        {
            if (IsSupportedSize(windowSize))
            {
                using var source = new Bitmap(windowSize.Width, windowSize.Height, PixelFormat.Format32bppRgb);
                if (TryPrintWindow(windowHandle, source, PrintWindowRenderFullContent, printWindow, cancellationToken) ||
                    TryPrintWindow(windowHandle, source, flags: 0, printWindow, cancellationToken))
                {
                    return EncodePreview(source, cancellationToken);
                }
            }

            if (IsSupportedSize(clientSize))
            {
                // Match Chromium's DirectComposition snapshot path when the full-window capture yields no image.
                using var client = new Bitmap(clientSize.Width, clientSize.Height, PixelFormat.Format32bppRgb);
                if (TryPrintWindow(
                        windowHandle, client, PrintWindowClientOnly | PrintWindowRenderFullContent, printWindow, cancellationToken))
                {
                    return EncodePreview(client, cancellationToken);
                }
            }
        }
        catch (Exception exception) when (
            exception is ArgumentException or ExternalException or Win32Exception or OverflowException)
        {
        }

        return new(false, null, 0, 0);
    }

    private static bool IsSupportedSize(Size size) =>
        size.Width > 0 && size.Height > 0 && (long)size.Width * size.Height <= AppsProtocol.MaximumPreviewPixels;

    private static AppsPreviewCaptureResult EncodePreview(Bitmap source, CancellationToken cancellationToken)
    {
        Size scaledSize = ScaleInside(
            source.Width,
            source.Height,
            AppsProtocol.MaximumPreviewWidth,
            AppsProtocol.MaximumPreviewHeight);
        using Bitmap? scaled = scaledSize == source.Size ? null : Resize(source, scaledSize);
        Bitmap first = scaled ?? source;

        byte[] encoded = EncodeJpeg(first, quality: 78L);
        cancellationToken.ThrowIfCancellationRequested();
        if (encoded.Length <= AppsProtocol.MaximumPreviewBytes)
        {
            return new(true, encoded, first.Width, first.Height);
        }

        using Bitmap smaller = Resize(first, new Size(
            Math.Max(1, first.Width * 3 / 4),
            Math.Max(1, first.Height * 3 / 4)));
        encoded = EncodeJpeg(smaller, quality: 65L);
        cancellationToken.ThrowIfCancellationRequested();
        return encoded.Length <= AppsProtocol.MaximumPreviewBytes
            ? new(true, encoded, smaller.Width, smaller.Height)
            : new(false, null, 0, 0);
    }

    private static Bitmap Resize(Bitmap source, Size size)
    {
        var result = new Bitmap(size.Width, size.Height, PixelFormat.Format24bppRgb);
        try
        {
            using var graphics = Graphics.FromImage(result);
            graphics.InterpolationMode = System.Drawing.Drawing2D.InterpolationMode.HighQualityBicubic;
            graphics.DrawImage(source, 0, 0, size.Width, size.Height);
            return result;
        }
        catch
        {
            result.Dispose();
            throw;
        }
    }

    private static bool TryPrintWindow(
        nint windowHandle,
        Bitmap bitmap,
        uint flags,
        Func<nint, nint, uint, bool> printWindow,
        CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        bool captured;
        using (var graphics = Graphics.FromImage(bitmap))
        {
            graphics.Clear(Color.Black);
            nint hdc = graphics.GetHdc();
            try
            {
                captured = printWindow(windowHandle, hdc, flags);
            }
            finally
            {
                graphics.ReleaseHdc(hdc);
            }
        }

        cancellationToken.ThrowIfCancellationRequested();
        return captured && !LooksBlank(bitmap);
    }

    private static bool LooksBlank(Bitmap bitmap)
    {
        int cleared = Color.Black.ToArgb();
        for (int y = 1; y <= 7; y++)
        {
            for (int x = 1; x <= 9; x++)
            {
                Color candidate = bitmap.GetPixel(bitmap.Width * x / 10, bitmap.Height * y / 8);
                if (candidate.ToArgb() != cleared)
                {
                    return false;
                }
            }
        }

        return true;
    }

    private static Size ScaleInside(int width, int height, int maximumWidth, int maximumHeight)
    {
        double scale = Math.Min(1, Math.Min((double)maximumWidth / width, (double)maximumHeight / height));
        return new Size(Math.Max(1, (int)Math.Round(width * scale)), Math.Max(1, (int)Math.Round(height * scale)));
    }

    private static byte[] EncodeJpeg(Bitmap bitmap, long quality)
    {
        using var parameters = new EncoderParameters(1);
        parameters.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, quality);
        using var output = new MemoryStream();
        bitmap.Save(output, JpegEncoder, parameters);
        return output.ToArray();
    }
}
