using System.Net;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace VolturaAir.Host.Tests;

public sealed class CloudMediaTests
{
    private const string Offer = "v=0\r\na=ice-ufrag:generation\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\na=mid:0\r\n";
    private const string Candidate = "candidate:1 1 UDP 42 192.0.2.1 1234 typ relay ufrag generation";
    private static RelayTurnConfiguration Grant => new(
        [new(["turns:example.invalid"], "test", "test")], ["turns:example.invalid"],
        DateTimeOffset.UtcNow.AddMinutes(15), 120, DateTimeOffset.UtcNow, RelayScreenQuality.Standard, 400, 450);

    [Theory]
    [InlineData("""{"type":"cloud.media.negotiate","policy":"parallel-v1"}""", true)]
    [InlineData("""{"type":"cloud.media.negotiate","policy":"relay-v1"}""", true)]
    [InlineData("""{"type":"cloud.media.negotiate","policy":"parallel-v2"}""", false)]
    [InlineData("""{"type":"cloud.media.negotiate","policy":"direct-v1"}""", false)]
    [InlineData("""{"type":"cloud.media.negotiate","policy":"parallel-v1","policy":"parallel-v1"}""", false)]
    [InlineData("""{"type":"cloud.media.negotiate","policy":"parallel-v1","url":"other"}""", false)]
    [InlineData("""{"type":"screen.view.start","operationId":"s-1","displayId":"1","clientSignature":"test","turnOnly":true}""", true)]
    [InlineData("""{"type":"screen.view.start","operationId":"s-1","displayId":"1","clientSignature":"test","turnOnly":false}""", false)]
    public void NegotiationAndFallbackRequireExactMessages(string json, bool valid)
    {
        using var document = JsonDocument.Parse(json);
        var root = document.RootElement;
        Assert.Equal(valid, ClientMessageValidator.IsValidAuthenticatedMessage(root, root.GetProperty("type").GetString()!));
    }

    [Fact]
    public void OptionalBridgeFailuresLeaveTheOtherPermittedRoutesUsable()
    {
        const string endpoint = "turns:test:test@example.invalid:443";
        static string Throw(TurnTlsEndpoint _) => throw new SocketException();
        Assert.Throws<SocketException>(() => TurnTlsIceServerMapper.Map([endpoint], Throw));
        Assert.Equal([CloudMedia.DiscoveryUri], TurnTlsIceServerMapper.Map([endpoint], Throw, CloudMedia.DiscoveryUri));
        int index = 0;
        var servers = TurnTlsIceServerMapper.Map([endpoint, endpoint],
            value => ++index == 1 ? Throw(value) : "remaining", CloudMedia.DiscoveryUri);
        Assert.Equal(["remaining", CloudMedia.DiscoveryUri], servers);
    }

    [Fact]
    public void OnlyRecognizedDirectPairsMayOutliveTheAllocation()
    {
        Assert.True(CloudTurnLease.IsDirect("sample typ host\0"u8));
        Assert.True(CloudTurnLease.IsDirect("sample typ srflx raddr sample\0"u8));
        Assert.True(CloudTurnLease.IsDirect("sample typ prflx\0"u8));
        Assert.False(CloudTurnLease.IsDirect("sample typ relay\0"u8));
        Assert.False(CloudTurnLease.IsDirect("sample typ hostx\0"u8));
        Assert.False(CloudTurnLease.IsDirect("sample typ host"u8));
        var clock = new LeaseClock();
        bool direct = false;
        int retired = 0, stopped = 0;
        using var lease = new CloudTurnLease(clock.GetUtcNow().AddHours(1), () => direct, () => retired++, () => stopped++, clock);
        Assert.True(lease.AllowsSend());
        direct = true;
        clock.Advance(TimeSpan.FromHours(1));
        Assert.Equal(1, retired);
        Assert.True(lease.AllowsSend());
        Assert.Equal(0, stopped);
        direct = false;
        Assert.False(lease.AllowsSend());
        clock.Advance(TimeSpan.FromSeconds(1));
        Assert.Equal(1, stopped);
        Assert.Equal(1, retired);
        lease.Dispose();
        clock.Advance(TimeSpan.FromSeconds(1));
        Assert.Equal(1, stopped);
    }

    private sealed class LeaseClock : TimeProvider, ITimer
    {
        private TimerCallback? _tick;
        private long _time;
        public override long TimestampFrequency => TimeSpan.TicksPerSecond;
        public override long GetTimestamp() => _time;
        public override DateTimeOffset GetUtcNow() => DateTimeOffset.UnixEpoch.AddTicks(_time);
        public override ITimer CreateTimer(TimerCallback callback, object? state, TimeSpan dueTime, TimeSpan period)
        {
            _tick = callback;
            return this;
        }
        public bool Change(TimeSpan dueTime, TimeSpan period) => true;
        public void Advance(TimeSpan span)
        {
            _time += span.Ticks;
            _tick?.Invoke(null);
        }
        public void Dispose() => _tick = null;
        public ValueTask DisposeAsync() { Dispose(); return ValueTask.CompletedTask; }
    }

    [Fact]
    public void OnlyAnEncryptedNegotiatedAndCurrentlyEnabledCloudSocketGetsDiscovery()
    {
        using var identity = ScreenViewHostIdentity.CreateEphemeral();
        using var socket = new RelayVirtualWebSocket(Guid.NewGuid(), "route", (_, _) => Task.CompletedTask);
        bool enabled = true;
        void Negotiate() => socket.NegotiateCloudMedia(() => enabled,
            () => new LateRelayCandidate("fixture", identity, (_, _) => Task.CompletedTask));
        var grant = Grant;
        Negotiate();
        Assert.Same(grant, CloudMedia.Select(socket, grant));
        Assert.Null(CloudMedia.Select(socket, grant.WithoutTurn()));
        socket.EnableEncryption(RelaySessionCrypto.CreateHostFromSharedSecretForConformance(new byte[32], "fixture"u8));
        Assert.False(socket.SupportsCloudClock);
        socket.NegotiateCloudMedia(() => true, () => throw new InvalidOperationException(), parallel: false);
        Assert.True(socket.SupportsCloudClock);
        Assert.False(socket.DirectMediaNegotiated);
        Assert.Same(grant, CloudMedia.Select(socket, grant));
        enabled = false;
        Negotiate();
        enabled = true;
        Assert.Same(grant, CloudMedia.Select(socket, grant));
        Negotiate();
        var selected = Assert.IsType<RelayTurnConfiguration>(CloudMedia.Select(socket, grant));
        Assert.Equal(CloudMediaMode.Parallel, selected.Mode);
        Assert.Equal(CloudMedia.DiscoveryUri, selected.DiscoveryUri);
        Assert.NotNull(selected.LateCandidate);
        Assert.Same(grant.IceServers, selected.BrowserServers);
        Assert.Same(grant, CloudMedia.Select(socket, grant, forceRelay: true));
        Assert.Null(CloudMedia.Select(socket, null));
        var direct = selected.WithoutTurn();
        Assert.Equal(selected.MaximumBitrate, direct.MaximumBitrate);
        Assert.Empty(direct.HostIceServerUris);
        Assert.Null(direct.BrowserServers);
        Assert.Null(direct.ExpiresAt);
        Assert.Null(direct.LateCandidate);
        Assert.Same(direct, CloudMedia.Select(socket, direct));
        Assert.Null(CloudMedia.Select(socket, direct, forceRelay: true));
        enabled = false;
        Assert.Same(grant, CloudMedia.Select(socket, grant));
        enabled = true;
        socket.Abort();
        Assert.False(socket.DirectMediaNegotiated);
    }

    [Fact]
    public void OnlyConsistentProviderDenialsPermitACappedDirectAttempt()
    {
        using var quota = JsonDocument.Parse("""{"allowed":false,"directOnly":true,"code":"quota-blocked"}""");
        using var provider = JsonDocument.Parse("""{"allowed":false,"directOnly":true,"code":"credential-unavailable"}""");
        using var injected = JsonDocument.Parse("""{"allowed":false,"directOnly":true,"code":"quota-blocked","iceServers":[]}""");
        var over = new RelayUsageSnapshot(450, DateTimeOffset.UtcNow, 400, 450);
        var below = over with { Bytes = 449 };
        var direct = Assert.IsType<RelayTurnConfiguration>(RelayHostConnection.ReadDirectGrant(
            quota.RootElement, HttpStatusCode.TooManyRequests, over));
        Assert.Equal(CloudMediaMode.Direct, direct.Mode);
        Assert.Equal(RelayScreenQuality.DataSaver, direct.EffectiveQuality);
        Assert.Empty(direct.IceServers);
        Assert.Null(direct.ExpiresAt);
        Assert.NotNull(RelayHostConnection.ReadDirectGrant(provider.RootElement, HttpStatusCode.ServiceUnavailable, below));
        Assert.Null(RelayHostConnection.ReadDirectGrant(provider.RootElement, HttpStatusCode.ServiceUnavailable, over));
        Assert.Null(RelayHostConnection.ReadDirectGrant(quota.RootElement, HttpStatusCode.TooManyRequests, below));
        Assert.Null(RelayHostConnection.ReadDirectGrant(quota.RootElement, HttpStatusCode.Unauthorized, over));
        Assert.Null(RelayHostConnection.ReadDirectGrant(quota.RootElement, HttpStatusCode.TooManyRequests, over with { CutoffBytes = null }));
        Assert.Null(RelayHostConnection.ReadDirectGrant(injected.RootElement, HttpStatusCode.TooManyRequests, over));
    }

    [Fact]
    public void SessionPolicyIsBoundToOneDescriptionBeforeItsFirstMediaSection()
    {
        Assert.Same(Offer, CloudMedia.BindOffer(Offer, Grant));
        Assert.Same(Offer, CloudMedia.BindOffer(Offer, null));
        var parallel = Grant with { Mode = CloudMediaMode.Parallel };
        var offer = CloudMedia.BindOffer(Offer, parallel);
        Assert.Contains("\r\na=x-air-media:parallel-v1\r\nm=video", offer, StringComparison.Ordinal);
        Assert.Contains("\r\na=x-air-media:direct-v1\r\nm=video", CloudMedia.BindOffer(Offer, parallel.WithoutTurn()), StringComparison.Ordinal);
        Assert.NotEqual(FileTransferNegotiation.HashSdp(Offer), FileTransferNegotiation.HashSdp(offer));
        Assert.Throws<InvalidDataException>(() => CloudMedia.BindOffer(offer, parallel));
        Assert.Throws<InvalidDataException>(() => CloudMedia.BindOffer("v=0\r\n", parallel));
        Assert.Throws<InvalidDataException>(() => CloudMedia.BindOffer(Offer.PadRight(ScreenViewProtocol.MaxSdpLength), parallel));
    }

    [Fact]
    public void CandidatePolicyRejectsUnnegotiatedTypesStaleGenerationsAndUnboundedUpdates()
    {
        string host = Candidate.Replace("typ relay", "typ host", StringComparison.Ordinal);
        static bool Accepts(string value, CloudMediaMode mode) =>
            RelayIceCandidateUpdates.IsAllowedCandidate(value, "generation", mode);
        Assert.True(Accepts(Candidate, CloudMediaMode.Relay));
        Assert.True(Accepts(Candidate, CloudMediaMode.Parallel));
        Assert.False(Accepts(Candidate, CloudMediaMode.Direct));
        Assert.True(Accepts(host, CloudMediaMode.Direct));
        Assert.True(Accepts(host, CloudMediaMode.Parallel));
        Assert.False(Accepts(host, CloudMediaMode.Relay));
        Assert.False(Accepts(host.Replace("generation", "old", StringComparison.Ordinal), CloudMediaMode.Parallel));
        Assert.False(Accepts(host.Replace("192.0.2.1", "hidden.local", StringComparison.Ordinal), CloudMediaMode.Parallel));
        Assert.False(Accepts(host + " raddr hidden.local", CloudMediaMode.Parallel));
        Assert.False(Accepts(host + "\r\n", CloudMediaMode.Parallel));
        Assert.False(Accepts(host.PadRight(1025), CloudMediaMode.Parallel));
        string[] masked = ["a=ice-ufrag:generation"];
        Assert.False(RelayIceCandidateUpdates.ReadInitial(masked, CloudMediaMode.Relay, out _, out _));
        Assert.True(RelayIceCandidateUpdates.ReadInitial(masked, CloudMediaMode.Parallel, out _, out _));
        string[] tooMany = [.. masked, .. Enumerable.Range(1, 25).Select(n => "a=" + host.Replace("1234", n.ToString(System.Globalization.CultureInfo.InvariantCulture), StringComparison.Ordinal))];
        Assert.False(RelayIceCandidateUpdates.ReadInitial(tooMany, CloudMediaMode.Parallel, out _, out _));
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task OneLateAllocationIsSignedForTheAnsweredOffer(bool early)
    {
        using var identity = ScreenViewHostIdentity.CreateEphemeral();
        var sent = new TaskCompletionSource<JsonElement>(TaskCreationOptions.RunContinuationsAsynchronously);
        int count = 0;
        var late = new LateRelayCandidate("fixture", identity, (frame, _) =>
        {
            Interlocked.Increment(ref count);
            sent.TrySetResult(JsonSerializer.SerializeToElement(frame));
            return Task.CompletedTask;
        });
        if (early) late.Gathered(Candidate);
        var bound = CloudMedia.BindOffer(Offer, Grant with { Mode = CloudMediaMode.Parallel, LateCandidate = late });
        Assert.False(sent.Task.IsCompleted);
        late.Answered();
        late.Gathered(Candidate);
        var frame = await sent.Task.WaitAsync(TimeSpan.FromSeconds(3), TestContext.Current.CancellationToken);
        late.Gathered(Candidate);
        Assert.Equal(1, Volatile.Read(ref count));
        string hash = FileTransferNegotiation.HashSdp(bound);
        Assert.Equal("cloud.media.ice", frame.GetProperty("type").GetString());
        Assert.True(frame.GetProperty("offerHash").ValueEquals(hash));
        Assert.True(frame.GetProperty("sdpMid").ValueEquals("0"));
        Assert.True(frame.GetProperty("candidate").ValueEquals(Candidate));
        var key = ScreenViewHostIdentity.DecodeBase64Url(identity.PublicKey);
        using var verifier = ECDsa.Create(new ECParameters
        {
            Curve = ECCurve.NamedCurves.nistP256,
            Q = new ECPoint { X = key[1..33], Y = key[33..] }
        });
        byte[] transcript = Encoding.UTF8.GetBytes($"VolturaAir cloud-media:ice:v1\nfixture\n{hash}\n0\n{Candidate}");
        Assert.True(verifier.VerifyData(transcript, ScreenViewHostIdentity.DecodeBase64Url(
            frame.GetProperty("hostSignature").GetString()!), HashAlgorithmName.SHA256, DSASignatureFormat.IeeeP1363FixedFieldConcatenation));
    }
}
