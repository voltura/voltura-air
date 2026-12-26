using System.Net.WebSockets;
using System.Security.Cryptography;
using System.Text;

namespace VolturaAir.Host;

// At most one delayed TLS allocation can supplement a parallel offer.
// Arrival can precede the answer. Only a verified answer releases the update.
internal sealed class LateRelayCandidate(
    string clientId, ScreenViewHostIdentity identity, Func<object, CancellationToken, Task> send)
{
    private readonly Lock _gate = new();
    private string? _offerHash;
    private string? _mid;
    private string? _ufrag;
    private string? _candidate;
    private long _deadline;
    private bool _answered;
    private bool _retired;

    internal void Bind(string offer)
    {
        lock (_gate)
        {
            if (_retired) return;
            string[] lines = offer.Split('\n', StringSplitOptions.TrimEntries);
            _mid = lines.FirstOrDefault(line => line.StartsWith("a=mid:", StringComparison.Ordinal))?[6..];
            _ufrag = lines.FirstOrDefault(line => line.StartsWith("a=ice-ufrag:", StringComparison.Ordinal))?[12..];
            if (_mid is not { Length: > 0 and <= 16 } || string.IsNullOrEmpty(_ufrag) ||
                lines.Any(line => line.StartsWith("a=candidate:", StringComparison.Ordinal) &&
                    line.Contains(" typ relay", StringComparison.Ordinal)))
            {
                Retire();
                return;
            }
            _offerHash = FileTransferNegotiation.HashSdp(offer);
        }
    }

    internal void Gathered(string value)
    {
        lock (_gate)
        {
            if (_retired || _candidate is not null || value.Length > 1026 ||
                _deadline != 0 && (!_answered || Environment.TickCount64 >= _deadline)) return;
            _candidate = value.StartsWith("a=", StringComparison.Ordinal) ? value[2..] : value;
            TrySend();
        }
    }

    internal void Answered()
    {
        lock (_gate)
        {
            if (_retired || _deadline != 0) return;
            // A phone can spend the full gathering budget preparing its answer.
            _deadline = Environment.TickCount64 + 10_000;
            _answered = true;
            TrySend();
        }
    }

    internal void Retire()
    {
        lock (_gate)
        {
            _retired = true;
            _candidate = null;
        }
    }

    private void TrySend()
    {
        if (_retired || !_answered || _offerHash is not { } offerHash || _candidate is not { } candidate ||
            _mid is not { } sdpMid || _ufrag is null) return;
        _candidate = null;
        if (Environment.TickCount64 >= _deadline ||
            !RelayIceCandidateUpdates.IsAllowedCandidate(candidate, _ufrag, CloudMediaMode.Relay)) return;
        _answered = false;
        _ = Task.Run(async () =>
        {
            try
            {
                string transcript = $"VolturaAir cloud-media:ice:v1\n{clientId}\n{offerHash}\n{sdpMid}\n{candidate}";
                string hostSignature = identity.Sign(Encoding.UTF8.GetBytes(transcript));
                lock (_gate)
                {
                    if (_retired || Environment.TickCount64 >= _deadline) return;
                    _retired = true;
                }
                using var lifetime = new CancellationTokenSource(TimeSpan.FromSeconds(2));
                await send(new { type = "cloud.media.ice", offerHash, sdpMid, candidate, hostSignature }, lifetime.Token)
                    .ConfigureAwait(false);
            }
            catch (Exception ex) when (ex is OperationCanceledException or ObjectDisposedException or
                WebSocketException or CryptographicException or InvalidOperationException)
            {
                // Losing an optional route must not close an established media path.
            }
        });
    }
}
