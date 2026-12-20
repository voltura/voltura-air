using System.Numerics;
using System.Runtime.InteropServices;

namespace VolturaAir.Host.Features.PhoneWebcam;

internal static class Nv12FrameComposer
{
    internal const int MaximumDimension = 4096;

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
        if (sourceWidth is <= 0 or > MaximumDimension || sourceHeight is <= 0 or > MaximumDimension ||
            sourceStride < sourceWidth || sourceBufferHeight < sourceHeight ||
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

        int sourceUv = sourceStride * sourceBufferHeight;
        int targetUv = targetWidth * targetHeight;
        if (fittedWidth == sourceWidth && fittedHeight == sourceHeight)
        {
            for (int row = 0; row < sourceHeight; ++row)
                source.Slice((sourceTop + row) * sourceStride + sourceLeft, sourceWidth)
                    .CopyTo(target.Slice((top + row) * targetWidth + left, sourceWidth));
            for (int row = 0; row < sourceHeight / 2; ++row)
                source.Slice(sourceUv + (sourceTop / 2 + row) * sourceStride + sourceLeft, sourceWidth)
                    .CopyTo(target.Slice(targetUv + (top / 2 + row) * targetWidth + left, sourceWidth));
            return;
        }

        ScalePlane(source[(sourceTop * sourceStride + sourceLeft)..], sourceStride, sourceWidth, sourceHeight,
            target[(top * targetWidth + left)..], targetWidth, fittedWidth, fittedHeight, 1);
        ScalePlane(source[(sourceUv + sourceTop / 2 * sourceStride + sourceLeft)..], sourceStride, sourceWidth, sourceHeight,
            target[(targetUv + top / 2 * targetWidth + left)..], targetWidth, fittedWidth, fittedHeight, 2);
    }

    private readonly record struct Coverage(int First, int Last, int FirstWeight, int LastWeight)
    {
        internal static Coverage For(int position, int extent, int unit)
        {
            int start = position * extent;
            int end = start + extent;
            int first = start / unit;
            int last = (end - 1) / unit;
            return new(first, last, (first + 1) * unit - start, first == last ? 0 : end - last * unit);
        }
    }

    private static void ScalePlane(ReadOnlySpan<byte> source, int stride, int sourceWidth, int sourceHeight,
        Span<byte> target, int targetStride, int width, int height, int components)
    {
        if (sourceWidth == 2 * width && sourceHeight == 2 * height)
        {
            // Exact half-size (e.g. UHD to Full HD) needs only a rounded 2x2
            // average. Chroma bytes alternate U and V, so step by components.
            for (int y = 0; y < height / components; y++)
            {
                var upper = source.Slice(2 * y * stride, sourceWidth);
                var lower = source.Slice((2 * y + 1) * stride, sourceWidth);
                var output = target.Slice(y * targetStride, width);
                for (int x = 0; x < width; x++)
                {
                    int i = 2 * x - (x & (components - 1));
                    output[x] = (byte)((upper[i] + upper[i + components] + lower[i] + lower[i + components] + 2) >> 2);
                }
            }
            return;
        }

        // Both planes use the same ratios. Measuring coverage in half-size units
        // keeps 255 * 2048 * 2048 within an int even at the decoder limit.
        int area = (sourceWidth / 2) * (sourceHeight / 2);
        // Replace per-byte division with an exact integer quotient. Rounding
        // the reciprocal up adds less than 2^30 / 2^52 to the quotient,
        // smaller than the minimum step 1 / area (area <= 2^22).
        const int precision = 52;
        long reciprocal = ((1L << precision) + area - 1) / area;
        Span<Coverage> columns = stackalloc Coverage[width];
        for (int x = 0; x < width; ++x)
        {
            Coverage c = Coverage.For(x / components, sourceWidth / 2, width / 2);
            int channel = x % components;
            columns[x] = new(c.First * components + channel, c.Last * components + channel, c.FirstWeight, c.LastWeight);
        }

        Span<int> vertical = stackalloc int[sourceWidth];
        for (int y = 0; y < height / components; ++y)
        {
            Coverage rows = Coverage.For(y, sourceHeight / 2, height / 2);
            vertical.Clear();
            for (int row = rows.First; row <= rows.Last; ++row)
            {
                int weight = row == rows.First ? rows.FirstWeight : row == rows.Last ? rows.LastWeight : height / 2;
                AddRow(source.Slice(row * stride, sourceWidth), vertical, weight);
            }

            // Keep U and V independent and round only after both passes.
            Span<byte> output = target.Slice(y * targetStride, width);
            for (int x = 0; x < output.Length; ++x)
            {
                Coverage c = columns[x];
                int sum = vertical[c.First] * c.FirstWeight + vertical[c.Last] * c.LastWeight;
                for (int i = c.First + components; i < c.Last; i += components)
                    sum += vertical[i] * (width / 2);
                output[x] = (byte)(((sum + area / 2) * reciprocal) >> precision);
            }
        }
    }

    private static void AddRow(ReadOnlySpan<byte> pixels, Span<int> sums, int weight)
    {
        int x = 0;
        if (Vector.IsHardwareAccelerated)
        {
            var factor = new Vector<int>(weight);
            Span<Vector<int>> blocks = MemoryMarshal.Cast<int, Vector<int>>(sums);
            for (int i = 0; x <= pixels.Length - Vector<byte>.Count; x += Vector<byte>.Count, i += 4)
            {
                Vector.Widen(new Vector<byte>(pixels[x..]), out var low, out var high);
                Vector.Widen(Vector.AsVectorInt16(low), out var a, out var b);
                Vector.Widen(Vector.AsVectorInt16(high), out var c, out var d);
                blocks[i] += a * factor;
                blocks[i + 1] += b * factor;
                blocks[i + 2] += c * factor;
                blocks[i + 3] += d * factor;
            }
        }
        for (; x < pixels.Length; ++x) sums[x] += pixels[x] * weight;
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
