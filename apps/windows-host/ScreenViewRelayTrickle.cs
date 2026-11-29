using System.Globalization;
using System.Net;
using System.Net.Sockets;
using System.Net.WebSockets;

namespace VolturaAir.Host;

// One signed Relay answer owns this candidate stream, including during handover.
internal sealed class ScreenViewRelayTrickle(
    IScreenViewWebRtcPeer peer,
    string operationId,
    string offerHash,
    string answerHash,
    string iceUfrag,
    HashSet<string> candidates,
    WebSocket owner,
    DateTimeOffset expiresAt)
{
    private const int MaximumCandidates = 24;
    internal const string BundleMid = "0";
    private readonly Lock _gate = new();
    private readonly Queue<string> _queued = new();
    private bool _draining;
    private bool _retired;

    public string OperationId { get; } = operationId;
    public string OfferHash { get; } = offerHash;
    public string AnswerHash { get; } = answerHash;
    public bool IsOpen(DateTimeOffset now) => now < expiresAt;
    public bool IsOwnedBy(WebSocket? socket) => ReferenceEquals(owner, socket);

    public static ScreenViewRelayTrickle? FromAnswer(
        IScreenViewWebRtcPeer peer, string operationId, string offerHash, string answerHash, string sdp, WebSocket owner, DateTimeOffset now)
    {
        string[] lines = sdp.Split('\n', StringSplitOptions.TrimEntries | StringSplitOptions.RemoveEmptyEntries);
        string? bundle = lines.FirstOrDefault(line => line.StartsWith("a=group:BUNDLE ", StringComparison.Ordinal));
        if (bundle?.Split(' ', StringSplitOptions.RemoveEmptyEntries) is not [_, BundleMid, ..]) return null;

        const string UfragPrefix = "a=ice-ufrag:";
        string[] ufrags = [.. lines.Where(line => line.StartsWith(UfragPrefix, StringComparison.Ordinal))
            .Select(line => line[UfragPrefix.Length..]).Distinct(StringComparer.Ordinal)];
        if (ufrags is not [var ufrag] || ufrag.Length == 0) return null;

        var initial = new HashSet<string>(StringComparer.Ordinal);
        foreach (string line in lines)
        {
            if (!line.StartsWith("a=candidate:", StringComparison.OrdinalIgnoreCase)) continue;
            string value = line[2..];
            if (!IsRelayCandidate(value, ufrag)) return null;
            initial.Add(value);
        }
        return initial.Count is > 0 and <= MaximumCandidates
            ? new(peer, operationId, offerHash, answerHash, ufrag, initial, owner, now.AddSeconds(10))
            : null;
    }

    public bool AcceptsCandidate(string candidate, string mid)
    {
        lock (_gate)
        {
            if (_retired || candidates.Count >= MaximumCandidates || candidates.Contains(candidate)) return false;
        }
        return string.Equals(mid, BundleMid, StringComparison.Ordinal) && IsRelayCandidate(candidate, iceUfrag);
    }

    public bool TryQueue(string candidate)
    {
        lock (_gate)
        {
            if (_retired || candidates.Count >= MaximumCandidates || !candidates.Add(candidate)) return false;
            _queued.Enqueue(candidate);
            if (_draining) return true;
            _draining = true;
        }
        _ = Task.Run(Drain);
        return true;
    }

    public void Retire()
    {
        lock (_gate)
        {
            _retired = true;
            _queued.Clear();
        }
    }

    private void Drain()
    {
        while (!peer.TransportStopped)
        {
            string? candidate;
            lock (_gate)
            {
                if (_retired || !_queued.TryDequeue(out candidate))
                {
                    _draining = false;
                    return;
                }
            }
            try { _ = peer.TryAddRemoteCandidate(candidate, BundleMid); }
            catch (Exception ex) when (
                ex is ObjectDisposedException or ScreenViewWebRtcException or
                EntryPointNotFoundException or DllNotFoundException or BadImageFormatException)
            {
            }
        }
        Retire();
    }

    private static bool IsRelayCandidate(string candidate, string iceUfrag)
    {
        const string Prefix = "candidate:";
        if (candidate.Length is < 1 or > 1024 || !candidate.StartsWith(Prefix, StringComparison.Ordinal) ||
            candidate.Any(character => character is < ' ' or > '~')) return false;
        string[] fields = candidate.Split(' ', StringSplitOptions.RemoveEmptyEntries);
        if (fields.Length < 8 || fields.Length % 2 != 0 || fields[0].Length <= Prefix.Length ||
            fields[1] != "1" || !string.Equals(fields[2], "udp", StringComparison.OrdinalIgnoreCase) ||
            !uint.TryParse(fields[3], NumberStyles.None, CultureInfo.InvariantCulture, out _) ||
            !IsLiteralAddress(fields[4]) ||
            !ushort.TryParse(fields[5], NumberStyles.None, CultureInfo.InvariantCulture, out ushort port) || port == 0 ||
            fields[6] != "typ" || fields[7] != "relay") return false;
        for (int index = 8; index < fields.Length; index += 2)
        {
            if (fields[index] == "ufrag" && fields[index + 1] != iceUfrag) return false;
        }
        return true;
    }

    private static bool IsLiteralAddress(string address)
    {
        if (!address.All(character => char.IsAsciiHexDigit(character) || character is ':' or '.') ||
            !IPAddress.TryParse(address, out IPAddress? parsed)) return false;
        return parsed.AddressFamily == AddressFamily.InterNetworkV6 ||
            string.Equals(address, parsed.ToString(), StringComparison.Ordinal);
    }
}
