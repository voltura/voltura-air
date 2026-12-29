using System.Buffers;
using System.ComponentModel;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
using SharpGen.Runtime;
using Vortice;
using Vortice.Direct3D;
using Vortice.Direct3D11;
using Vortice.DXGI;
using static Vortice.Direct3D11.D3D11;
using static Vortice.DXGI.DXGI;
using DxgiResultCode = Vortice.DXGI.ResultCode;

namespace VolturaAir.Host;

internal sealed partial class DxgiScreenViewCaptureSource : IScreenViewCaptureSource
{
    internal const PixelFormat ScreenshotPixelFormat = PixelFormat.Format32bppRgb;
    private const int MaximumNativeCursorShapeBytes = 2 * 1024 * 1024;
    private const int MaximumCursorDimension = 512;
    private readonly Lock _gate = new();
    private CaptureSession? _session;

    // DXGI already masked protected pixels. Use its desktop image normally,
    // reusing the previous image only for pointer-only updates.
    internal static bool ShouldUseDesktopFrame(in OutduplFrameInfo frame, bool hasDesktopFrame) =>
        frame.LastPresentTime != 0 || !hasDesktopFrame;

    // Only display/device transitions are retried. Access denial, session loss
    // and invalid API usage still terminate capture.
    internal static bool IsRecoverableCaptureResult(int result) => result is
        unchecked((int)0x887A0026) or // DXGI_ERROR_ACCESS_LOST
        unchecked((int)0x887A0005) or // DXGI_ERROR_DEVICE_REMOVED
        unchecked((int)0x887A0007) or // DXGI_ERROR_DEVICE_RESET
        unchecked((int)0x887A0004) or // DXGI_ERROR_UNSUPPORTED during a mode transition
        unchecked((int)0x887A0022);   // DXGI_ERROR_NOT_CURRENTLY_AVAILABLE

    public IReadOnlyList<ScreenViewSource> GetSources()
    {
        try
        {
            // Enumeration owns its own DXGI factory and never uses the live capture session.
            return [.. EnumerateOutputs().Select(item => new ScreenViewSource(
                item.Id,
                item.Label,
                item.Width,
                item.Height,
                item.IsPrimary,
                item.Left,
                item.Top,
                item.Rotation switch
                {
                    ModeRotation.Rotate90 => ScreenViewRotation.Rotate90,
                    ModeRotation.Rotate180 => ScreenViewRotation.Rotate180,
                    ModeRotation.Rotate270 => ScreenViewRotation.Rotate270,
                    _ => ScreenViewRotation.Identity
                },
                item.EffectiveDpiX,
                item.EffectiveDpiY))];
        }
        catch (ScreenViewCaptureException)
        {
            throw;
        }
        catch (Exception ex) when (ex is SharpGenException or ExternalException or InvalidOperationException or NotSupportedException)
        {
            throw new ScreenViewCaptureException("capture-unavailable", "Windows desktop capture is unavailable.", ex)
            {
                CanRetryCapture = ex is SharpGenException native && IsRecoverableCaptureResult(native.ResultCode.Code)
            };
        }
    }


    public void PrepareVideo(ScreenViewSource source) => _ = D3D11DesktopFrameConverter.PrepareShadersAsync(source.Rotation);

    public Task<ScreenViewEncodedFrame?> CaptureVideoAsync(
        string sourceId,
        ScreenViewCaptureProfile profile,
        int bitrate,
        bool forceKeyFrame,
        CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        lock (_gate)
        {
            cancellationToken.ThrowIfCancellationRequested();
            try
            {
                if (_session is null || !string.Equals(_session.SourceId, sourceId, StringComparison.Ordinal))
                {
                    EndCaptureCore();
                    _session = CreateSession(sourceId);
                }
                return Task.FromResult(_session.CaptureVideo(profile, bitrate, forceKeyFrame));
            }
            catch (ScreenViewCaptureException)
            {
                EndCaptureCore();
                throw;
            }
            catch (Exception ex) when (ex is SharpGenException or ExternalException or InvalidOperationException or NotSupportedException)
            {
                EndCaptureCore();
                throw new ScreenViewCaptureException("capture-device-lost", "The selected display is no longer available.", ex)
                {
                    CanRetryCapture = ex is SharpGenException native && IsRecoverableCaptureResult(native.ResultCode.Code)
                };
            }
        }
    }

    public ScreenViewScreenshot CaptureScreenshot(string sourceId, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        try
        {
            // The still capture opens its own GDI resources and never accesses the live DXGI session.
            OutputLocation? output = EnumerateOutputs().FirstOrDefault(item =>
                string.Equals(item.Id, sourceId, StringComparison.Ordinal));
            if (output is null)
                throw new ScreenViewCaptureException("display-unavailable", "The selected display is no longer available.");
            if ((long)output.Width * output.Height > ScreenViewScreenshotLimits.MaximumPixels)
                throw new ScreenViewCaptureException("screenshot-too-large", "This display is too large for a bounded native-resolution screenshot.");
            cancellationToken.ThrowIfCancellationRequested();
            using Bitmap snapshot = CaptureDesktopBitmap(output);
            return EncodeScreenshot(snapshot, (int)ScreenViewScreenshotLimits.MaximumEncodedBytes, cancellationToken);
        }
        catch (Exception ex) when (ex is Win32Exception or ArgumentException or SharpGenException)
        {
            throw new ScreenViewCaptureException("screenshot-failed", "Windows could not capture the selected display.", ex);
        }
    }

    internal static ScreenViewScreenshot EncodeScreenshot(Bitmap snapshot, int maximumEncodedBytes, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
#pragma warning disable CA2000 // Ownership is transferred through ScreenViewScreenshot on the successful return path.
        var encoded = new BoundedScreenshotStream(maximumEncodedBytes, cancellationToken);
#pragma warning restore CA2000
        try
        {
            snapshot.Save(encoded, ImageFormat.Png);
            cancellationToken.ThrowIfCancellationRequested();
            if (encoded.LimitExceeded)
                throw new ScreenViewCaptureException("screenshot-too-large", "The PNG screenshot exceeds the 64 MiB transfer limit.");
            encoded.Position = 0;
            return new ScreenViewScreenshot(encoded, encoded.Length, snapshot.Width, snapshot.Height);
        }
        catch (Exception ex) when (ex is ExternalException or IOException or NotSupportedException)
        {
            encoded.Dispose();
            cancellationToken.ThrowIfCancellationRequested();
            if (encoded.LimitExceeded)
                throw new ScreenViewCaptureException("screenshot-too-large", "The PNG screenshot exceeds the 64 MiB transfer limit.", ex);
            throw new ScreenViewCaptureException("screenshot-encode-failed", "Windows could not encode the PC screenshot.", ex);
        }
        catch
        {
            encoded.Dispose();
            throw;
        }
    }

    public void EndCapture()
    {
        lock (_gate) EndCaptureCore();
    }

    private static CaptureSession CreateSession(string sourceId)
    {
        OutputLocation? location = EnumerateOutputs().FirstOrDefault(item => string.Equals(item.Id, sourceId, StringComparison.Ordinal));
        if (location is null)
            throw new ScreenViewCaptureException("display-unavailable", "The selected display is no longer available.") { CanRetryCapture = true };

        IDXGIFactory1? factory = null;
        IDXGIAdapter1? adapter = null;
        IDXGIOutput? output = null;
        ID3D11Device? device = null;
        ID3D11DeviceContext? context = null;
        IDXGIOutputDuplication? duplication = null;
        ScreenViewDisplayColor? color = null;
        try
        {
            factory = CreateDXGIFactory1<IDXGIFactory1>();
            EnsureSuccess(factory.EnumAdapters1((uint)location.AdapterIndex, out adapter), "display-unavailable");
            EnsureSuccess(adapter.EnumOutputs((uint)location.OutputIndex, out output), "display-unavailable");
#pragma warning disable CA2000 // CaptureSession takes ownership after creation; the catch path disposes partial results.
            EnsureSuccess(D3D11CreateDevice(
                adapter,
                DriverType.Unknown,
                DeviceCreationFlags.BgraSupport,
                [FeatureLevel.Level_11_1, FeatureLevel.Level_11_0, FeatureLevel.Level_10_1, FeatureLevel.Level_10_0],
                out device,
                out context), "capture-unavailable");
#pragma warning restore CA2000
            duplication = ScreenViewDisplayColor.DuplicateOutput(output, device);
#pragma warning disable CA2000 // CaptureSession takes ownership; the catch path disposes partial creation.
            color = new ScreenViewDisplayColor(output);
#pragma warning restore CA2000
            var session = new CaptureSession(location, device, context, duplication, color);
            device = null;
            context = null;
            duplication = null;
            color = null;
            return session;
        }
        catch
        {
            color?.Dispose();
            duplication?.Dispose();
            context?.Dispose();
            device?.Dispose();
            throw;
        }
        finally
        {
            output?.Dispose();
            adapter?.Dispose();
            factory?.Dispose();
        }
    }

    private static Bitmap CaptureDesktopBitmap(OutputLocation output)
    {
        var bitmap = new Bitmap(output.Width, output.Height, ScreenshotPixelFormat);
        try
        {
            using Graphics graphics = Graphics.FromImage(bitmap);
            graphics.CopyFromScreen(
                output.Left,
                output.Top,
                0,
                0,
                bitmap.Size,
                CopyPixelOperation.SourceCopy);
            return bitmap;
        }
        catch
        {
            bitmap.Dispose();
            throw;
        }
    }

    private static List<OutputLocation> EnumerateOutputs()
    {
        List<OutputLocation> outputs = [];
        using IDXGIFactory1 factory = CreateDXGIFactory1<IDXGIFactory1>();
#pragma warning disable CA2000 // Every successful COM enumeration result is disposed by its immediately enclosing using statement.
        for (uint adapterIndex = 0; ; adapterIndex++)
        {
            Result adapterResult = factory.EnumAdapters1(adapterIndex, out IDXGIAdapter1 adapter);
            if (adapterResult == DxgiResultCode.NotFound) break;
            EnsureSuccess(adapterResult, "capture-unavailable");
            using (adapter)
            {
                for (uint outputIndex = 0; ; outputIndex++)
                {
                    Result outputResult = adapter.EnumOutputs(outputIndex, out IDXGIOutput output);
                    if (outputResult == DxgiResultCode.NotFound) break;
                    EnsureSuccess(outputResult, "capture-unavailable");
                    using (output)
                    {
                        OutputDescription description = output.Description;
                        if (!description.AttachedToDesktop) continue;
                        int width = description.DesktopCoordinates.Right - description.DesktopCoordinates.Left;
                        int height = description.DesktopCoordinates.Bottom - description.DesktopCoordinates.Top;
                        (int dpiX, int dpiY) = GetEffectiveDpi(description.Monitor);
                        int ordinal = outputs.Count + 1;
                        outputs.Add(new OutputLocation(
                            $"display-{adapterIndex + 1}-{outputIndex + 1}",
                            $"Display {ordinal}",
                            (int)adapterIndex,
                            (int)outputIndex,
                            description.DesktopCoordinates.Left,
                            description.DesktopCoordinates.Top,
                            width,
                            height,
                            description.DesktopCoordinates.Left == 0 && description.DesktopCoordinates.Top == 0,
                            description.Rotation,
                            dpiX,
                            dpiY));
                    }
                }
            }
        }
#pragma warning restore CA2000
        return outputs;
    }

    private void EndCaptureCore()
    {
        CaptureSession? retired = _session;
        _session = null;
        retired?.Dispose();
    }

    private static void EnsureSuccess(Result result, string code)
    {
        if (result.Failure)
            throw new ScreenViewCaptureException(code, "Windows desktop capture is unavailable.", new SharpGenException(result))
            {
                CanRetryCapture = IsRecoverableCaptureResult(result.Code)
            };
    }

    internal static ScreenViewCaptureException CreateVideoConversionFailure(Exception cause)
        => CreateDeviceTransitionFailure(cause) ?? new ScreenViewCaptureException(
            "encoder-unavailable", "This graphics adapter cannot prepare the PC display for WebRTC video.", cause);

    internal static ScreenViewCaptureException CreateVideoEncodingFailure(Exception cause)
        => CreateDeviceTransitionFailure(cause) ?? new ScreenViewCaptureException(
            "encoder-failed", "The Windows H.264 encoder could not encode this screen profile.", cause);

    private static ScreenViewCaptureException? CreateDeviceTransitionFailure(Exception cause)
    {
        if (cause is SharpGenException native && IsRecoverableCaptureResult(native.ResultCode.Code))
        {
            return new ScreenViewCaptureException(
                "capture-device-lost", "Windows stopped providing the selected display.", cause)
            {
                CanRetryCapture = true
            };
        }

        return null;
    }

    private static (int X, int Y) GetEffectiveDpi(nint monitor)
    {
        if (monitor == 0 || GetDpiForMonitor(monitor, MonitorDpiType.Effective, out uint x, out uint y) < 0 ||
            x is < 96 or > 960 || y is < 96 or > 960)
        {
            return (96, 96);
        }
        return ((int)x, (int)y);
    }

    private sealed class CaptureSession(
        OutputLocation output,
        ID3D11Device device,
        ID3D11DeviceContext context,
        IDXGIOutputDuplication duplication,
        ScreenViewDisplayColor color) : IDisposable
    {
        private readonly OutputLocation _output = output;
        private readonly ID3D11Device _device = device;
        private readonly ID3D11DeviceContext _context = context;
        private readonly IDXGIOutputDuplication _duplication = duplication;
        private readonly ScreenViewDisplayColor _color = color;
        private ScreenViewCursorUpdate? _lastCursor;
        private D3D11DesktopFrameConverter? _gpuFrameConverter;
        private readonly ScreenViewEncoderSession _encoding = new(device);
        private readonly ScreenViewFramePacer _webRtcFramePacer = new(TimeProvider.System.TimestampFrequency);
        private readonly ScreenViewCursorProjection _videoCursor = new(output.Width, output.Height);

        public string SourceId => _output.Id;

        public ScreenViewEncodedFrame? CaptureVideo(ScreenViewCaptureProfile profile, int bitrate, bool forceKeyFrame)
        {
            if (profile.FramesPerSecond is < 1 or > 60 || bitrate is < 1 or > 100_000_000)
                throw new ArgumentOutOfRangeException(nameof(profile));
            Size videoSize = FitVideoSize(_output.Width, _output.Height, profile);
            int width = videoSize.Width;
            int height = videoSize.Height;
            ScreenViewDevelopmentTrace.Stage("encoder-configure");
            _encoding.Configure(width, height, profile.FramesPerSecond, bitrate, forceKeyFrame);

#pragma warning disable CA2000 // desktopResource is disposed in the finally block for every successful acquisition.
            bool hasDesktopFrame = _gpuFrameConverter?.HasDesktopFrame == true;
            uint frameWait = hasDesktopFrame ? (uint)Math.Ceiling(1000d / profile.FramesPerSecond) : 250u;
            if (hasDesktopFrame && (_gpuFrameConverter!.HasPendingFrame || _encoding.KeyFramePending))
                frameWait = _webRtcFramePacer.WaitMilliseconds(TimeProvider.System.GetTimestamp(), profile.FramesPerSecond);
            ScreenViewDevelopmentTrace.Stage("capture-wait");
            Result acquire = _duplication.AcquireNextFrame(
                frameWait, out OutduplFrameInfo frameInfo, out IDXGIResource desktopResource);
#pragma warning restore CA2000
            if (acquire == DxgiResultCode.WaitTimeout)
            {
                desktopResource?.Dispose();
                return PrepareVideoFrame(null, null, width, height, profile.FramesPerSecond);
            }
            if (acquire == DxgiResultCode.AccessLost || acquire == DxgiResultCode.SessionDisconnected)
            {
                desktopResource?.Dispose();
                throw new ScreenViewCaptureException("capture-device-lost", "Windows stopped providing the selected display.")
                {
                    CanRetryCapture = acquire == DxgiResultCode.AccessLost
                };
            }
            if (acquire.Failure) desktopResource?.Dispose();
            EnsureSuccess(acquire, "capture-failed");
            try
            {
                ScreenViewDevelopmentTrace.Present(frameInfo.LastPresentTime != 0);
                ScreenViewCursorUpdate? cursor = ReadCursor(frameInfo);
                IDXGIResource? newDesktop = ShouldUseDesktopFrame(frameInfo, hasDesktopFrame) ? desktopResource : null;
                return PrepareVideoFrame(newDesktop, cursor, width, height, profile.FramesPerSecond);
            }
            finally
            {
                desktopResource?.Dispose();
                _duplication.ReleaseFrame();
            }
        }

        private ScreenViewEncodedFrame? PrepareVideoFrame(
            IDXGIResource? newDesktop, ScreenViewCursorUpdate? cursor, int width, int height, int framesPerSecond)
        {
            ID3D11Texture2D? surface = null;
            try
            {
                if (newDesktop is not null)
                {
                    // Keep the newest present even if the next encoder slot is still in the future.
                    using ID3D11Texture2D texture = newDesktop.QueryInterface<ID3D11Texture2D>();
                    _gpuFrameConverter ??= new D3D11DesktopFrameConverter(_device, _context, _output.Rotation);
                    _gpuFrameConverter.CopyDesktopFrame(texture);
                }

                ScreenViewDisplayColorProfile colorProfile = _color.Profile;
                if (_gpuFrameConverter is { } converter &&
                    (converter.NeedsRenderNv12(width, height, colorProfile.WhiteScale, colorProfile.IsHdr) || _encoding.KeyFramePending) &&
                    _webRtcFramePacer.ShouldEncode(TimeProvider.System.GetTimestamp(), framesPerSecond))
                {
                    ScreenViewDevelopmentTrace.Stage("gpu-convert");
                    surface = converter.RenderLatestNv12(width, height, colorProfile.WhiteScale, colorProfile.IsHdr);
                }
            }
            catch (Exception ex) when (ex is SharpGenException or ExternalException or InvalidOperationException or NotSupportedException)
            {
                throw CreateVideoConversionFailure(ex);
            }

            if (surface is not null)
            {
                ScreenViewEncodedFrame encoded = EncodeSurface(surface);
                try
                {
                    Size? encodedSize = encoded.Bytes.Length > 0 ? new Size(encoded.Width, encoded.Height) : null;
                    encoded.Cursor = _videoCursor.Update(cursor, _lastCursor, encodedSize);
                    return encoded;
                }
                catch
                {
                    encoded.Dispose();
                    throw;
                }
            }

            cursor = _videoCursor.Update(cursor, _lastCursor);
            return cursor is null ? null : new ScreenViewEncodedFrame([], width, height, framesPerSecond, false, cursor);
        }

        private ScreenViewEncodedFrame EncodeSurface(ID3D11Texture2D surface)
        {
            try
            {
                return _encoding.Encode(surface);
            }
            catch (Exception ex) when (ex is SharpGenException or ExternalException or InvalidOperationException or NotSupportedException)
            {
                throw CreateVideoEncodingFailure(ex);
            }
        }

        private unsafe ScreenViewCursorUpdate? ReadCursor(OutduplFrameInfo frameInfo)
        {
            ScreenViewCursorUpdate next = _lastCursor ?? new ScreenViewCursorUpdate(false, 0, 0, 0, 0, 0, 0, null);
            bool shapeChanged = false;
            if (frameInfo.LastMouseUpdateTime != 0)
            {
                next = next with
                {
                    Visible = frameInfo.PointerPosition.Visible,
                    X = frameInfo.PointerPosition.Position.X,
                    Y = frameInfo.PointerPosition.Position.Y
                };
            }

            uint bufferBytes = frameInfo.PointerShapeBufferSize;
            if (bufferBytes is > 0 and <= MaximumNativeCursorShapeBytes)
            {
                byte[] bytes = ArrayPool<byte>.Shared.Rent((int)bufferBytes);
                try
                {
                    Result result;
                    uint copied;
                    OutduplPointerShapeInfo shape;
                    fixed (byte* buffer = bytes)
                        result = _duplication.GetFramePointerShape(bufferBytes, (nint)buffer, out copied, out shape);

                    // A shape may outgrow its advertised buffer; the desktop frame still belongs to this session.
                    if (result != DxgiResultCode.MoreData)
                        EnsureSuccess(result, "capture-pointer-failed");
                    if (result.Success && copied <= bufferBytes &&
                        TryGetCursorShapeLayout(shape, (int)copied, out int width, out int height))
                    {
                        byte[] png = EncodeCursorShape(shape, bytes, width, height);
                        if (png.Length <= ScreenViewRecordEncoder.MaximumCursorShapeBytes)
                        {
                            shapeChanged = true;
                            next = next with
                            {
                                HotSpotX = Math.Clamp(shape.HotSpot.X, 0, width),
                                HotSpotY = Math.Clamp(shape.HotSpot.Y, 0, height),
                                Width = width,
                                Height = height,
                                PngBytes = png
                            };
                        }
                    }
                }
                finally
                {
                    ArrayPool<byte>.Shared.Return(bytes);
                }
            }

            if (_lastCursor is not null && CursorContentMatches(next, _lastCursor)) return null;
            _lastCursor = next;
            return shapeChanged ? next : next with { PngBytes = null };
        }

        private static byte[] EncodeCursorShape(OutduplPointerShapeInfo shape, byte[] bytes, int width, int height)
        {
            using var bitmap = new Bitmap(width, height, PixelFormat.Format32bppArgb);
            BitmapData data = bitmap.LockBits(new Rectangle(0, 0, bitmap.Width, bitmap.Height), ImageLockMode.WriteOnly, PixelFormat.Format32bppArgb);
            try
            {
                byte[] pixels = new byte[checked(bitmap.Width * bitmap.Height * 4)];
                if (shape.Type == 1)
                {
                    int pitch = checked((int)shape.Pitch);
                    for (int y = 0; y < height; y++)
                        for (int x = 0; x < width; x++)
                        {
                            int mask = 0x80 >> (x & 7);
                            bool andBit = (bytes[y * pitch + (x >> 3)] & mask) != 0;
                            bool xorBit = (bytes[(y + height) * pitch + (x >> 3)] & mask) != 0;
                            int offset = (y * width + x) * 4;
                            byte value = xorBit ? (byte)255 : (byte)0;
                            pixels[offset] = value;
                            pixels[offset + 1] = value;
                            pixels[offset + 2] = value;
                            pixels[offset + 3] = andBit && !xorBit ? (byte)0 : (byte)255;
                        }
                }
                else
                {
                    int sourcePitch = checked((int)shape.Pitch);
                    for (int y = 0; y < height; y++)
                    {
                        Buffer.BlockCopy(bytes, y * sourcePitch, pixels, y * width * 4, width * 4);
                        if (shape.Type == 4)
                            for (int x = 0; x < width; x++) pixels[(y * width + x) * 4 + 3] = 255;
                    }
                }
                for (int y = 0; y < height; y++)
                    Marshal.Copy(pixels, y * width * 4, IntPtr.Add(data.Scan0, y * data.Stride), width * 4);
            }
            finally
            {
                bitmap.UnlockBits(data);
            }
            using var stream = new MemoryStream();
            bitmap.Save(stream, ImageFormat.Png);
            return stream.ToArray();
        }

        public void Dispose()
        {
            _color.Dispose();
            _encoding.Dispose();
            _gpuFrameConverter?.Dispose();
            _gpuFrameConverter = null;
            _duplication.Dispose();
            _context.Dispose();
            _device.Dispose();
        }
    }

    internal static bool TryGetCursorShapeLayout(OutduplPointerShapeInfo shape, int bytes, out int width, out int height)
    {
        width = 0;
        height = 0;
        if (shape.Width is 0 or > MaximumCursorDimension || shape.Height == 0)
            return false;

        uint rows = shape.Height;
        uint minimumPitch;
        if (shape.Type == 1)
        {
            if ((rows & 1) != 0) return false;
            rows /= 2;
            minimumPitch = (shape.Width + 7) / 8;
        }
        else if (shape.Type is 2 or 4)
        {
            minimumPitch = shape.Width * 4;
        }
        else return false;

        if (rows > MaximumCursorDimension || shape.Pitch < minimumPitch || (long)shape.Pitch * shape.Height > bytes)
            return false;
        width = (int)shape.Width;
        height = (int)rows;
        return true;
    }

    internal static Size FitVideoSize(int desktopWidth, int desktopHeight, ScreenViewCaptureProfile profile)
    {
        double scale = Math.Min(1d, Math.Min((double)profile.MaxWidth / desktopWidth, (double)profile.MaxHeight / desktopHeight));
        return new(
            Math.Max(2, (int)Math.Round(desktopWidth * scale)) & ~1,
            Math.Max(2, (int)Math.Round(desktopHeight * scale)) & ~1);
    }

    private static bool CursorContentMatches(ScreenViewCursorUpdate first, ScreenViewCursorUpdate second) =>
        first.Visible == second.Visible && first.X == second.X && first.Y == second.Y &&
        first.HotSpotX == second.HotSpotX && first.HotSpotY == second.HotSpotY &&
        first.Width == second.Width && first.Height == second.Height &&
        (ReferenceEquals(first.PngBytes, second.PngBytes) || (first.PngBytes is not null &&
            second.PngBytes is not null && first.PngBytes.AsSpan().SequenceEqual(second.PngBytes)));

    private sealed record OutputLocation(
        string Id,
        string Label,
        int AdapterIndex,
        int OutputIndex,
        int Left,
        int Top,
        int Width,
        int Height,
        bool IsPrimary,
        ModeRotation Rotation,
        int EffectiveDpiX,
        int EffectiveDpiY);

    private enum MonitorDpiType
    {
        Effective = 0
    }

    [LibraryImport("shcore.dll")]
    private static partial int GetDpiForMonitor(nint monitor, MonitorDpiType dpiType, out uint dpiX, out uint dpiY);

    internal sealed class BoundedScreenshotStream(int maximumLength, CancellationToken cancellationToken) : MemoryStream
    {
        public bool LimitExceeded { get; private set; }

        public override void Write(byte[] buffer, int offset, int count)
        {
            EnsureCapacityFor(count);
            base.Write(buffer, offset, count);
        }

        public override void Write(ReadOnlySpan<byte> buffer)
        {
            EnsureCapacityFor(buffer.Length);
            base.Write(buffer);
        }

        public override void WriteByte(byte value)
        {
            EnsureCapacityFor(1);
            base.WriteByte(value);
        }

        public override void SetLength(long value)
        {
            ArgumentOutOfRangeException.ThrowIfNegative(value);
            Reserve(value);
            base.SetLength(value);
        }

        private void EnsureCapacityFor(int count)
        {
            ArgumentOutOfRangeException.ThrowIfNegative(count);
            Reserve(Position + count);
        }

        private void Reserve(long length)
        {
            cancellationToken.ThrowIfCancellationRequested();
            if (length > maximumLength)
            {
                LimitExceeded = true;
                throw new IOException("The screenshot exceeded its encoded-size limit.");
            }
            if (length > Capacity)
                Capacity = (int)Math.Min(maximumLength, Math.Max(length, Math.Max(256, Capacity * 2L)));
        }
    }
}
