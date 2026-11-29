using System.Text.Json.Nodes;
using VolturaAir.Host;

namespace VolturaAir.Host.Tests;

public sealed partial class WebHostAppsTests
{
    private const string RelayClient = "apps-relay-phone";
    private const string RelayList = "apps-relay-list";
    private const string RelayAnswer = "apps-relay-answer";
    private const string FirstCandidate = "candidate:1 1 udp 1 192.0.2.10 51000 typ relay ufrag phone";
    private const string LaterCandidate = "candidate:2 1 udp 1 192.0.2.11 51001 typ relay ufrag phone";
    private const string RelayMarker = "a=x-voltura-apps-relay-trickle:1\r\n";
    private const string RelayAnswerSdp = "v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\ns=apps\r\nt=0 0\r\n" +
        "a=group:BUNDLE data\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\na=mid:data\r\n" +
        "a=ice-ufrag:phone\r\na=sctp-port:5000\r\na=" + FirstCandidate + "\r\n";

    [Fact]
    public async Task SignedRelayAnswerUsesLaterCandidatesToDeliverTheRequestedPreview()
    {
        var peers = new FakeAppsPreviewPeerFactory { SupportsRemoteIceCandidates = true, WaitForRemoteCandidate = true };
        var windows = new FakeAppsWindowAdapter { PreviewContent = [0xff, 0xd8, 0xff, 0xd9] };
        await using var fixture = await WebHostFixture.StartAsync(appsWindowAdapter: windows,
            fileTransferPeerFactory: peers, isolatedAppsPreviewRelay: PreviewRelay());
        using var key = new PairingTestKey();
        using var socket = await PairAsync(fixture, RelayClient, key.PublicKey);
        var (list, offer) = await RequestPreviewOfferAsync(fixture, socket, RelayClient, RelayList);
        string hostKey = fixture.Manager.HostIdentity.PublicKey;
        var peer = peers.Peer;
        Assert.True(peers.Configuration!.RelayOnly);
        Assert.Contains(RelayMarker + "m=application ", offer.GetProperty("offerSdp").GetString(), StringComparison.Ordinal);

        JsonObject Candidate(string value, string mid = "data", string answerOperation = RelayAnswer) =>
            SignedCandidate(offer, key, hostKey, value, mid, answerOperation);

        await SendAsync(socket, Candidate(LaterCandidate));
        var answer = await SendAndReceiveAsync(socket, SignedAnswer(offer, key, hostKey, RelayAnswerSdp, true, true));
        Assert.True(answer.GetProperty("succeeded").GetBoolean());
        Assert.Equal(RelayAnswerSdp, peer.AppliedAnswer);
        Assert.False(peer.Opened.IsCompleted);

        var tampered = Candidate(LaterCandidate);
        tampered["candidate"] = LaterCandidate.Replace("51001", "51002", StringComparison.Ordinal);
        await SendAsync(socket, tampered);
        await SendAsync(socket, Candidate(LaterCandidate, "other"));
        await SendAsync(socket, Candidate(LaterCandidate, answerOperation: "apps-old-answer"));
        await SendAsync(socket, Candidate(LaterCandidate.Replace("ufrag phone", "ufrag old", StringComparison.Ordinal)));
        await SendAsync(socket, Candidate(LaterCandidate.Replace("typ relay", "typ host", StringComparison.Ordinal)));
        await SendAsync(socket, Candidate(FirstCandidate));
        await SendAsync(socket, Candidate(LaterCandidate));
        await SendAsync(socket, Candidate(LaterCandidate));
        Assert.Equal("health.pong", (await SendAndReceiveAsync(socket, new { type = "health.ping" })).GetProperty("type").GetString());

        string windowId = list.GetProperty("windows")[0].GetProperty("windowId").GetString()!;
        await peer.ReceiveAsync(CreatePreviewRequest(list.GetProperty("revision").GetString()!, windowId));
        await peer.TwoRecordsSent.Task.WaitAsync(TimeSpan.FromSeconds(2));
        Assert.Equal(1, windows.CaptureCount);
        Assert.Equal((LaterCandidate, "data"), Assert.Single(peer.Candidates));
        Assert.Equal(windows.PreviewContent, peer.Sent[1][37..]);
    }

    [Fact]
    public async Task StoppingRelayPreviewAwaitsNativeCandidateAndDropsQueuedUpdates()
    {
        var peers = new FakeAppsPreviewPeerFactory { SupportsRemoteIceCandidates = true, WaitForRemoteCandidate = true };
        await using var fixture = await WebHostFixture.StartAsync(appsWindowAdapter: new FakeAppsWindowAdapter(),
            fileTransferPeerFactory: peers, isolatedAppsPreviewRelay: PreviewRelay());
        using var key = new PairingTestKey();
        using var socket = await PairAsync(fixture, RelayClient, key.PublicKey);
        var (_, offer) = await RequestPreviewOfferAsync(fixture, socket, RelayClient, RelayList);
        string hostKey = fixture.Manager.HostIdentity.PublicKey;
        var answer = await SendAndReceiveAsync(socket, SignedAnswer(offer, key, hostKey, RelayAnswerSdp, true, true));
        Assert.True(answer.GetProperty("succeeded").GetBoolean());
        var peer = peers.Peer;
        var entered = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        using var release = new ManualResetEventSlim();
        peer.OnAddCandidate = () =>
        {
            entered.TrySetResult();
            Assert.True(release.Wait(TimeSpan.FromSeconds(5)));
        };
        try
        {
            await SendAsync(socket, SignedCandidate(offer, key, hostKey, LaterCandidate));
            await entered.Task.WaitAsync(TimeSpan.FromSeconds(2));
            await SendAsync(socket, SignedCandidate(offer, key, hostKey, LaterCandidate.Replace("51001", "51002", StringComparison.Ordinal)));
            await SendAsync(socket, new
            {
                type = "apps.preview.stop",
                operationId = "apps-relay-stop",
                previewId = offer.GetProperty("previewId").GetString()
            });
            var pong = await SendAndReceiveAsync(socket, new { type = "health.ping" }).WaitAsync(TimeSpan.FromSeconds(2));
            Assert.Equal("health.pong", pong.GetProperty("type").GetString());
            Assert.False(peer.Disposed.Task.IsCompleted);
        }
        finally
        {
            release.Set();
        }
        await peer.Disposed.Task.WaitAsync(TimeSpan.FromSeconds(2));
        Assert.Equal((LaterCandidate, "data"), Assert.Single(peer.Candidates));
    }

    [Theory]
    [InlineData(false, true, true, false, "invalid-answer")]
    [InlineData(true, false, true, false, "invalid-answer")]
    [InlineData(true, true, true, true, "invalid-proof")]
    [InlineData(true, true, false, false, "accepted")]
    [InlineData(false, true, false, false, "accepted")]
    public async Task AppsEarlyAnswerRequiresMutualRelaySupportAndSignsTheOptIn(
        bool relay, bool nativeSupport, bool optIn, bool useLegacyProof, string expected)
    {
        var peers = new FakeAppsPreviewPeerFactory { SupportsRemoteIceCandidates = nativeSupport };
        await using var fixture = await WebHostFixture.StartAsync(appsWindowAdapter: new FakeAppsWindowAdapter(),
            fileTransferPeerFactory: peers, isolatedAppsPreviewRelay: relay ? PreviewRelay() : null);
        using var key = new PairingTestKey();
        using var socket = await PairAsync(fixture, RelayClient, key.PublicKey);
        var (_, offer) = await RequestPreviewOfferAsync(fixture, socket, RelayClient, RelayList);
        Assert.Equal(relay && nativeSupport, offer.GetProperty("offerSdp").GetString()!.Contains(RelayMarker, StringComparison.Ordinal));
        var answer = await SendAndReceiveAsync(socket, SignedAnswer(offer, key, fixture.Manager.HostIdentity.PublicKey,
            RelayAnswerSdp, optIn, optIn && !useLegacyProof));
        Assert.Equal(expected, answer.GetProperty("code").GetString());
        Assert.Equal(expected == "accepted" ? RelayAnswerSdp : null, peers.Peer.AppliedAnswer);
    }

    [Theory]
    [InlineData("a=group:BUNDLE data", "a=group:BUNDLE other")]
    [InlineData("a=mid:data", "a=mid:data\r\na=mid:other")]
    [InlineData("m=application 9", "m=application 0")]
    [InlineData("typ relay", "typ host")]
    [InlineData("a=candidate:", "a=not-a-candidate:")]
    public async Task MalformedSignedEarlyAnswerIsNeverAppliedToThePeer(string original, string replacement)
    {
        var peers = new FakeAppsPreviewPeerFactory { SupportsRemoteIceCandidates = true };
        await using var fixture = await WebHostFixture.StartAsync(appsWindowAdapter: new FakeAppsWindowAdapter(),
            fileTransferPeerFactory: peers, isolatedAppsPreviewRelay: PreviewRelay());
        using var key = new PairingTestKey();
        using var socket = await PairAsync(fixture, RelayClient, key.PublicKey);
        var (_, offer) = await RequestPreviewOfferAsync(fixture, socket, RelayClient, RelayList);
        string sdp = RelayAnswerSdp.Replace(original, replacement, StringComparison.Ordinal);
        var answer = await SendAndReceiveAsync(socket, SignedAnswer(offer, key, fixture.Manager.HostIdentity.PublicKey, sdp, true, true));
        Assert.Equal("invalid-answer", answer.GetProperty("code").GetString());
        Assert.Null(peers.Peer.AppliedAnswer);
    }

    private static JsonObject SignedAnswer(JsonElement offer, PairingTestKey key, string hostKey,
        string answerSdp, bool optIn, bool signOptIn)
    {
        string previewId = offer.GetProperty("previewId").GetString()!;
        string offerHash = FileTransferNegotiation.HashSdp(offer.GetProperty("offerSdp").GetString()!);
        string answerHash = FileTransferNegotiation.HashSdp(answerSdp);
        string transcript = $"VolturaAir apps-preview:answer:v1\n{RelayClient}\n{hostKey}\n{RelayList}\n{RelayAnswer}\n{previewId}\n{offerHash}\n{answerHash}";
        var message = new JsonObject
        {
            ["type"] = "apps.preview.answer",
            ["operationId"] = RelayAnswer,
            ["offerOperationId"] = RelayList,
            ["previewId"] = previewId,
            ["answerSdp"] = answerSdp,
            ["clientSignature"] = key.SignPayload(signOptIn ? transcript + "\ntrickle" : transcript)
        };
        if (optIn) message["relayTrickle"] = true;
        return message;
    }

    private static JsonObject SignedCandidate(JsonElement offer, PairingTestKey key, string hostKey,
        string candidate, string mid = "data", string answerOperation = RelayAnswer)
    {
        string previewId = offer.GetProperty("previewId").GetString()!;
        string offerHash = FileTransferNegotiation.HashSdp(offer.GetProperty("offerSdp").GetString()!);
        string answerHash = FileTransferNegotiation.HashSdp(RelayAnswerSdp);
        return new()
        {
            ["type"] = "apps.preview.ice",
            ["operationId"] = answerOperation,
            ["offerOperationId"] = RelayList,
            ["previewId"] = previewId,
            ["candidate"] = candidate,
            ["sdpMid"] = mid,
            ["clientSignature"] = key.SignPayload($"VolturaAir apps-preview:ice:v1\n{RelayClient}\n{hostKey}\n{RelayList}\n{answerOperation}\n{previewId}\n{offerHash}\n{answerHash}\n{mid}\n{candidate}")
        };
    }

    private static RelayTurnConfiguration PreviewRelay() => new(
        [new(["turn:relay.example.invalid"], "test-user", "test-credential")], ["turn:relay.example.invalid"],
        DateTimeOffset.UtcNow.AddMinutes(15), 0, DateTimeOffset.UtcNow, RelayScreenQuality.Standard);
}
