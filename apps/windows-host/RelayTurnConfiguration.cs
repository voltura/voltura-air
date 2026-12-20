namespace VolturaAir.Host;

internal sealed record RelayIceServer(IReadOnlyList<string> Urls, string Username, string Credential);

internal sealed record RelayUsageSnapshot(
    long Bytes,
    DateTimeOffset CheckedAt,
    long? WarningBytes,
    long? CutoffBytes);

internal sealed class RelayQuotaReachedException : Exception
{
}

internal sealed record RelayTurnConfiguration(
    IReadOnlyList<RelayIceServer> IceServers,
    IReadOnlyList<string> HostIceServerUris,
    DateTimeOffset ExpiresAt,
    long UsageBytes,
    DateTimeOffset CheckedAt,
    RelayScreenQuality EffectiveQuality,
    long? WarningBytes = null,
    long? CutoffBytes = null)
{
    internal const int DataSaverBitrate = 2_000_000;
    internal const int StandardBitrate = 4_000_000;
    internal const int HighBitrate = 8_000_000;

    public int MaximumBitrate => EffectiveQuality switch
    {
        RelayScreenQuality.DataSaver => DataSaverBitrate,
        RelayScreenQuality.High => HighBitrate,
        _ => StandardBitrate
    };
}
