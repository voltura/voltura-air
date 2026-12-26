using Microsoft.Win32;

namespace VolturaAir.Host.Tests;

[Collection(AppPermissionSettingsCollection.Name)]
public sealed class CloudMediaPreferenceTests : IsolatedHostSettingsTest
{
    [Theory]
    [InlineData(null, false)]
    [InlineData(1, false)]
    [InlineData(0, true)]
    [InlineData(42, true)]
    [InlineData("1", true)]
    public void UpgradesKeepExplicitChoicesAndDefaultToAutomatic(object? saved, bool forceTurn)
    {
        using var key = Registry.CurrentUser.CreateSubKey(HostSettingsRegistry.SettingsKeyPath, writable: true);
        if (saved is not null) key.SetValue("DirectCloudMedia", saved);
        AppDeveloperSettings.RefreshMediaPolicy();

        var official = RelayEndpointDescriptor.Official();
        Assert.Equal(forceTurn, AppDeveloperSettings.ForceTurnRelayForMedia());
        Assert.Equal(!forceTurn, WebHostService.AllowsDirectCloudMedia(official));
        Assert.False(WebHostService.AllowsDirectCloudMedia(official with { ServiceId = "custom-v1" }));
        Assert.False(WebHostService.AllowsDirectCloudMedia(null));
        Assert.Equal(saved, key.GetValue("DirectCloudMedia"));
    }

    [Fact]
    public void ForceTurnPersistsAndBlocksDirectAttemptsOnAnAlreadyPairedSocket()
    {
        using var socket = new RelayVirtualWebSocket(Guid.NewGuid(), "route", (_, _) => Task.CompletedTask);
        socket.EnableEncryption(RelaySessionCrypto.CreateHostFromSharedSecretForConformance(new byte[32], "fixture"u8));
        var official = RelayEndpointDescriptor.Official();
        void Negotiate(bool parallel) => socket.NegotiateCloudMedia(
            () => WebHostService.AllowsDirectCloudMedia(official),
            () => throw new InvalidOperationException(), parallel);
        Negotiate(parallel: true);
        Assert.True(socket.DirectMediaNegotiated);
        using var key = Registry.CurrentUser.OpenSubKey(HostSettingsRegistry.SettingsKeyPath)!;
        var changes = 0;
        void OnChanged(object? sender, EventArgs args) => changes++;
        AppDeveloperSettings.Changed += OnChanged;
        try
        {
            AppDeveloperSettings.SetForceTurnRelayForMedia(true);
            Assert.False(socket.DirectMediaNegotiated);
            Negotiate(parallel: true);
            Assert.False(socket.DirectMediaNegotiated);
            Negotiate(parallel: false);
            AppDeveloperSettings.SetForceTurnRelayForMedia(true);
            AppDeveloperSettings.RefreshMediaPolicy();
            Assert.True(AppDeveloperSettings.ForceTurnRelayForMedia());
            Assert.Equal(0, key.GetValue("DirectCloudMedia"));
            Assert.Equal(1, changes);

            AppDeveloperSettings.SetForceTurnRelayForMedia(false);
            AppDeveloperSettings.RefreshMediaPolicy();
            Assert.False(socket.DirectMediaNegotiated);
            Negotiate(parallel: true);
            Assert.True(socket.DirectMediaNegotiated);
            Assert.Equal(1, key.GetValue("DirectCloudMedia"));
            Assert.Equal(2, changes);
        }
        finally
        {
            AppDeveloperSettings.Changed -= OnChanged;
        }
    }
}
