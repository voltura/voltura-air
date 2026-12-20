using System.Numerics;
using Vortice.D3DCompiler;
using Vortice.Direct3D;
using Vortice.Direct3D11;
using Vortice.DXGI;

namespace VolturaAir.Host;

/// <summary>
/// Scales and converts Desktop Duplication textures entirely on the GPU.
/// The duplicated texture is never retained
/// after the corresponding DXGI frame is released.
/// </summary>
internal sealed class D3D11DesktopFrameConverter : IDisposable
{
    private const string ShaderSource = """
        Texture2D<float4> Desktop : register(t0);
        SamplerState LinearSampler : register(s0);
        cbuffer ColorParameters : register(b0) { float4 ColorScale; };

        struct VertexOutput
        {
            float4 Position : SV_Position;
            float2 Uv : TEXCOORD0;
        };

        VertexOutput VertexMain(uint vertexId : SV_VertexID)
        {
            VertexOutput output;
            float2 uv = float2((vertexId << 1) & 2, vertexId & 2);
            output.Position = float4(uv * float2(2.0, -2.0) + float2(-1.0, 1.0), 0.0, 1.0);
            output.Uv = uv;
            return output;
        }

        float3 LinearToSrgb(float3 value)
        {
            float3 low = value * 12.92;
            float3 high = 1.055 * pow(value, 1.0 / 2.4) - 0.055;
            return lerp(low, high, step(0.0031308, value));
        }

        float3 ToneMapScRgb(float3 value)
        {
            value = max(value * ColorScale.x, 0.0);
            float3 mapped = (value * (2.51 * value + 0.03)) / (value * (2.43 * value + 0.59) + 0.14);
            return LinearToSrgb(saturate(mapped));
        }

        float2 RotateUv(float2 uv)
        {
        #if ROTATION == 1
            return float2(uv.y, 1.0 - uv.x);
        #elif ROTATION == 2
            return float2(1.0 - uv.x, 1.0 - uv.y);
        #elif ROTATION == 3
            return float2(1.0 - uv.y, uv.x);
        #else
            return uv;
        #endif
        }

        float4 SampleDesktop(float2 uv)
        {
            float2 dims;
            Desktop.GetDimensions(dims.x, dims.y);
        #if ROTATION == 1 || ROTATION == 3
            float2 outputSize = ColorScale.wz;
        #else
            float2 outputSize = ColorScale.zw;
        #endif
            float2 ratio = dims / outputSize;
            // A single bilinear fetch already averages an exact 2x2 block.
            [branch] if (all(ratio <= 1.0) || all(ratio == 2.0))
                return Desktop.SampleLevel(LinearSampler, uv, 0);

            // Split the pixel footprint at the nearest source texel boundary.
            // At up to 3:1 each half spans at most two texels, so its area
            // average is one bilinear fetch per quadrant. Keep the same
            // four-fetch budget for larger reductions by sampling quarters.
            float2 a, b, weight;
            if (any(ratio > 3.0))
            {
                a = uv - 0.25 / outputSize;
                b = uv + 0.25 / outputSize;
                weight = 0.5;
            }
            else
            {
                float2 center = uv * dims;
                float2 split = round(center);
                float2 left = 0.5 * ratio + split - center;
                float2 right = ratio - left;
                a = (split - 1.5 + 1.0 / max(1.0, left)) / dims;
                b = (split + 1.5 - 1.0 / max(1.0, right)) / dims;
                weight = saturate(right / ratio);
            }
            return lerp(
                lerp(Desktop.SampleLevel(LinearSampler, a, 0),
                     Desktop.SampleLevel(LinearSampler, float2(b.x, a.y), 0), weight.x),
                lerp(Desktop.SampleLevel(LinearSampler, float2(a.x, b.y), 0),
                     Desktop.SampleLevel(LinearSampler, b, 0), weight.x),
                weight.y);
        }

        float4 PixelMain(VertexOutput input) : SV_Target
        {
            float4 color = SampleDesktop(RotateUv(input.Uv));
        #if HDR_INPUT
            color.rgb = ColorScale.y > 0.5 ? ToneMapScRgb(color.rgb)
                : LinearToSrgb(saturate(color.rgb));
        #endif
            return float4(saturate(color.rgb), 1.0);
        }
        """;

    private static readonly Lazy<ReadOnlyMemory<byte>> VertexBytecode = new(() => Compiler.Compile(
        ShaderSource, "VertexMain", "VolturaAirScreenView.hlsl", "vs_5_0", ShaderFlags.OptimizationLevel3),
        LazyThreadSafetyMode.PublicationOnly);
    private static readonly Lazy<PixelShaderBytecode>[] PixelBytecode =
    [
        CreatePixelShaderCompilation(0),
        CreatePixelShaderCompilation(1),
        CreatePixelShaderCompilation(2),
        CreatePixelShaderCompilation(3)
    ];
    private static int _preparingShaders;

    private readonly bool _unrotated;
    private readonly ID3D11Device _device;
    private readonly ID3D11DeviceContext _context;
    private readonly ID3D11VertexShader _vertexShader;
    private readonly ID3D11PixelShader _sdrPixelShader;
    private readonly ID3D11PixelShader _hdrPixelShader;
    private readonly ID3D11SamplerState _sampler;
    private readonly ID3D11Buffer _colorParameters;
    private float _whiteScale;
    private bool _toneMapHdr;
    private readonly ID3D11VideoDevice _videoDevice;
    private readonly ID3D11VideoContext _videoContext;
    private ID3D11Texture2D? _shaderInput;
    private ID3D11ShaderResourceView? _shaderInputView;
    private ID3D11Texture2D? _renderTarget;
    private ID3D11RenderTargetView? _renderTargetView;
    private ID3D11VideoProcessorEnumerator? _videoEnumerator;
    private ID3D11VideoProcessor? _videoProcessor;
    private ID3D11VideoProcessorInputView? _videoInputView;
    private ID3D11Texture2D? _nv12Target;
    private ID3D11VideoProcessorOutputView? _videoOutputView;
    private Texture2DDescription _inputDescription;
    private int _outputWidth;
    private int _outputHeight;
    private readonly VideoProcessorStream[] _processorStreams = new VideoProcessorStream[1];
    public bool HasDesktopFrame => _shaderInputView is not null;
    public bool HasPendingFrame { get; private set; }

    public D3D11DesktopFrameConverter(ID3D11Device device, ID3D11DeviceContext context, ModeRotation rotation)
    {
        _device = device;
        _context = context;
        try
        {
            _videoDevice = device.QueryInterface<ID3D11VideoDevice>();
            _videoContext = context.QueryInterface<ID3D11VideoContext>();
            int rotationValue = rotation switch
            {
                ModeRotation.Rotate90 => 1,
                ModeRotation.Rotate180 => 2,
                ModeRotation.Rotate270 => 3,
                _ => 0
            };
            _unrotated = rotationValue == 0;
            _vertexShader = _device.CreateVertexShader(VertexBytecode.Value.Span);
            PixelShaderBytecode pixels = PixelBytecode[rotationValue].Value;
            _sdrPixelShader = _device.CreatePixelShader(pixels.Sdr.Span);
            _hdrPixelShader = _device.CreatePixelShader(pixels.Hdr.Span);
            _sampler = _device.CreateSamplerState(new SamplerDescription(
                Filter.MinMagMipLinear,
                TextureAddressMode.Clamp,
                0,
                1,
                ComparisonFunction.Always,
                0,
                float.MaxValue));
            _colorParameters = _device.CreateBuffer(new BufferDescription(16, BindFlags.ConstantBuffer, ResourceUsage.Default));
        }
        catch { Dispose(); throw; }
    }

    // Only immutable compiler output is shared. The converter still creates its own GPU resources.
    internal static async Task PrepareShadersAsync(ScreenViewRotation rotation)
    {
        Lazy<PixelShaderBytecode> pixels = PixelBytecode[(int)rotation];
        if (pixels.IsValueCreated || Interlocked.Exchange(ref _preparingShaders, 1) != 0) return;
        try
        {
            // A failed prewarm leaves capture free to retry via its usual error path.
            await Task.Run(() =>
            {
                _ = VertexBytecode.Value;
                _ = pixels.Value;
            }).ConfigureAwait(ConfigureAwaitOptions.SuppressThrowing);
        }
        finally { Volatile.Write(ref _preparingShaders, 0); }
    }

    public ID3D11Texture2D RenderNv12(ID3D11Texture2D source, int outputWidth, int outputHeight, float whiteScale = 1f, bool toneMapHdr = true)
    {
        CopyDesktopFrame(source);
        return RenderLatestNv12(outputWidth, outputHeight, whiteScale, toneMapHdr)!;
    }

    public void CopyDesktopFrame(ID3D11Texture2D source)
    {
        EnsureInputResources(source.Description);
        _context.CopyResource(_shaderInput!, source);
        HasPendingFrame = true;
    }

    internal bool NeedsRenderNv12(int outputWidth, int outputHeight, float whiteScale, bool toneMapHdr) =>
        HasDesktopFrame && (HasPendingFrame || _outputWidth != outputWidth || _outputHeight != outputHeight ||
            _whiteScale != whiteScale || _toneMapHdr != toneMapHdr);

    public ID3D11Texture2D? RenderLatestNv12(int outputWidth, int outputHeight, float whiteScale = 1f, bool toneMapHdr = true)
    {
        ArgumentOutOfRangeException.ThrowIfLessThan(outputWidth, 2);
        ArgumentOutOfRangeException.ThrowIfLessThan(outputHeight, 2);
        if (!HasDesktopFrame) return null;
        bool parametersChanged = _whiteScale != whiteScale || _toneMapHdr != toneMapHdr ||
            _outputWidth != outputWidth || _outputHeight != outputHeight;
        if (!HasPendingFrame && !parametersChanged) return _nv12Target;
        EnsureOutputResources(outputWidth, outputHeight);
        if (parametersChanged)
        {
            Vector4 parameters = new(whiteScale, toneMapHdr ? 1 : 0, outputWidth, outputHeight);
            _context.UpdateSubresource(in parameters, _colorParameters);
            _whiteScale = whiteScale;
            _toneMapHdr = toneMapHdr;
        }

        if (_renderTargetView is not null)
        {
            _context.IASetPrimitiveTopology(PrimitiveTopology.TriangleList);
            _context.RSSetViewport(0, 0, outputWidth, outputHeight);
            _context.OMSetRenderTargets(_renderTargetView);
            _context.VSSetShader(_vertexShader);
            _context.PSSetShader(IsScRgb(_inputDescription.Format) ? _hdrPixelShader : _sdrPixelShader);
            _context.PSSetShaderResource(0, _shaderInputView!);
            _context.PSSetSampler(0, _sampler);
            _context.PSSetConstantBuffer(0, _colorParameters);
            _context.Draw(3, 0);
            _context.PSUnsetShaderResource(0);
            _context.UnsetRenderTargets();
        }
        _videoContext.VideoProcessorBlt(_videoProcessor!, _videoOutputView!, 0, _processorStreams).CheckError();
        HasPendingFrame = false;
        return _nv12Target!;
    }

    private static Lazy<PixelShaderBytecode> CreatePixelShaderCompilation(int rotation) =>
        new(() => new PixelShaderBytecode(CompilePixelShader(rotation, false), CompilePixelShader(rotation, true)),
            LazyThreadSafetyMode.PublicationOnly);

    private readonly record struct PixelShaderBytecode(ReadOnlyMemory<byte> Sdr, ReadOnlyMemory<byte> Hdr);

    private static ReadOnlyMemory<byte> CompilePixelShader(int rotation, bool hdrInput)
    {
        ShaderMacro[] macros =
        [
            new ShaderMacro("ROTATION", rotation.ToString(System.Globalization.CultureInfo.InvariantCulture)),
            new ShaderMacro("HDR_INPUT", hdrInput ? "1" : "0")
        ];
        return Compiler.Compile(
            ShaderSource,
            macros,
            "PixelMain",
            "VolturaAirScreenView.hlsl",
            "ps_5_0",
            ShaderFlags.OptimizationLevel3);
    }

    private bool CanUseDirectInput(Format format) => _unrotated && format == Format.B8G8R8A8_UNorm;

    private void EnsureInputResources(Texture2DDescription sourceDescription)
    {
        if (_shaderInputView is not null
            && _inputDescription.Width == sourceDescription.Width
            && _inputDescription.Height == sourceDescription.Height
            && _inputDescription.Format == sourceDescription.Format)
        {
            return;
        }

        _shaderInputView?.Dispose();
        _shaderInputView = null;
        _shaderInput?.Dispose();
        _shaderInput = null;
        // A video processor input view needs the same binding as the intermediate target.
        BindFlags bindings = BindFlags.ShaderResource;
        if (CanUseDirectInput(sourceDescription.Format)) bindings |= BindFlags.RenderTarget;
        var description = new Texture2DDescription(
            sourceDescription.Format,
            sourceDescription.Width,
            sourceDescription.Height,
            1,
            1,
            bindings,
            ResourceUsage.Default,
            CpuAccessFlags.None);
        _shaderInput = _device.CreateTexture2D(description);
        _shaderInputView = _device.CreateShaderResourceView(_shaderInput);
        _inputDescription = sourceDescription;
        // A direct video input view belongs to this particular desktop texture.
        _outputWidth = _outputHeight = 0;
    }

    private void EnsureOutputResources(int width, int height)
    {
        if (_nv12Target is not null && _outputWidth == width && _outputHeight == height) return;

        ReleaseOutputResources();
        if (!CanUseDirectInput(_inputDescription.Format) ||
            _inputDescription.Width != width || _inputDescription.Height != height)
        {
            var renderDescription = new Texture2DDescription(
                Format.B8G8R8A8_UNorm,
                (uint)width,
                (uint)height,
                1,
                1,
                BindFlags.RenderTarget | BindFlags.ShaderResource,
                ResourceUsage.Default,
                CpuAccessFlags.None);
            _renderTarget = _device.CreateTexture2D(renderDescription);
            _renderTargetView = _device.CreateRenderTargetView(_renderTarget);
        }
        var videoDescription = new VideoProcessorContentDescription
        {
            InputFrameFormat = VideoFrameFormat.Progressive,
            InputFrameRate = new Rational(30, 1),
            InputWidth = (uint)width,
            InputHeight = (uint)height,
            OutputFrameRate = new Rational(30, 1),
            OutputWidth = (uint)width,
            OutputHeight = (uint)height,
            Usage = VideoUsage.OptimalSpeed
        };
        _videoEnumerator = _videoDevice.CreateVideoProcessorEnumerator(videoDescription);
        _videoEnumerator.CheckVideoProcessorFormat(Format.B8G8R8A8_UNorm, out VideoProcessorFormatSupport inputSupport).CheckError();
        _videoEnumerator.CheckVideoProcessorFormat(Format.NV12, out VideoProcessorFormatSupport outputSupport).CheckError();
        if (!inputSupport.HasFlag(VideoProcessorFormatSupport.Input) || !outputSupport.HasFlag(VideoProcessorFormatSupport.Output))
            throw new NotSupportedException("The graphics adapter cannot convert the desktop surface to NV12 video.");
        _videoProcessor = _videoDevice.CreateVideoProcessor(_videoEnumerator, 0);
        // Full-range sRGB pixels -> limited-range BT.709 YCbCr, independent of
        // resolution/driver defaults (which otherwise commonly select BT.601).
        _videoContext.VideoProcessorSetStreamColorSpace(_videoProcessor, 0,
            new VideoProcessorColorSpace { RGB_Range = 0, YCbCr_Matrix = 1, Nominal_Range = 2 });
        _videoContext.VideoProcessorSetOutputColorSpace(_videoProcessor,
            new VideoProcessorColorSpace { YCbCr_Matrix = 1, Nominal_Range = 1 });
        _videoContext.VideoProcessorSetStreamAutoProcessingMode(_videoProcessor, 0, false);
        var inputViewDescription = new VideoProcessorInputViewDescription
        {
            FourCC = 0,
            ViewDimension = VideoProcessorInputViewDimension.Texture2D,
            Texture2D = new Texture2DVideoProcessorInputView { MipSlice = 0, ArraySlice = 0 }
        };
        _videoInputView = _videoDevice.CreateVideoProcessorInputView(_renderTarget ?? _shaderInput!, _videoEnumerator, inputViewDescription);
        _processorStreams[0] = new VideoProcessorStream { Enable = true, InputSurface = _videoInputView };
        var nv12Description = new Texture2DDescription(
            Format.NV12,
            (uint)width,
            (uint)height,
            1,
            1,
            BindFlags.RenderTarget | BindFlags.VideoEncoder,
            ResourceUsage.Default,
            CpuAccessFlags.None);
        _nv12Target = _device.CreateTexture2D(nv12Description);
        var outputViewDescription = new VideoProcessorOutputViewDescription
        {
            ViewDimension = VideoProcessorOutputViewDimension.Texture2D,
            Texture2D = new Texture2DVideoProcessorOutputView { MipSlice = 0 }
        };
        _videoOutputView = _videoDevice.CreateVideoProcessorOutputView(_nv12Target, _videoEnumerator, outputViewDescription);
        _outputWidth = width;
        _outputHeight = height;
    }

    internal static bool IsScRgb(Format format) => format == Format.R16G16B16A16_Float;

    private void ReleaseOutputResources()
    {
        _outputWidth = _outputHeight = 0;
        _videoOutputView?.Dispose();
        _nv12Target?.Dispose();
        _videoInputView?.Dispose();
        _videoProcessor?.Dispose();
        _videoEnumerator?.Dispose();
        _renderTargetView?.Dispose();
        _renderTarget?.Dispose();
        _renderTarget = null;
        _renderTargetView = null;
    }

    public void Dispose()
    {
        ReleaseOutputResources();
        _shaderInputView?.Dispose();
        _shaderInput?.Dispose();
        _sampler?.Dispose();
        _colorParameters?.Dispose();
        _hdrPixelShader?.Dispose();
        _sdrPixelShader?.Dispose();
        _vertexShader?.Dispose();
        _videoContext?.Dispose();
        _videoDevice?.Dispose();
    }
}
