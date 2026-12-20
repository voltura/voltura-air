using System.Runtime.InteropServices;
using SharpGen.Runtime;
using Vortice.Direct3D11;

namespace VolturaAir.Host;

// Capture-session subowner: separates encoder recovery from DXGI frame acquisition so
// timeout/pacing cannot consume a recovery request and native failures can be tested.
internal sealed class ScreenViewEncoderSession : IDisposable
{
    private readonly Func<int, int, int, int, IScreenViewFrameEncoder> _create;
    private IScreenViewFrameEncoder? _encoder;
    private int _width, _height, _fps, _bitrate;
    private bool _keyFrameControlIgnored;
    private bool _rateChangePending;
    private bool _rateChangeUnsupported;
    private bool _disposed;

    public ScreenViewEncoderSession(ID3D11Device device) : this(
        (width, height, fps, bitrate) => new ScreenViewHardwareH264Encoder(device, width, height, fps, bitrate))
    {
    }

    internal ScreenViewEncoderSession(Func<int, int, int, int, IScreenViewFrameEncoder> create) => _create = create;

    public bool KeyFramePending { get; private set; } = true;

    public void Configure(int width, int height, int fps, int bitrate, bool requestKeyFrame)
    {
        ObjectDisposedException.ThrowIf(_disposed, this);
        KeyFramePending |= requestKeyFrame;
        if (width != _width || height != _height)
        {
            ResetEncoder();
        }
        else if (_encoder is not null)
        {
            // Coalesce changes until DXGI supplies a surface at the new rate.
            _rateChangePending |= fps != _fps;
            // Some drivers reject the live bitrate control but accept the same
            // budget through media types, just like a frame-rate change.
            if (!_rateChangePending && bitrate != _bitrate)
                _rateChangePending = !_encoder.TrySetBitrate(bitrate);
            if (_rateChangePending)
            {
                if (_rateChangeUnsupported) ResetEncoder();
                KeyFramePending = true;
            }
        }
        (_width, _height, _fps, _bitrate) = (width, height, fps, bitrate);
    }

    public ScreenViewEncodedFrame Encode(ID3D11Texture2D surface)
    {
        ObjectDisposedException.ThrowIf(_disposed, this);
        if (_rateChangePending)
        {
            _rateChangePending = false;
            if (TryChangeRate(surface) is { } changed)
            {
                KeyFramePending = false;
                return changed;
            }
            ResetEncoder();
        }
        if (KeyFramePending && _encoder is not null &&
            (_keyFrameControlIgnored || !_encoder.TryRequestKeyFrame()))
        {
            _encoder.Dispose();
            _encoder = null;
        }
        bool created = _encoder is null;
        _encoder ??= _create(_width, _height, _fps, _bitrate);
        ScreenViewEncodedFrame frame = _encoder.Encode(surface);
        if (KeyFramePending)
        {
            if (created && !frame.IsKeyFrame)
            {
                frame.Dispose();
                throw new ScreenViewCaptureException("encoder-failed", "The screen encoder did not provide a recovery frame.");
            }
            _keyFrameControlIgnored = !frame.IsKeyFrame;
            KeyFramePending = !frame.IsKeyFrame;
        }
        return frame;
    }

    private ScreenViewEncodedFrame? TryChangeRate(ID3D11Texture2D surface)
    {
        try
        {
            ScreenViewRateChange change = _encoder!.ChangeRate(_fps, _bitrate);
            // A driver may lock the keyframe interval once streaming starts.
            // Replace this transform without disabling other rate changes.
            if (change == ScreenViewRateChange.RestartRequired) return null;
            if (change == ScreenViewRateChange.Applied)
            {
                _encoder.TryRequestKeyFrame();
                ScreenViewEncodedFrame first = _encoder.Encode(surface);
                if (first.IsKeyFrame) return first;
                first.Dispose();
            }
        }
        catch (Exception ex) when (ex is SharpGenException or ExternalException or InvalidOperationException
            or NotSupportedException or ScreenViewCaptureException)
        {
            // Some drivers accept the new types but fail on the first input or output.
        }
        _rateChangeUnsupported = true;
        return null;
    }

    private void ResetEncoder()
    {
        _encoder?.Dispose();
        _encoder = null;
        _rateChangePending = false;
        _keyFrameControlIgnored = false;
        KeyFramePending = true;
    }

    public void Dispose()
    {
        if (_disposed) return;
        _disposed = true;
        _encoder?.Dispose();
        _encoder = null;
    }
}
