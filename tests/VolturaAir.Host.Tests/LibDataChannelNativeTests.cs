using System.Runtime.InteropServices;
using Configuration = VolturaAir.Host.LibDataChannelNative.Configuration;

namespace VolturaAir.Host.Tests;

public sealed class LibDataChannelNativeTests
{
    [Fact]
    public void BundledLibraryCreatesAndReleasesScreenTracksBeforeNegotiation()
    {
        // The real peer sets up H.264, Opus and the events channel here. Do not
        // create an offer, gather candidates or capture the user's desktop.
        using var peer = new ScreenViewWebRtcPeer();
        Assert.False(peer.Connected.IsCompleted);
        Assert.False(peer.TransportStopped);
        Assert.False(peer.TrySendEvent([1]));
        Assert.False(peer.TrySendOpus([1], 0));
        peer.Dispose();
        Assert.True(peer.Connected.IsCanceled);
    }

    [Fact]
    public void ConfigurationMatchesTheBundledRtcHeaderOnWindowsX64()
    {
        // MSVC x64 layout of rtcConfiguration in libdatachannel 0.25.0.
        Assert.Equal(88, Marshal.SizeOf<Configuration>());
        CheckOffset(nameof(Configuration.CertificatePemFile), 40);
        CheckOffset(nameof(Configuration.KeyPemFile), 48);
        CheckOffset(nameof(Configuration.KeyPemPass), 56);
        CheckOffset(nameof(Configuration.IceTransportPolicy), 64);
        CheckOffset(nameof(Configuration.ForceMediaTransport), 71);
        CheckOffset(nameof(Configuration.Mtu), 76);
        CheckOffset(nameof(Configuration.MaxMessageSize), 80);
        CheckOffset(nameof(Configuration.DisableFingerprintVerification), 84);
        Assert.Equal(0, new Configuration().DisableFingerprintVerification);
        Assert.Equal(56, Marshal.SizeOf<LibDataChannelNative.TrackInit>());
        Assert.Equal(64, Marshal.SizeOf<LibDataChannelNative.PacketizerInit>());

        static void CheckOffset(string field, int offset) =>
            Assert.Equal(offset, Marshal.OffsetOf<Configuration>(field).ToInt32());
    }
}
