using System.Runtime.InteropServices;
using Concentus;
using Concentus.Enums;

namespace VolturaAir.Host;

internal static class OpusCodecs
{
    internal const int SampleRate = 48_000;
    internal const int Channels = 2;
    private const OpusApplication Application = OpusApplication.OPUS_APPLICATION_RESTRICTED_LOWDELAY;

#pragma warning disable CS0618 // The factory would probe for another native library on fallback.
    internal static IOpusDecoder CreateMicrophoneDecoder(string? libraryPath = null) =>
        Open<IOpusDecoder>(libraryPath, static () => OpusCodecFactory.CreateDecoder(SampleRate, Channels),
            static () => new Concentus.Structs.OpusDecoder(SampleRate, Channels));

    internal static IOpusEncoder CreateScreenEncoder(ScreenViewSoundQuality soundQuality, string? libraryPath = null)
    {
        IOpusEncoder encoder = Open<IOpusEncoder>(libraryPath, static () => OpusCodecFactory.CreateEncoder(SampleRate, Channels, Application),
            static () => new Concentus.Structs.OpusEncoder(SampleRate, Channels, Application));
#pragma warning restore CS0618
        try
        {
            encoder.UseVBR = true;
            encoder.UseConstrainedVBR = true;
            ApplyScreenProfile(encoder, soundQuality);
            return encoder;
        }
        catch
        {
            encoder.Dispose();
            throw;
        }
    }

    private static T Open<T>(string? libraryPath, Func<T> native, Func<T> managed)
    {
        // Preload the app-local DLL before Concentus resolves "opus" by name.
        // Never consult PATH or change the process-wide codec switch on fallback.
        libraryPath ??= Path.Combine(AppContext.BaseDirectory, "opus.dll");
        if (!NativeLibrary.TryLoad(libraryPath, out var library)) return managed();
        try
        {
            return native();
        }
        finally
        {
            NativeLibrary.Free(library);
        }
    }

    internal static void ApplyScreenProfile(IOpusEncoder encoder, ScreenViewSoundQuality soundQuality)
    {
        ScreenViewSoundEncodingProfile profile = ScreenViewSoundQualityProfile.Encoding(soundQuality);
        encoder.Bitrate = profile.Bitrate;
        encoder.ForceChannels = profile.Channels;
    }
}
