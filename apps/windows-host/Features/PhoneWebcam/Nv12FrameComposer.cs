namespace VolturaAir.Host.Features.PhoneWebcam;

internal static class Nv12FrameComposer
{
    internal static void FitIntoCanvas(
        ReadOnlySpan<byte> source,
        int sourceWidth,
        int sourceHeight,
        int sourceStride,
        int sourceLeft,
        int sourceTop,
        int sourceBufferHeight,
        Span<byte> target,
        int targetWidth,
        int targetHeight)
    {
        if (sourceWidth <= 0 || sourceHeight <= 0 || sourceStride < sourceWidth || sourceBufferHeight < sourceHeight ||
            sourceLeft < 0 || sourceTop < 0 || sourceLeft > sourceStride - sourceWidth ||
            sourceTop > sourceBufferHeight - sourceHeight || (sourceBufferHeight & 1) != 0 ||
            (sourceLeft & 1) != 0 || (sourceTop & 1) != 0 ||
            (sourceWidth & 1) != 0 || (sourceHeight & 1) != 0 ||
            targetWidth <= 0 || targetHeight <= 0 || (targetWidth & 1) != 0 || (targetHeight & 1) != 0)
        {
            throw new ArgumentException("NV12 dimensions and apertures must be even and fit within their buffers.");
        }
        int required = checked(sourceStride * sourceBufferHeight * 3 / 2);
        if (source.Length < required) throw new ArgumentException("The NV12 source buffer is truncated.", nameof(source));

        int targetBytes = checked(targetWidth * targetHeight * 3 / 2);
        if (target.Length < targetBytes) throw new ArgumentException("The NV12 target buffer is truncated.", nameof(target));
        int fittedWidth = sourceWidth;
        int fittedHeight = sourceHeight;
        if (sourceWidth > targetWidth || sourceHeight > targetHeight)
        {
            // Keep the limiting dimension exact. Floating-point rounding could
            // otherwise turn an exact fit into a two-pixel letterbox after alignment.
            long scaledWidth = (long)targetHeight * sourceWidth;
            long scaledHeight = (long)targetWidth * sourceHeight;
            if (scaledHeight <= scaledWidth)
            {
                fittedWidth = targetWidth;
                fittedHeight = Math.Max(2, (int)(scaledHeight / sourceWidth) & ~1);
            }
            else
            {
                fittedWidth = Math.Max(2, (int)(scaledWidth / sourceHeight) & ~1);
                fittedHeight = targetHeight;
            }
        }
        int left = ((targetWidth - fittedWidth) / 2) & ~1;
        int top = ((targetHeight - fittedHeight) / 2) & ~1;

        // Every pixel is overwritten when the visible frame fills the canvas.
        if (fittedWidth != targetWidth || fittedHeight != targetHeight)
        {
            FillMargins(target[..(targetWidth * targetHeight)], targetWidth, targetHeight,
                left, top, fittedWidth, fittedHeight, 16);
            FillMargins(target.Slice(targetWidth * targetHeight, targetWidth * targetHeight / 2),
                targetWidth, targetHeight / 2, left, top / 2, fittedWidth, fittedHeight / 2, 128);
        }

        if (sourceWidth == targetWidth && sourceHeight == targetHeight &&
            sourceStride == targetWidth)
        {
            if (sourceBufferHeight == targetHeight)
            {
                source[..targetBytes].CopyTo(target);
            }
            else
            {
                // A tightly packed coded frame can have extra rows, such as 1088 lines for 1080p.
                int lumaBytes = targetWidth * targetHeight;
                source.Slice(sourceTop * sourceStride, lumaBytes).CopyTo(target);
                source.Slice((sourceBufferHeight + sourceTop / 2) * sourceStride, lumaBytes / 2)
                    .CopyTo(target[lumaBytes..]);
            }
            return;
        }

        if (fittedWidth == sourceWidth && fittedHeight == sourceHeight)
        {
            for (int row = 0; row < sourceHeight; ++row)
                source.Slice((sourceTop + row) * sourceStride + sourceLeft, sourceWidth)
                    .CopyTo(target.Slice((top + row) * targetWidth + left, sourceWidth));
        }
        else
        {
            Span<int> lumaColumns = stackalloc int[fittedWidth];
            for (int column = 0; column < fittedWidth; ++column)
                lumaColumns[column] = column * sourceWidth / fittedWidth;
            for (int row = 0; row < fittedHeight; ++row)
            {
                int sourceRow = row * sourceHeight / fittedHeight;
                Span<byte> targetRow = target.Slice((top + row) * targetWidth + left, fittedWidth);
                ReadOnlySpan<byte> sourceRowData = source.Slice((sourceTop + sourceRow) * sourceStride + sourceLeft, sourceWidth);
                for (int column = 0; column < fittedWidth; ++column)
                    targetRow[column] = sourceRowData[lumaColumns[column]];
            }
        }

        int sourceUv = sourceStride * sourceBufferHeight;
        int targetUv = targetWidth * targetHeight;
        int fittedChromaHeight = fittedHeight / 2;
        int sourceChromaHeight = sourceHeight / 2;
        int fittedChromaWidth = fittedWidth / 2;
        int sourceChromaWidth = sourceWidth / 2;
        if (fittedWidth == sourceWidth && fittedHeight == sourceHeight)
        {
            for (int row = 0; row < sourceHeight / 2; ++row)
                source.Slice(sourceUv + (sourceTop / 2 + row) * sourceStride + sourceLeft, sourceWidth)
                    .CopyTo(target.Slice(targetUv + (top / 2 + row) * targetWidth + left, sourceWidth));
        }
        else
        {
            Span<int> chromaColumns = stackalloc int[fittedChromaWidth];
            for (int column = 0; column < fittedChromaWidth; ++column)
                chromaColumns[column] = column * sourceChromaWidth / fittedChromaWidth * 2;
            for (int row = 0; row < fittedChromaHeight; ++row)
            {
                int sourceRow = row * sourceChromaHeight / fittedChromaHeight;
                ReadOnlySpan<byte> sourceRowData = source.Slice(
                    sourceUv + (sourceTop / 2 + sourceRow) * sourceStride + sourceLeft,
                    sourceWidth);
                Span<byte> targetRow = target.Slice(targetUv + (top / 2 + row) * targetWidth + left, fittedWidth);
                for (int column = 0; column < fittedChromaWidth; ++column)
                {
                    int sourceColumn = chromaColumns[column];
                    targetRow[column * 2] = sourceRowData[sourceColumn];
                    targetRow[column * 2 + 1] = sourceRowData[sourceColumn + 1];
                }
            }
        }
    }

    private static void FillMargins(Span<byte> plane, int stride, int height,
        int left, int top, int width, int visibleHeight, byte value)
    {
        plane[..(top * stride)].Fill(value);
        plane[((top + visibleHeight) * stride)..(height * stride)].Fill(value);
        int right = left + width;
        if (left == 0 && right == stride) return;
        for (int row = top; row < top + visibleHeight; ++row)
        {
            Span<byte> pixels = plane.Slice(row * stride, stride);
            pixels[..left].Fill(value);
            pixels[right..].Fill(value);
        }
    }
}
