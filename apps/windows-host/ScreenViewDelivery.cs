namespace VolturaAir.Host;

internal enum ScreenViewDeliveryState { Waiting, SlowStart, Healthy, Unhealthy }

// Owned by ScreenViewQualityController under its lock. A frozen picture in
// browser statistics can mean that DXGI had nothing new to send.
internal sealed class ScreenViewDelivery
{
    private static readonly TimeSpan IdleThreshold = TimeSpan.FromMilliseconds(300);
    private static readonly TimeSpan FeedbackWindow = TimeSpan.FromSeconds(3);
    private DateTimeOffset _lastVideoAt;
    private DateTimeOffset _lastQuietAt;
    private DateTimeOffset _lastReportAt;
    private (DateTimeOffset Due, DateTimeOffset Until)? _firstPicture;
    private int _framesSent;
    private int _deliveredEstimate;
    private bool _behind;

    public bool ConfirmedEstimate => _deliveredEstimate > 0;

    public void Sent(int encodedBytes, DateTimeOffset now)
    {
        if (_lastVideoAt == default)
        {
            // Allow for the actual keyframe at the High preset. Waiting for
            // another browser sample can add a full quarter second of video.
            double seconds = encodedBytes * 8d / RelayTurnConfiguration.HighBitrate;
            _firstPicture = (now.AddSeconds(Math.Clamp(seconds, 0.35, 1)), now.AddSeconds(2));
        }
        _lastVideoAt = now;
        _framesSent++;
    }

    public bool Idle(DateTimeOffset now)
    {
        if (_lastVideoAt == default || now - _lastVideoAt < IdleThreshold) return false;
        _lastQuietAt = now;
        return true;
    }

    public bool IsEstimateLagging(int bitrate, DateTimeOffset now)
    {
        if (now - _lastQuietAt < IdleThreshold) return true;
        if (_behind || now - _lastReportAt >= FeedbackWindow) return false;
        return now - _lastQuietAt < FeedbackWindow ||
            (ConfirmedEstimate && bitrate >= _deliveredEstimate * 0.9);
    }

    public ScreenViewDeliveryState Observe(ScreenViewReceiverQuality quality, int fps, int estimate, DateTimeOffset now)
    {
        // Compare consecutive reports, allowing for pictures in flight. A
        // missing browser counter is zero and cannot prove delivery or loss.
        int sent = _framesSent;
        _framesSent = 0;
        bool comparable = now - _lastReportAt < FeedbackWindow && sent >= 4;
        _lastReportAt = now;
        int missing = sent - quality.FramesDecoded;
        bool decoded = quality.FramesDecoded > 0;
        bool lagging = decoded && comparable && missing > Math.Max(1, Math.Max(sent, fps) / 10);
        _behind = quality.PacketsLost > 0 || quality.FramesDropped > 0 || lagging;
        _deliveredEstimate = comparable && !_behind && decoded ? estimate : 0;

        if (_firstPicture is { } first)
        {
            bool started = decoded || quality.Width > 0 || quality.Height > 0 || quality.FramesPerSecond > 0;
            bool slow = now >= first.Due && now < first.Until && sent >= 4 && now - _lastVideoAt < IdleThreshold &&
                (!started || (lagging && missing > sent / 2));
            if (started || slow || now >= first.Until) _firstPicture = null;
            if (slow) return ScreenViewDeliveryState.SlowStart;
        }

        bool quiet = now - _lastQuietAt < FeedbackWindow;
        if ((quality.FreezeCount > 0 && (_behind || !quiet)) ||
            (lagging && !quiet) ||
            quality.FramesDropped > Math.Max(3, quality.FramesDecoded / 10))
            return ScreenViewDeliveryState.Unhealthy;
        // A retransmitted packet can still arrive in time to show every picture.
        return decoded && !lagging ? ScreenViewDeliveryState.Healthy : ScreenViewDeliveryState.Waiting;
    }
}
