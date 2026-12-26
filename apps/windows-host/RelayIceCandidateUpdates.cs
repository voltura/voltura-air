using System.Globalization;
using System.Net;
using System.Net.Sockets;
using System.Net.WebSockets;

namespace VolturaAir.Host;

// One signed Relay answer owns this candidate stream, including during handover.
internal sealed class RelayIceCandidateUpdates(
    Func<string, string, bool> addRemoteCandidate,
    Func<bool> transportStopped,
    string mid,
    string operationId,
    string offerHash,
    string answerHash,
    string iceUfrag,
    HashSet<string> candidates,
    WebSocket owner,
    DateTimeOffset expiresAt,
    CloudMediaMode mode)
{
    private const int MaximumCandidates = 24;
    internal const string BundleMid = "0";
    private readonly Lock _gate = new();
    private readonly Queue<string> _queued = new();
    private bool _draining;
    private bool _retired;
    private Task _drainTask = Task.CompletedTask;

    public string OperationId { get; } = operationId;
    public string OfferHash { get; } = offerHash;
    public string AnswerHash { get; } = answerHash;
    public bool IsOpen(DateTimeOffset now) => now < expiresAt;
    public bool IsOwnedBy(WebSocket? socket) => ReferenceEquals(owner, socket);

    public static RelayIceCandidateUpdates? FromAnswer(
        IScreenViewWebRtcPeer peer, string operationId, string offerHash, string answerHash, string sdp, WebSocket owner, DateTimeOffset now,
        CloudMediaMode mode = CloudMediaMode.Relay)
    {
        string[] lines = sdp.Split('\n', StringSplitOptions.TrimEntries | StringSplitOptions.RemoveEmptyEntries);
        string? bundle = lines.FirstOrDefault(line => line.StartsWith("a=group:BUNDLE ", StringComparison.Ordinal));
        if (bundle?.Split(' ', StringSplitOptions.RemoveEmptyEntries) is not [_, BundleMid, ..]) return null;

        return FromDescription(peer.TryAddRemoteCandidate, () => peer.TransportStopped,
            BundleMid, lines, operationId, offerHash, answerHash, owner, now, mode);
    }

    internal static RelayIceCandidateUpdates? FromDescription(
        Func<string, string, bool> addRemoteCandidate, Func<bool> transportStopped, string mid,
        string[] lines, string operationId, string offerHash, string answerHash, WebSocket owner, DateTimeOffset now,
        CloudMediaMode mode = CloudMediaMode.Relay)
    {
        return ReadInitial(lines, mode, out string ufrag, out var initial)
            ? new(addRemoteCandidate, transportStopped, mid, operationId, offerHash, answerHash,
                ufrag, initial, owner, now.AddSeconds(10), mode)
            : null;
    }

    internal static bool ReadInitial(string[] lines, CloudMediaMode mode, out string ufrag, out HashSet<string> initial)
    {
        const string UfragPrefix = "a=ice-ufrag:";
        string[] ufrags = [.. lines.Where(line => line.StartsWith(UfragPrefix, StringComparison.Ordinal))
            .Select(line => line[UfragPrefix.Length..]).Distinct(StringComparer.Ordinal)];
        initial = new(StringComparer.Ordinal);
        ufrag = ufrags.Length == 1 ? ufrags[0] : "";
        if (ufrag.Length == 0 || ufrag.Length > 256) return false;

        foreach (string line in lines)
        {
            if (!line.StartsWith("a=candidate:", StringComparison.OrdinalIgnoreCase)) continue;
            string value = line[2..];
            if (!IsAllowedCandidate(value, ufrag, mode)) return false;
            initial.Add(value);
        }
        // A privacy-masked browser may initiate checks from its own local
        // address without ever exposing that address in its signed SDP.
        return initial.Count <= MaximumCandidates && (initial.Count > 0 || mode != CloudMediaMode.Relay);
    }

    public bool AcceptsCandidate(string candidate, string candidateMid)
    {
        lock (_gate)
        {
            if (_retired || candidates.Count >= MaximumCandidates || candidates.Contains(candidate)) return false;
        }
        return string.Equals(candidateMid, mid, StringComparison.Ordinal) && IsAllowedCandidate(candidate, iceUfrag, mode);
    }

    public bool TryQueue(string candidate)
    {
        lock (_gate)
        {
            if (_retired || candidates.Count >= MaximumCandidates || !candidates.Add(candidate)) return false;
            _queued.Enqueue(candidate);
            if (_draining) return true;
            _draining = true;
            _drainTask = Task.Run(Drain);
            return true;
        }
    }

    public void Retire() => _ = RetireAsync();

    internal Task RetireAsync()
    {
        lock (_gate)
        {
            _retired = true;
            _queued.Clear();
            return _drainTask;
        }
    }

    private void Drain()
    {
        while (!transportStopped())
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
            try { _ = addRemoteCandidate(candidate, mid); }
            catch (Exception ex) when (
                ex is ObjectDisposedException or ScreenViewWebRtcException or FileTransferWebRtcException or
                EntryPointNotFoundException or DllNotFoundException or BadImageFormatException)
            {
            }
        }
        Retire();
    }

    internal static bool IsAllowedCandidate(string candidate, string iceUfrag, CloudMediaMode mode)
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
            fields[6] != "typ") return false;
        if (fields[7] == "relay" ? mode == CloudMediaMode.Direct :
            mode == CloudMediaMode.Relay || fields[7] is not ("host" or "srflx" or "prflx")) return false;
        for (int index = 8; index < fields.Length; index += 2)
        {
            if (fields[index] == "ufrag" && fields[index + 1] != iceUfrag) return false;
            if (fields[index] == "raddr" && !IsLiteralAddress(fields[index + 1])) return false;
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
