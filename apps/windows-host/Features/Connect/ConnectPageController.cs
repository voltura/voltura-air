using System.Globalization;
using VolturaAir.Host.Ui;

namespace VolturaAir.Host.Features.Connect;

internal sealed class ConnectPageController(
    PairingManager pairingManager,
    WebHostService webHost,
    string? clientUrl,
    bool usePublicScreenshotPairingUrl,
    bool useDevelopmentHostedApp,
    HostClipboardFeedback clipboard,
    Action requestViewRefresh,
    Action openConnectionPage,
    IntroductionController? introduction = null)
{
    private bool _includeIcon = true;
    private readonly PairingLinkController _pairingLinks = new(
        pairingManager,
        webHost.ServerUrl,
        clientUrl,
        webHost.TransportMode,
        webHost.RelayRouteId,
        webHost.RelayEndpoint,
        webHost.EnhancedCapabilitiesEnabled,
        webHost.SecureDirectRouteId,
        useDevelopmentHostedApp);

    public string PairingUrl => _pairingLinks.Url;

    public string ServerUrl => _pairingLinks.ServerUrl;

    public string PageSubtitle => FormatPageSubtitle(webHost.TransportMode);

    public ConnectPageView CreateView()
    {
        if (_pairingLinks.RefreshIfDue(DateTimeOffset.UtcNow))
        {
            _includeIcon = true;
        }
        var pairingLink = GetVisiblePairingUrl();
        var hasMultipleAdapters = LanAddressSelector.GetCandidates()
            .Select(candidate => candidate.AdapterId)
            .Distinct(StringComparer.OrdinalIgnoreCase)
            .Skip(1)
            .Any();
        return new ConnectPageView(
            PairingQrCodeRenderer.Create(pairingLink, _includeIcon),
            pairingLink,
            webHost.ServerUrl,
            webHost.RelayEndpoint?.IsOfficial == false ? "Custom relay" : webHost.SelectedAdapterName,
            hasMultipleAdapters,
            webHost.AdvertisedHostAddress,
            webHost.Port.ToString(CultureInfo.InvariantCulture),
            webHost.AddressSelectionWarning,
            webHost.SelectedAdapterName,
            webHost.PortSelectionWarning,
            _pairingLinks.RefreshAt,
            CreateNewCode,
            () => clipboard.Copy(GetVisiblePairingUrl(), "Link copied"),
            openConnectionPage,
            usesRelay: webHost.TransportMode == ConnectionTransportMode.Relay,
            showIntroduction: introduction?.IsVisible == true,
            dismissIntroduction: () => { introduction?.Dismiss(); requestViewRefresh(); },
            copyStandardLocalLink: _pairingLinks.StandardLocalUrl is null ? null : () => clipboard.Copy(_pairingLinks.StandardLocalUrl, "Standard Local link copied"));
    }

    public void CreateNewCode(bool userInitiated)
    {
        _pairingLinks.CreateNew();
        _includeIcon = !userInitiated;
        requestViewRefresh();
    }

    private string GetVisiblePairingUrl()
    {
        return usePublicScreenshotPairingUrl ? ProductWebsite.Url : _pairingLinks.Url;
    }

    internal static string FormatPageSubtitle(ConnectionTransportMode mode) =>
        mode == ConnectionTransportMode.Relay
            ? "Pair a phone, tablet, or browser from any internet connection."
            : "Pair a phone, tablet, or browser on the same network.";
}
