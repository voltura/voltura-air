using System.Net.WebSockets;

namespace VolturaAir.Host.Features.Apps;

internal sealed class AppsPreviewSession(
    string id,
    string clientId,
    WebSocket socket,
    string offerOperationId,
    CancellationTokenSource cancellation)
{
    internal string Id { get; } = id;
    internal string ClientId { get; } = clientId;
    internal WebSocket Socket { get; } = socket;
    internal string OfferOperationId { get; } = offerOperationId;
    internal CancellationTokenSource Cancellation { get; } = cancellation;
    internal CancellationToken Token => Cancellation.Token;
    internal TaskCompletionSource AnswerApplied { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
    internal IFileTransferWebRtcPeer? Peer { get; set; }
    internal RelayTurnConfiguration? Relay { get; set; }
    internal string? OfferHash { get; set; }
    internal string? RelayTrickleMid { get; private set; }
    internal RelayIceCandidateUpdates? CandidateUpdates { get; set; }
    internal bool AnswerStarted { get; set; }
    internal bool Retiring { get => Volatile.Read(ref field); set => Volatile.Write(ref field, value); }
    internal Task? RunTask { get; set; }
    internal long RelayPayloadBytes { get; set; }
    internal bool IncludesVolturaAir { get => Volatile.Read(ref field); set => Volatile.Write(ref field, value); }

    internal string PrepareOffer(string sdp)
    {
        const string marker = "a=x-voltura-apps-relay-trickle:1\r\n";
        if (Relay is null || Peer?.SupportsRemoteIceCandidates != true ||
            sdp.Length + marker.Length > ScreenViewProtocol.MaxSdpLength)
            return sdp;
        string[] lines = sdp.Split('\n', StringSplitOptions.TrimEntries | StringSplitOptions.RemoveEmptyEntries);
        int media = sdp.IndexOf("\nm=", StringComparison.Ordinal);
        if (media < 0 || GetDataChannelMid(lines) is not { } mid) return sdp;
        RelayTrickleMid = mid;
        return sdp.Insert(media + 1, marker);
    }

    internal RelayIceCandidateUpdates? ReadCandidateUpdates(string operationId, string answerSdp, string answerHash,
        Func<string, string, bool> addRemoteCandidate)
    {
        if (RelayTrickleMid is not { } mid || OfferHash is null || Peer is null) return null;
        string[] lines = answerSdp.Split('\n', StringSplitOptions.TrimEntries | StringSplitOptions.RemoveEmptyEntries);
        if (GetDataChannelMid(lines) != mid) return null;
        return RelayIceCandidateUpdates.FromDescription(addRemoteCandidate, () => Cancellation.IsCancellationRequested,
            mid, lines, operationId, OfferHash, answerHash, Socket, DateTimeOffset.UtcNow,
            Relay?.Mode ?? CloudMediaMode.Relay);
    }

    private static string? GetDataChannelMid(string[] lines)
    {
        int media = Array.FindIndex(lines, line => line.StartsWith("m=", StringComparison.Ordinal));
        if (media < 0 || lines[media].Split(' ', StringSplitOptions.RemoveEmptyEntries)
                is not ["m=application", var port, "UDP/DTLS/SCTP", "webrtc-datachannel"] ||
            !ushort.TryParse(port, System.Globalization.NumberStyles.None,
                System.Globalization.CultureInfo.InvariantCulture, out ushort portNumber) || portNumber == 0 ||
            Array.FindIndex(lines, media + 1, line => line.StartsWith("m=", StringComparison.Ordinal)) >= 0)
            return null;
        string? mid = null;
        string? bundle = null;
        const string midPrefix = "a=mid:";
        const string bundlePrefix = "a=group:BUNDLE";
        for (int index = 0; index < lines.Length; index++)
        {
            string line = lines[index];
            if (index < media && line.StartsWith("a=candidate:", StringComparison.OrdinalIgnoreCase)) return null;
            if (line.StartsWith(bundlePrefix, StringComparison.Ordinal) &&
                (line.Length == bundlePrefix.Length || char.IsWhiteSpace(line[bundlePrefix.Length])))
            {
                if (bundle is not null || index >= media) return null;
                bundle = line;
            }
            if (!line.StartsWith(midPrefix, StringComparison.Ordinal)) continue;
            if (mid is not null || index < media) return null;
            mid = line[midPrefix.Length..];
            if (mid.Length is < 1 or > 16 || !mid.All(c => char.IsAsciiLetterOrDigit(c) || c is '.' or '-' or '_'))
                return null;
        }
        return bundle is null || bundle == $"{bundlePrefix} {mid}" ? mid : null;
    }
}
