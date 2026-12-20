using System.Buffers;
using System.Text.Json.Serialization;

namespace VolturaAir.Host;

internal enum ScreenViewRateChange { Applied, RestartRequired, Unsupported }

internal interface IScreenViewFrameEncoder : IDisposable
{
    bool TryRequestKeyFrame();
    bool TrySetBitrate(int bitrate);
    ScreenViewRateChange ChangeRate(int framesPerSecond, int bitrate);
    ScreenViewEncodedFrame Encode(Vortice.Direct3D11.ID3D11Texture2D surface);
}

internal static class ScreenViewScreenshotLimits
{
    internal const long MaximumPixels = 7680L * 4320L;
    internal const long MaximumEncodedBytes = 64L * 1024L * 1024L;
    internal const string Format = "image/png";
}

public enum ScreenViewRotation
{
    Identity,
    Rotate90,
    Rotate180,
    Rotate270
}

// Desktop bounds have the orientation already applied by Windows.
public sealed record ScreenViewSource(
    string Id,
    string Label,
    int Width,
    int Height,
    bool IsPrimary,
    [property: JsonIgnore] int DesktopLeft = 0,
    [property: JsonIgnore] int DesktopTop = 0,
    [property: JsonIgnore] ScreenViewRotation Rotation = ScreenViewRotation.Identity,
    [property: JsonIgnore] int EffectiveDpiX = 96,
    [property: JsonIgnore] int EffectiveDpiY = 96);

internal sealed record ScreenViewStartResult(
    bool Succeeded,
    string Code,
    string Message,
    string? OfferSdp = null,
    string? HostSignature = null,
    IReadOnlyList<RelayIceServer>? IceServers = null,
    DateTimeOffset? TurnExpiresAt = null,
    long? RelayUsageBytes = null,
    DateTimeOffset? RelayUsageCheckedAt = null,
    RelayScreenQuality? RelayScreenQuality = null);

internal sealed record ScreenViewOperationResult(bool Succeeded, string Code, string Message);

internal sealed record ScreenViewScreenshotResult(
    bool Succeeded,
    string Code,
    string Message,
    string? FileName = null,
    ScreenViewScreenshot? Screenshot = null,
    ScreenViewCaptureLifetime CaptureLifetime = default);

internal readonly record struct ScreenViewCaptureLifetime(CancellationToken View, CancellationToken Display)
{
    public bool IsCancellationRequested => View.IsCancellationRequested || Display.IsCancellationRequested;
}

internal sealed record ScreenPointerDispatchResult(bool Succeeded, string Code, string Message);

internal sealed record ScreenViewSourcesResult(
    bool Succeeded,
    string Code,
    string Message,
    IReadOnlyList<ScreenViewSource> Sources);

public sealed record ScreenViewCursorUpdate(
    bool Visible,
    int X,
    int Y,
    int HotSpotX,
    int HotSpotY,
    int Width,
    int Height,
    byte[]? PngBytes);

public sealed record ScreenViewCaptureProfile(
    int MaxWidth,
    int MaxHeight,
    int FramesPerSecond = 30);

// A captured frame belongs to the send loop until the synchronous RTP send returns.
public sealed class ScreenViewEncodedFrame(
    byte[] bytes,
    int width,
    int height,
    int framesPerSecond,
    bool isKeyFrame,
    ScreenViewCursorUpdate? cursor = null) : IDisposable
{
    private byte[]? _bytes = bytes;
    private int _length = bytes.Length;
    private readonly bool _pooled;

    internal ScreenViewEncodedFrame(int length, int width, int height, int framesPerSecond)
        : this(ArrayPool<byte>.Shared.Rent(length), width, height, framesPerSecond, false)
    {
        _length = length;
        _pooled = true;
    }

    private byte[] Storage => _bytes ?? throw new ObjectDisposedException(nameof(ScreenViewEncodedFrame));
    internal Span<byte> WritableBytes => Storage.AsSpan(0, _length);
    public ReadOnlySpan<byte> Bytes => WritableBytes;
    public int Width { get; } = width;
    public int Height { get; } = height;
    public int FramesPerSecond { get; } = framesPerSecond;
    public bool IsKeyFrame { get; internal set; } = isKeyFrame;
    public ScreenViewCursorUpdate? Cursor { get; internal set; } = cursor;

    // The encoder supplies a separate, corrected header. Keep the much larger
    // picture in the same rental whenever its spare capacity permits.
    internal void ReplacePrefix(int consumed, ReadOnlySpan<byte> header)
    {
        if (!_pooled) throw new InvalidOperationException("Only the encoder may rewrite frame headers.");
        ReadOnlySpan<byte> picture = Bytes[consumed..];
        int length = checked(header.Length + picture.Length);
        byte[] current = Storage;
        byte[] output = length <= current.Length ? current : ArrayPool<byte>.Shared.Rent(length);
        picture.CopyTo(output.AsSpan(header.Length));
        header.CopyTo(output);
        if (!ReferenceEquals(current, output)) ReturnBuffer(current, _length);
        else if (length < _length) current.AsSpan(length, _length - length).Clear();
        _bytes = output;
        _length = length;
    }

    public void Dispose()
    {
        byte[]? data = Interlocked.Exchange(ref _bytes, null);
        if (_pooled && data is not null) ReturnBuffer(data, _length);
    }

    private static void ReturnBuffer(byte[] data, int length)
    {
        data.AsSpan(0, length).Clear();
        ArrayPool<byte>.Shared.Return(data);
    }
}

public sealed record ScreenViewScreenshot(Stream Content, long Length, int Width, int Height) : IAsyncDisposable
{
    public ValueTask DisposeAsync() => Content.DisposeAsync();
}

public interface IScreenViewCaptureSource
{
    IReadOnlyList<ScreenViewSource> GetSources();
    // Pre-connection preparation is limited to device-independent data.
    void PrepareVideo(ScreenViewSource source) { }
    Task<ScreenViewEncodedFrame?> CaptureVideoAsync(
        string sourceId,
        ScreenViewCaptureProfile profile,
        int bitrate,
        bool forceKeyFrame,
        CancellationToken cancellationToken) =>
        Task.FromException<ScreenViewEncodedFrame?>(new ScreenViewCaptureException(
            "encoder-unavailable",
            "This screen capture source does not provide WebRTC video."));
    ScreenViewScreenshot CaptureScreenshot(string sourceId, CancellationToken cancellationToken) =>
        throw new ScreenViewCaptureException(
            "screenshot-unavailable",
            "This screen capture source does not provide screenshots.");
    void EndCapture();
}

internal sealed class ScreenViewCaptureException(string code, string message, Exception? innerException = null) : Exception(message, innerException)
{
    public string Code { get; } = code;
    public bool CanRetryCapture { get; init; }
}
