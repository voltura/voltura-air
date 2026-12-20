using System.ComponentModel;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;

namespace VolturaAir.Host.Features.Apps;

internal static class AppsWindowPreviewCapture
{
    private const uint PrintWindowClientOnly = 0x00000001;
    private const uint PrintWindowRenderFullContent = 0x00000002;
    private const uint WindowMessageNull = 0;
    private const uint AbortIfHung = 0x0002;
    private const uint ErrorOnExit = 0x0020;
    private static readonly ImageCodecInfo JpegEncoder = ImageCodecInfo.GetImageEncoders()
        .Single(codec => codec.FormatID == ImageFormat.Jpeg.Guid);

    internal static AppsPreviewCaptureResult Capture(
        nint windowHandle,
        Size windowSize,
        Size clientSize,
        CancellationToken cancellationToken) =>
        Capture(windowHandle, windowSize, clientSize,
            handle => AppsWindowNativeMethods.SendMessageTimeout(handle, WindowMessageNull, 0, 0,
                AbortIfHung | ErrorOnExit, 200, out _) != 0,
            AppsWindowNativeMethods.PrintWindow, cancellationToken);

    internal static AppsPreviewCaptureResult Capture(
        nint windowHandle,
        Size windowSize,
        Size clientSize,
        Func<nint, bool> isResponsive,
        Func<nint, nint, uint, bool> printWindow,
        CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        if (!isResponsive(windowHandle))
        {
            return new(false, null, 0, 0);
        }

        // Chromium's compositor snapshot path draws the client area. A framed print can
        // succeed with just a title bar, hiding an otherwise available client image.
        return TryCapture(clientSize, PrintWindowClientOnly | PrintWindowRenderFullContent)
            ?? TryCapture(clientSize, PrintWindowClientOnly)
            ?? TryCapture(windowSize, PrintWindowRenderFullContent)
            ?? TryCapture(windowSize, flags: 0)
            ?? new(false, null, 0, 0);

        AppsPreviewCaptureResult? TryCapture(Size size, uint flags)
        {
            cancellationToken.ThrowIfCancellationRequested();
            if (!IsSupportedSize(size))
            {
                return null;
            }
            try
            {
                using var bitmap = new Bitmap(size.Width, size.Height, PixelFormat.Format32bppRgb);
                return TryPrintWindow(windowHandle, bitmap, flags, printWindow, cancellationToken)
                    ? EncodePreview(bitmap, cancellationToken)
                    : null;
            }
            catch (Exception exception) when (
                exception is ArgumentException or ExternalException or Win32Exception or OverflowException)
            {
                return null;
            }
        }
    }

    internal static AppsPreviewCaptureResult CaptureMinimized(nint source, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        var unavailable = new AppsPreviewCaptureResult(false, null, 0, 0);
        // DWM composites the last thumbnail into a top-level window. Use a fresh,
        // non-activating tool window outside the virtual screen for this request only.
        const uint noActivateToolWindow = 0x08000080;
        const uint popupBlackRectangle = 0x80000004;
        int left = System.Windows.Forms.SystemInformation.VirtualScreen.Left - AppsProtocol.MaximumPreviewWidth - 1;
        nint target = AppsWindowNativeMethods.CreateWindowEx(noActivateToolWindow, "STATIC", null,
            popupBlackRectangle, left, 0, 1, 1, 0, 0, 0, 0);
        if (target == 0)
        {
            return unavailable;
        }

        nint thumbnail = 0;
        try
        {
            if (AppsWindowNativeMethods.DwmRegisterThumbnail(target, source, out thumbnail) < 0 ||
                AppsWindowNativeMethods.DwmQueryThumbnailSourceSize(thumbnail, out var size) < 0 ||
                size.Width <= 0 || size.Height <= 0)
            {
                return unavailable;
            }

            var scaled = ScaleInside(size.Width, size.Height, AppsProtocol.MaximumPreviewWidth, AppsProtocol.MaximumPreviewHeight);
            const uint showWithoutActivationOrZOrderChange = 0x0054;
            var properties = new AppsWindowNativeMethods.ThumbnailProperties
            {
                Flags = 0x01 | 0x04 | 0x08, // Destination, opacity and visibility.
                Destination = new() { Right = scaled.Width, Bottom = scaled.Height },
                Opacity = 255,
                Visible = 1
            };
            if (!WindowNativeMethods.SetWindowPos(target, 0, left, 0, scaled.Width, scaled.Height,
                    showWithoutActivationOrZOrderChange) ||
                AppsWindowNativeMethods.DwmUpdateThumbnailProperties(thumbnail, in properties) < 0 ||
                AppsWindowNativeMethods.DwmFlush() < 0)
            {
                return unavailable;
            }

            cancellationToken.ThrowIfCancellationRequested();
            using var bitmap = new Bitmap(scaled.Width, scaled.Height, PixelFormat.Format32bppRgb);
            return TryPrintWindow(target, bitmap, PrintWindowRenderFullContent | PrintWindowClientOnly,
                    AppsWindowNativeMethods.PrintWindow, cancellationToken) && HasThumbnailContent(bitmap)
                ? EncodePreview(bitmap, cancellationToken)
                : unavailable;
        }
        catch (Exception exception) when (
            exception is ArgumentException or ExternalException or Win32Exception or OverflowException)
        {
            return unavailable;
        }
        finally
        {
            if (thumbnail != 0)
            {
                _ = AppsWindowNativeMethods.DwmUnregisterThumbnail(thumbnail);
            }
            _ = AppsWindowNativeMethods.DestroyWindow(target);
        }
    }

    // A successful print may contain only the static control's uniform background.
    internal static bool HasThumbnailContent(Bitmap bitmap)
    {
        int sample = bitmap.GetPixel(bitmap.Width / 2, bitmap.Height / 2).ToArgb();
        for (int y = bitmap.Height / 5; y < bitmap.Height * 4 / 5; y += 5)
        {
            for (int x = bitmap.Width / 5; x < bitmap.Width * 4 / 5; x += 5)
            {
                if (bitmap.GetPixel(x, y).ToArgb() != sample)
                {
                    return true;
                }
            }
        }
        return false;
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

    private static unsafe bool LooksBlank(Bitmap bitmap)
    {
        var area = new Rectangle(0, 0, bitmap.Width, bitmap.Height);
        BitmapData data = bitmap.LockBits(area, ImageLockMode.ReadOnly, PixelFormat.Format32bppRgb);
        try
        {
            for (int y = 0; y < area.Height; y++)
            {
                var row = new ReadOnlySpan<uint>((data.Scan0 + y * data.Stride).ToPointer(), area.Width);
                foreach (uint pixel in row)
                {
                    // GDI may leave the reserved fourth byte unchanged or clear it.
                    if ((pixel & 0x00ffffffu) != 0)
                    {
                        return false;
                    }
                }
            }
            return true;
        }
        finally
        {
            bitmap.UnlockBits(data);
        }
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
