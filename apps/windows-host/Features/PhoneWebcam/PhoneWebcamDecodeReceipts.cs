namespace VolturaAir.Host.Features.PhoneWebcam;

internal sealed record PhoneWebcamReceipt(int Width, int Height, double? Fps, bool Stalled);

// Called under the session gate. The decoder only updates counters. The existing
// watchdog samples them, including while no new pictures are arriving.
internal sealed class PhoneWebcamDecodeReceipts
{
    private int _width;
    private int _height;
    private long _frames;
    private long? _sampledAt;
    private bool _stalled;

    internal void NoteFrame(int width, int height)
    {
        if (width != _width || height != _height)
        {
            _width = width;
            _height = height;
            _sampledAt = null;
        }
        ++_frames;
    }

    internal PhoneWebcamReceipt? Sample(TimeProvider clock, long lastFrame)
    {
        if (_width is < 1 or > 4096 || _height is < 1 or > 4096) return null;

        long now = clock.GetTimestamp();
        bool stalled = clock.GetElapsedTime(lastFrame, now) >= TimeSpan.FromSeconds(3);
        double? fps = null;
        if (_sampledAt is long previous && stalled == _stalled)
        {
            TimeSpan elapsed = clock.GetElapsedTime(previous, now);
            if (elapsed < TimeSpan.FromMilliseconds(1900)) return null;
            double rate = Math.Round(_frames / elapsed.TotalSeconds, 1);
            if (!stalled && rate is > 0 and <= 60) fps = rate;
        }

        _sampledAt = now;
        _frames = 0;
        _stalled = stalled;
        return new(_width, _height, fps, stalled);
    }
}
