namespace VolturaAir.Host;

// A cloud grant and its quality limits outlive the choice of ICE path.
// A null grant must never turn a cloud request into a LAN request.
internal enum CloudMediaMode { Relay, Parallel, Direct }

internal static class CloudMedia
{
    internal const string Parallel = "parallel-v1";
    internal const string Relay = "relay-v1";
    internal const string DiscoveryUri = "stun:stun.cloudflare.com:3478";

    internal static RelayTurnConfiguration? Select(object owner, RelayTurnConfiguration? grant, bool forceRelay = false)
    {
        if (grant is null) return null;
        if (forceRelay || owner is not RelayVirtualWebSocket { DirectMediaNegotiated: true } socket)
            return grant.Mode == CloudMediaMode.Relay ? grant : null;
        return grant.Mode == CloudMediaMode.Direct ? grant : grant with
        {
            Mode = CloudMediaMode.Parallel,
            LateCandidate = socket.CreateLateCandidate()
        };
    }

    // The existing offer signature, answer and late-candidate proofs all
    // authenticate this exact description, including the selected policy.
    internal static string BindOffer(string sdp, RelayTurnConfiguration? grant)
    {
        if (grant is null || grant.RelayOnly) return sdp;
        string policy = grant.Mode == CloudMediaMode.Direct ? "direct-v1" : Parallel;
        int firstMedia = sdp.IndexOf("\nm=", StringComparison.Ordinal);
        if (firstMedia < 0 || sdp.Contains("a=x-air-media:", StringComparison.OrdinalIgnoreCase))
            throw new InvalidDataException("Invalid media description.");
        string bound = sdp.Insert(firstMedia + 1, $"a=x-air-media:{policy}\r\n");
        if (bound.Length > ScreenViewProtocol.MaxSdpLength) throw new InvalidDataException("Media offer too large.");
        grant.LateCandidate?.Bind(bound);
        return bound;
    }
}
