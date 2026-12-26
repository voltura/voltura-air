using System.Collections.Concurrent;
using System.Net.WebSockets;
using System.Security.Cryptography;
using System.Text;

namespace VolturaAir.Host.Tests;

[Collection(AppPermissionSettingsCollection.Name)]
public sealed class ScreenViewRelayRenewalTests : IsolatedHostSettingsTest
{
    private const string FirstRelayCandidate = "candidate:1 1 udp 1677734911 192.0.2.1 50000 typ relay ufrag test";
    private const string RelayAnswerSdp = "v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\ns=relay-trickle\r\nt=0 0\r\na=group:BUNDLE 0 1 2\r\n" +
        "m=video 9 UDP/TLS/RTP/SAVPF 102\r\na=mid:0\r\na=ice-ufrag:test\r\n" +
        "a=recvonly\r\na=rtpmap:102 H264/90000\r\na=" + FirstRelayCandidate + "\r\n" +
        "m=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=mid:1\r\na=ice-ufrag:test\r\na=recvonly\r\na=rtpmap:111 opus/48000/2\r\n" +
        "m=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\na=mid:2\r\na=ice-ufrag:test\r\na=sctp-port:5000\r\n";

    [Fact]
    public async Task TrickleAdmitsOnlySignedNewRelayCandidatesForTheAnsweringSocket()
    {
        await using var fixture = new Fixture(false);
        using var owner = CreateSocket();
        using var foreignSocket = CreateSocket();
        const string operation = "view";
        const string later = "candidate:2 1 udp 1677734911 192.0.2.1 50001 typ relay ufrag test";
        Assert.True((await fixture.OfferAsync(operation, owner: owner)).Succeeded);
        Peer peer = Assert.Single(fixture.Peers.Peers);
        string proof = fixture.CandidateProof(operation, later);

        Assert.False(fixture.Coordinator.ApplyRemoteCandidate("viewer", operation, later, "0", proof, owner));
        Assert.True(fixture.Answer(operation, owner: owner, relayTrickle: true).Succeeded);
        Assert.Equal(RelayAnswerSdp, peer.AnswerSdp);
        Assert.False(peer.Connection.Task.IsCompleted);

        Assert.False(fixture.Coordinator.ApplyRemoteCandidate("viewer", operation, later, "0", proof, foreignSocket));
        Assert.False(fixture.Coordinator.ApplyRemoteCandidate("viewer", "stale", later, "0", proof, owner));
        Assert.False(fixture.Coordinator.ApplyRemoteCandidate("viewer", operation, later, "1", proof, owner));
        Assert.False(fixture.Coordinator.ApplyRemoteCandidate("viewer", operation, later.Replace("50001", "50002", StringComparison.Ordinal), "0", proof, owner));
        Assert.False(fixture.SendCandidate(operation, later.Replace("ufrag test", "ufrag stale", StringComparison.Ordinal), owner));
        Assert.False(fixture.SendCandidate(operation, later.Replace("typ relay", "typ host", StringComparison.Ordinal), owner));
        Assert.False(fixture.SendCandidate(operation, later.Replace("192.0.2.1", "[2001:db8::1]:443", StringComparison.Ordinal), owner));
        Assert.False(fixture.SendCandidate(operation, later.Replace("192.0.2.1", "192.000.002.001", StringComparison.Ordinal), owner));
        Assert.False(fixture.SendCandidate(operation, FirstRelayCandidate, owner));
        Assert.True(fixture.SendCandidate(operation, later, owner));
        Assert.False(fixture.SendCandidate(operation, later, owner));

        await WaitUntilAsync(() => !peer.RemoteCandidates.IsEmpty);
        Assert.Equal((later, "0"), Assert.Single(peer.RemoteCandidates));
        Assert.Empty(peer.Frames);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task TrickleContinuesInOrderAfterNativeCandidateRejection(bool throws)
    {
        await using var fixture = new Fixture(false);
        using var owner = CreateSocket();
        const string operation = "view";
        const string rejected = "candidate:2 1 udp 1677734911 192.0.2.1 50001 typ relay";
        const string accepted = "candidate:3 1 udp 1677734911 192.0.2.1 50002 typ relay";
        var attempts = new ConcurrentQueue<string>();

        Assert.True((await fixture.OfferAsync(operation, owner: owner)).Succeeded);
        Peer peer = Assert.Single(fixture.Peers.Peers);
        peer.AdmitRemoteCandidate = candidate =>
        {
            attempts.Enqueue(candidate);
            if (candidate != rejected) return true;
            if (throws) throw new ScreenViewWebRtcException("Injected candidate append failure.");
            return false;
        };
        Assert.True(fixture.Answer(operation, owner: owner, relayTrickle: true).Succeeded);
        Assert.True(fixture.SendCandidate(operation, rejected, owner));
        Assert.True(fixture.SendCandidate(operation, accepted, owner));

        await WaitUntilAsync(() => !peer.RemoteCandidates.IsEmpty);
        Assert.Equal([rejected, accepted], attempts.ToArray());
        Assert.Equal((accepted, "0"), Assert.Single(peer.RemoteCandidates));
        Assert.False(peer.Disposed);
    }

    [Fact]
    public async Task TrickleRequiresRelayAndAFlagBoundToTheAnswerSignature()
    {
        await using var fixture = new Fixture(false);
        const string direct = "direct";
        Assert.True((await fixture.OfferAsync(direct, useRelay: false)).Succeeded);
        Assert.Equal("invalid-answer", fixture.Answer(direct, relayTrickle: true).Code);
        Assert.True(Assert.Single(fixture.Peers.Peers).Disposed);

        using var owner = CreateSocket();
        const string relay = "relay";
        Assert.True((await fixture.OfferAsync(relay, owner: owner)).Succeeded);
        string legacyProof = fixture.Key.SignPayload(
            $"VolturaAir screen-view:answer:v2:viewer:{relay}:display-1:{Hash(Peer.Sdp)}:{Hash(RelayAnswerSdp)}");
        Assert.Equal("invalid-proof", fixture.Answer(relay, legacyProof, owner, relayTrickle: true).Code);

        const string legacy = "legacy";
        Assert.True((await fixture.OfferAsync(legacy, owner: owner)).Succeeded);
        Assert.True(fixture.Answer(legacy, owner: owner).Succeeded);
        Assert.False(fixture.SendCandidate(legacy, FirstRelayCandidate, owner));
    }

    [Fact]
    public async Task TrickleCountsInitialCandidatesAndClosesAtItsDeadline()
    {
        await using var fixture = new Fixture(false);
        using var owner = CreateSocket();
        const string operation = "view";
        Assert.True((await fixture.OfferAsync(operation, owner: owner)).Succeeded);
        DateTimeOffset acceptedAt = DateTimeOffset.UtcNow;
        Assert.True(fixture.Answer(operation, owner: owner, relayTrickle: true, now: acceptedAt).Succeeded);
        Assert.False(fixture.SendCandidate(operation, FirstRelayCandidate, owner, acceptedAt.AddSeconds(9)));
        Assert.False(fixture.SendCandidate(operation, "candidate:2 1 udp 1677734911 192.0.2.1 50001 typ relay", owner,
            acceptedAt.AddSeconds(10)));

        for (int index = 1; index < 24; index++)
            Assert.True(fixture.SendCandidate(operation, $"candidate:2 1 udp 1677734911 192.0.2.1 {50000 + index} typ relay",
                owner, acceptedAt.AddSeconds(9)));
        Assert.False(fixture.SendCandidate(operation, "candidate:2 1 udp 1677734911 192.0.2.1 50024 typ relay", owner,
            acceptedAt.AddSeconds(9)));

        Peer peer = Assert.Single(fixture.Peers.Peers);
        await WaitUntilAsync(() => peer.RemoteCandidates.Count == 23);
    }

    [Fact]
    public async Task RequestedFallbackMustReceiveAPictureBeforeClosingTheOriginal()
    {
        await using var fixture = new Fixture(false);
        using var owner = CreateSocket();
        await fixture.StartAsync("view", owner: owner);
        Peer original = Assert.Single(fixture.Peers.Peers);
        await WaitUntilAsync(() => !original.Frames.IsEmpty);
        Assert.True((await fixture.OfferAsync("renew", "view", owner: owner, turnOnly: true)).Succeeded);
        Assert.True(fixture.Answer("renew", owner: owner).Succeeded);
        Peer replacement = fixture.Peers.Peers[1];
        replacement.Connection.TrySetResult();
        await WaitUntilAsync(() => !replacement.Frames.IsEmpty);
        int previous = original.Frames.Count;
        await WaitUntilAsync(() => original.Disposed || original.Frames.Count > previous + 1);
        Assert.False(original.Disposed);
        Assert.False(replacement.Confirmed);
        replacement.PictureReceived = true;
        await WaitUntilAsync(() => original.Disposed && replacement.Confirmed);
        Assert.True(replacement.Confirmed);
        Assert.False(replacement.Disposed);
    }

    [Fact]
    public async Task TrickleFollowsItsRenewalPeerAcrossHandover()
    {
        await using var fixture = new Fixture(false);
        using var originalOwner = CreateSocket();
        using var replacementOwner = CreateSocket();
        const string original = "view";
        const string renewal = "renew";
        const string before = "candidate:2 1 udp 1677734911 192.0.2.1 50001 typ relay";
        const string after = "candidate:3 1 udp 1677734911 2001:db8::1 50002 typ relay";
        await fixture.StartAsync(original, owner: originalOwner);
        Peer originalPeer = Assert.Single(fixture.Peers.Peers);
        await WaitUntilAsync(() => !originalPeer.Frames.IsEmpty);

        Assert.True((await fixture.OfferAsync(renewal, original, owner: replacementOwner)).Succeeded);
        Assert.True(fixture.Answer(renewal, owner: replacementOwner, relayTrickle: true).Succeeded);
        Assert.False(fixture.SendCandidate(renewal, before, originalOwner));
        Assert.False(fixture.SendCandidate(original, before, replacementOwner));
        Assert.True(fixture.SendCandidate(renewal, before, replacementOwner));
        Peer replacementPeer = fixture.Peers.Peers[1];
        await WaitUntilAsync(() => replacementPeer.RemoteCandidates.Count == 1);

        replacementPeer.Connection.TrySetResult();
        await WaitUntilAsync(() => originalPeer.Disposed && !replacementPeer.Frames.IsEmpty);
        Assert.True(fixture.SendCandidate(renewal, after, replacementOwner));
        await WaitUntilAsync(() => replacementPeer.RemoteCandidates.Count == 2);
        Assert.Empty(originalPeer.RemoteCandidates);
        Assert.Equal([(before, "0"), (after, "0")], replacementPeer.RemoteCandidates.ToArray());
    }

    [Fact]
    public async Task ReplacementSocketOwnsRenewalBeforeOldSocketDisconnects()
    {
        await using var fixture = new Fixture(false);
        using var oldSocket = CreateSocket();
        using var replacementSocket = CreateSocket();
        await fixture.StartAsync("view", owner: oldSocket);
        await WaitUntilAsync(() => !fixture.Peers.Peers[0].Frames.IsEmpty);

        Assert.True((await fixture.OfferAsync("renew", "view", owner: replacementSocket)).Succeeded);
        Assert.False(fixture.Coordinator.StopConnection("viewer", oldSocket));
        Assert.True(fixture.Answer("renew", owner: replacementSocket).Succeeded);
        fixture.Peers.Peers[^1].Connection.TrySetResult();
        await WaitUntilAsync(() => !fixture.Peers.Peers[^1].Frames.IsEmpty);

        Assert.False(fixture.Peers.Peers[^1].Disposed);
        Assert.True(fixture.Coordinator.StopConnection("viewer", replacementSocket));
        await WaitUntilAsync(() => fixture.Peers.Peers.All(peer => peer.Disposed));
    }

    [Fact]
    public async Task DisconnectClaimsTheViewBeforeWaitingToCancelNativeWork()
    {
        await using var fixture = new Fixture(false);
        using var originalSocket = CreateSocket();
        using var replacementSocket = CreateSocket();
        using var releaseAudioStop = new ManualResetEventSlim();
        var audioStopEntered = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        fixture.Audio.OnCanceled = () =>
        {
            audioStopEntered.TrySetResult();
            releaseAudioStop.Wait(TimeSpan.FromSeconds(7));
        };
        await fixture.StartAsync("view", owner: originalSocket);
        await fixture.Audio.Started.Task.WaitAsync(TimeSpan.FromSeconds(2));
        Action audioStopped = fixture.Peers.Peers[0].CaptureAudioStopCallback();
        Task audioStop = Task.Run(audioStopped);
        try
        {
            await audioStopEntered.Task.WaitAsync(TimeSpan.FromSeconds(2));
            Task<bool> disconnected = Task.Run(() => fixture.Coordinator.StopConnection("viewer", originalSocket));
            await WaitUntilAsync(() => fixture.Coordinator.SetSource("viewer", "display-1").Code == "not-viewing");
            Task<ScreenViewStartResult> renewal = fixture.OfferAsync("renew", "view", owner: replacementSocket);
            Assert.False(renewal.IsCompleted);
            Assert.Single(fixture.Peers.Peers);

            releaseAudioStop.Set();
            Assert.True(await disconnected.WaitAsync(TimeSpan.FromSeconds(2)));
            Assert.Equal("renewal-unavailable", (await renewal.WaitAsync(TimeSpan.FromSeconds(2))).Code);
        }
        finally
        {
            releaseAudioStop.Set();
            await audioStop.WaitAsync(TimeSpan.FromSeconds(2));
        }
    }

    [Fact]
    public async Task RenewalWaitsForOldSocketCleanupBeforeFreshStartFallback()
    {
        await using var fixture = new Fixture(false);
        using var oldSocket = CreateSocket();
        using var replacementSocket = CreateSocket();
        await fixture.StartAsync("view", owner: oldSocket);
        await WaitUntilAsync(() => !fixture.Peers.Peers[0].Frames.IsEmpty);

        Assert.True(fixture.Coordinator.StopConnection("viewer", oldSocket));
        ScreenViewStartResult renewal = await fixture.OfferAsync("renew", "view", owner: replacementSocket);
        Assert.Equal("renewal-unavailable", renewal.Code);

        Assert.True((await fixture.OfferAsync("fresh", owner: replacementSocket)).Succeeded);
    }

    private static RelayVirtualWebSocket CreateSocket() =>
        new(Guid.NewGuid(), new string('r', 22), (_, _) => Task.CompletedTask);

    private static string Hash(string value) =>
        ScreenViewHostIdentity.Base64Url(SHA256.HashData(Encoding.UTF8.GetBytes(value)));

    [Fact]
    public async Task PermissionRevokedDuringPeerCreationPreventsOfferAdmission()
    {
        await using var fixture = new Fixture(false);
        fixture.Peers.OnCreate = () => fixture.Manager.SetDevicePermission("viewer", DevicePermissionKind.ScreenViewing, false);

        ScreenViewStartResult start = await fixture.OfferAsync("revoked-view");

        Assert.False(start.Succeeded);
        Assert.Equal("permission-denied", start.Code);
        Assert.Null(start.OfferSdp);
        Assert.True(Assert.Single(fixture.Peers.Peers).Disposed);
    }

    [Fact]
    public async Task RevocationCancelsOfferPreparationBeforeDisposingItsPeer()
    {
        await using var fixture = new Fixture(false);
        var offerEntered = new TaskCompletionSource<CancellationToken>(TaskCreationOptions.RunContinuationsAsynchronously);
        var finishOffer = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        fixture.Peers.OnCreate = () => fixture.Peers.Peers[^1].OnCreateOffer = async token =>
        {
            offerEntered.TrySetResult(token);
            await finishOffer.Task.ConfigureAwait(false);
            token.ThrowIfCancellationRequested();
            return Peer.Sdp;
        };

        Task<ScreenViewStartResult> start = fixture.OfferAsync("revoked-during-offer");
        try
        {
            CancellationToken offerToken = await offerEntered.Task.WaitAsync(TimeSpan.FromSeconds(2));
            Peer peer = Assert.Single(fixture.Peers.Peers);
            fixture.Manager.SetDevicePermission("viewer", DevicePermissionKind.ScreenViewing, false);

            Assert.True(offerToken.IsCancellationRequested);
            Assert.False(peer.Disposed);
            finishOffer.TrySetResult();
            Assert.False((await start).Succeeded);
            Assert.True(peer.Disposed);
        }
        finally
        {
            finishOffer.TrySetResult();
        }
    }

    [Fact]
    public async Task ShutdownLeavesPeerOwnedUntilItsInFlightAnswerReturns()
    {
        await using var fixture = new Fixture(false);
        Assert.True((await fixture.OfferAsync("slow-answer")).Succeeded);
        Peer peer = Assert.Single(fixture.Peers.Peers);
        using var finishAnswer = new ManualResetEventSlim();
        var enteredAnswer = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        peer.OnApplyAnswer = () =>
        {
            enteredAnswer.TrySetResult();
            finishAnswer.Wait(TimeSpan.FromSeconds(7));
        };
        Task<ScreenViewOperationResult> answer = Task.Run(() => fixture.Answer("slow-answer"));

        try
        {
            await enteredAnswer.Task.WaitAsync(TimeSpan.FromSeconds(2));
            await fixture.Coordinator.DisposeAsync().AsTask().WaitAsync(TimeSpan.FromSeconds(5));
            Assert.False(peer.Disposed);
            Assert.False(answer.IsCompleted);

            finishAnswer.Set();
            Assert.Equal("offer-expired", (await answer.WaitAsync(TimeSpan.FromSeconds(2))).Code);
            Assert.True(peer.Disposed);
        }
        finally
        {
            finishAnswer.Set();
            await answer.WaitAsync(TimeSpan.FromSeconds(2));
        }
    }

    [Fact]
    public async Task TransportThatStopsDuringAnswerCannotStartScreenCapture()
    {
        await using var fixture = new Fixture(false);
        Assert.True((await fixture.OfferAsync("failed-view")).Succeeded);
        Peer failed = Assert.Single(fixture.Peers.Peers);
        failed.OnApplyAnswer = () =>
        {
            failed.Connection.TrySetResult();
            failed.StopTransport();
        };

        ScreenViewOperationResult answer = fixture.Answer("failed-view");

        Assert.False(answer.Succeeded);
        Assert.Equal("offer-expired", answer.Code);
        Assert.True(failed.Disposed);
        Assert.Empty(failed.Frames);
        Assert.Equal(0, fixture.Audio.Created);
        Assert.True((await fixture.OfferAsync("next-view")).Succeeded);
    }

    [Fact]
    public async Task CandidateTransportThatStopsDuringTheKeyFrameKeepsTheOriginalView()
    {
        await using var fixture = new Fixture(false);
        await fixture.StartAsync("view");
        Peer original = Assert.Single(fixture.Peers.Peers);
        await WaitUntilAsync(() => !original.Frames.IsEmpty);

        await fixture.StartAsync("renew", "view");
        Peer replacement = fixture.Peers.Peers[1];
        replacement.AdmitVideo = () =>
        {
            replacement.StopTransport();
            return true;
        };
        replacement.Connection.TrySetResult();
        await replacement.Disposal.Task.WaitAsync(TimeSpan.FromSeconds(3));

        int framesBefore = original.Frames.Count;
        await WaitUntilAsync(() => original.Frames.Count > framesBefore);
        Assert.False(original.Disposed);
        Assert.Equal(0, fixture.Capture.EndCount);
        Assert.Equal(1, fixture.Audio.Created);
    }

    [Fact]
    public async Task PreviousViewPublishesItsStopBeforeTheNextViewEvenIfPeerDisposalIsDelayed()
    {
        await using var fixture = new Fixture(false);
        var activities = new ConcurrentQueue<(string OperationId, bool Active)>();
        fixture.Coordinator.ActivityChanged += (_, activity) => activities.Enqueue((activity.OperationId, activity.Active));
        await fixture.StartAsync("first-view");
        Peer first = Assert.Single(fixture.Peers.Peers);
        await WaitUntilAsync(() => !first.Frames.IsEmpty);
        using var releaseDisposal = new ManualResetEventSlim();
        var disposalEntered = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        first.OnDispose = () =>
        {
            disposalEntered.TrySetResult();
            releaseDisposal.Wait(TimeSpan.FromSeconds(5));
        };

        try
        {
            Assert.True(fixture.Coordinator.Stop("viewer"));
            await disposalEntered.Task.WaitAsync(TimeSpan.FromSeconds(2));
            await fixture.StartAsync("second-view");
            await WaitUntilAsync(() => !fixture.Peers.Peers[1].Frames.IsEmpty);

            Assert.Equal([("first-view", true), ("first-view", false), ("second-view", true)], activities.ToArray());
        }
        finally
        {
            releaseDisposal.Set();
            await first.Disposal.Task.WaitAsync(TimeSpan.FromSeconds(2));
        }
    }

    [Fact]
    public async Task DifferentDeviceRemainsBusyAndIsNotAllowedToTakeOver()
    {
        await using var fixture = new Fixture(false);
        await fixture.StartAsync("view");
        using var otherKey = new PairingTestKey();
        Assert.True(fixture.Manager.AcceptPairing(
            "other-viewer",
            "Other phone",
            fixture.Manager.CreatePairingToken(),
            reconnectPublicKey: otherKey.PublicKey).Accepted);
        const string transcript = "VolturaAir screen-view:start:v2:other-viewer:other:display-1";

        ScreenViewStartResult result = await fixture.Coordinator.StartAsync(
            "other-viewer",
            "other",
            "display-1",
            otherKey.SignPayload(transcript),
            CancellationToken.None,
            fixture.Relay);

        Assert.Equal("busy", result.Code);
        Assert.Equal("Another device is already viewing the screen.", result.Message);
        Assert.False(fixture.Peers.Peers[0].Disposed);
        Assert.True(fixture.Peers.Peers[1].Disposed);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task RenewalKeepsOneCaptureAndAudioRunAndSwitchesOnlyAtAKeyFrame(bool staticDesktop)
    {
        await using var fixture = new Fixture(staticDesktop);
        await fixture.StartAsync("view");
        await WaitUntilAsync(() => !fixture.Peers.Peers[0].Frames.IsEmpty && !fixture.Peers.Peers[0].AudioAvailability.IsEmpty);
        Peer original = fixture.Peers.Peers[0];
        Action staleStop = original.CaptureStopCallback();
        Action staleAudioStop = original.CaptureAudioStopCallback();
        for (int index = 0; index < 2; index++)
        {
            await fixture.StartAsync($"renew-{index}", "view");
            Peer replacement = fixture.Peers.Peers[^1];
            Assert.Empty(replacement.Frames);
            Assert.False(fixture.Peers.Peers[index].Disposed);
            replacement.Connection.TrySetResult();
            await WaitUntilAsync(() => !replacement.Frames.IsEmpty && !replacement.AudioAvailability.IsEmpty && fixture.Peers.Peers[index].Disposed);
            Assert.Equal(0x65, replacement.Frames.First()[0]);
            Assert.Equal(Assert.Single(original.AudioAvailability), Assert.Single(replacement.AudioAvailability));
            Assert.Equal(0, fixture.Capture.EndCount);
            Assert.Equal(1, fixture.Audio.Created);
        }
        staleStop();
        staleAudioStop();
        Assert.Equal(0, fixture.Capture.EndCount);
        Assert.False(fixture.Audio.Stopped);
        Assert.Single(fixture.Capture.Profiles.Distinct());
        // Every generated frame went to exactly one transport; no second encoder or duplicate stream.
        Assert.All(fixture.Peers.Configurations, configuration => Assert.True(configuration!.RelayOnly));
        Assert.True(fixture.Coordinator.Stop("viewer"));
        await WaitUntilAsync(() => fixture.Peers.Peers.All(peer => peer.Disposed));
        var delivered = fixture.Peers.Peers.SelectMany(peer => peer.Frames).Select(frame => BitConverter.ToInt32(frame, 1));
        Assert.Equal(Enumerable.Range(1, fixture.Capture.SentFrames), delivered);
    }

    [Fact]
    public async Task AudioLostBeforePromotionDoesNotReplayReadyOrRestartCapture()
    {
        await using var fixture = new Fixture(true);
        await fixture.StartAsync("view");
        Peer original = fixture.Peers.Peers[0];
        await WaitUntilAsync(() => !original.AudioAvailability.IsEmpty);
        Assert.Equal(1, Assert.Single(original.AudioAvailability)[1]);

        await fixture.StartAsync("renew-without-sound", "view");
        Peer replacement = fixture.Peers.Peers[1];
        replacement.StopAudioTrack();
        Assert.False(fixture.Audio.Stopped);
        Assert.Empty(replacement.AudioAvailability);

        replacement.Connection.TrySetResult();
        await WaitUntilAsync(() => original.Disposed && !replacement.Frames.IsEmpty &&
            !replacement.AudioAvailability.IsEmpty && fixture.Audio.Stopped);
        Assert.All(replacement.AudioAvailability, record => Assert.Equal(0, record[1]));
        Assert.Equal(0, fixture.Capture.EndCount);
        Assert.False(replacement.TransportStopped);
        Assert.Equal(1, fixture.Audio.Created);

        await fixture.StartAsync("renew-with-open-track", "view");
        Peer next = fixture.Peers.Peers[2];
        next.Connection.TrySetResult();
        await WaitUntilAsync(() => replacement.Disposed && !next.AudioAvailability.IsEmpty);
        Assert.Equal(0, Assert.Single(next.AudioAvailability)[1]);
        Assert.Equal(1, fixture.Audio.Created);
    }

    [Theory]
    [InlineData("proof")]
    [InlineData("connection")]
    [InlineData("stop")]
    [InlineData("permission")]
    public async Task FailedOrCanceledRenewalReleasesCandidateWithoutASecondCapture(string boundary)
    {
        await using var fixture = new Fixture(false);
        await fixture.StartAsync("view");
        await WaitUntilAsync(() => !fixture.Peers.Peers[0].Frames.IsEmpty);
        ScreenViewStartResult offer = await fixture.OfferAsync("renew", "view");
        Assert.True(offer.Succeeded);
        Assert.Equal("busy", (await fixture.OfferAsync("duplicate", "view")).Code);
        Peer candidate = fixture.Peers.Peers[1];
        ScreenViewOperationResult answer = fixture.Answer("renew", boundary == "proof" ? "invalid" : null);
        if (boundary == "proof") Assert.False(answer.Succeeded);
        else Assert.True(answer.Succeeded);
        if (boundary == "connection") candidate.Connection.TrySetException(new ScreenViewWebRtcException("Injected failure."));
        if (boundary == "stop") fixture.Coordinator.Stop("viewer");
        if (boundary == "permission") fixture.Manager.SetDevicePermission("viewer", DevicePermissionKind.ScreenViewing, false);
        await WaitUntilAsync(() => candidate.Disposed);
        Assert.Empty(candidate.Frames);
        Assert.Equal(1, fixture.Audio.Created);
        if (boundary is "proof" or "connection")
        {
            Assert.Equal(0, fixture.Capture.EndCount);
            Assert.False(fixture.Peers.Peers[0].Disposed);
        }
        else await WaitUntilAsync(() => fixture.Peers.Peers[0].Disposed);
    }

    [Fact]
    public async Task RenewalRejectsStaleSessionChangedBudgetAndUnsignedRenewalContext()
    {
        await using var fixture = new Fixture(false);
        await fixture.StartAsync("view");
        Assert.Equal("renewal-unavailable", (await fixture.OfferAsync("stale", "wrong-view")).Code);
        Assert.Equal("renewal-unavailable", (await fixture.OfferAsync("budget", "view", RelayScreenQuality.DataSaver)).Code);
        string ordinaryProof = fixture.Key.SignPayload("VolturaAir screen-view:start:v2:viewer:tampered:display-1");
        ScreenViewStartResult tampered = await fixture.Coordinator.StartAsync("viewer", "tampered", "display-1",
            ordinaryProof, CancellationToken.None, fixture.Relay, renewalOf: "view");
        Assert.Equal("invalid-proof", tampered.Code);
        Assert.Single(fixture.Peers.Peers);
    }

    private static async Task WaitUntilAsync(Func<bool> condition)
    {
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(3));
        while (!condition()) await Task.Delay(5, timeout.Token);
    }

    [Fact]
    public async Task ConnectedCandidateWithoutAKeyFrameTimesOutAndLeavesOriginalRunning()
    {
        await using var fixture = new Fixture(false);
        await fixture.StartAsync("view");
        await WaitUntilAsync(() => !fixture.Peers.Peers[0].Frames.IsEmpty);
        fixture.Capture.SuppressKeyFrames = true;
        await fixture.StartAsync("renew", "view");
        Peer candidate = fixture.Peers.Peers[1];
        candidate.Connection.TrySetResult();
        await candidate.Disposal.Task.WaitAsync(TimeSpan.FromSeconds(18));
        Assert.Empty(candidate.Frames);
        Assert.False(fixture.Peers.Peers[0].Disposed);
        Assert.Equal(0, fixture.Capture.EndCount);
    }

    [Fact]
    public async Task CandidateBackpressureKeepsFramesOnTheOriginalPeerUntilAKeyFrameIsAccepted()
    {
        await using var fixture = new Fixture(true);
        await fixture.StartAsync("view");
        Peer original = fixture.Peers.Peers[0];
        await WaitUntilAsync(() => !original.Frames.IsEmpty);
        int originalsBeforeRenewal = original.Frames.Count;
        await fixture.StartAsync("renew", "view");
        Peer candidate = fixture.Peers.Peers[1];
        bool allowCandidate = false;
        var rejected = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        candidate.AdmitVideo = () =>
        {
            if (Volatile.Read(ref allowCandidate)) return true;
            rejected.TrySetResult();
            return false;
        };
        candidate.Connection.TrySetResult();
        await rejected.Task.WaitAsync(TimeSpan.FromSeconds(3));
        await WaitUntilAsync(() => original.Frames.Count > originalsBeforeRenewal);
        Assert.False(original.Disposed);
        Assert.Empty(candidate.Frames);

        Volatile.Write(ref allowCandidate, true);
        await WaitUntilAsync(() => original.Disposed && !candidate.Frames.IsEmpty);
        byte[] firstReplacementFrame = candidate.Frames.First();
        Assert.Equal(0x65, firstReplacementFrame[0]);
        Assert.DoesNotContain(original.Frames, frame => frame.AsSpan().SequenceEqual(firstReplacementFrame));
        Assert.Equal(0, fixture.Capture.EndCount);
        Assert.Equal(1, fixture.Audio.Created);
    }

    [Fact]
    public async Task FailedNativeCandidateSendReleasesOnlyTheReplacement()
    {
        await using var fixture = new Fixture(false);
        await fixture.StartAsync("view");
        Peer original = fixture.Peers.Peers[0];
        await WaitUntilAsync(() => !original.Frames.IsEmpty);
        await fixture.StartAsync("renew", "view");
        Peer candidate = fixture.Peers.Peers[1];
        candidate.AdmitVideo = () => throw new ScreenViewWebRtcException("Injected candidate send failure.");
        candidate.Connection.TrySetResult();
        await candidate.Disposal.Task.WaitAsync(TimeSpan.FromSeconds(3));
        int originalsAfterFailure = original.Frames.Count;
        await WaitUntilAsync(() => original.Frames.Count > originalsAfterFailure);
        Assert.False(original.Disposed);
        Assert.Empty(candidate.Frames);
        Assert.Equal(0, fixture.Capture.EndCount);
        Assert.False(fixture.Audio.Stopped);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task DisposalFailureCannotKeepTheRenewalSlotOccupied(bool promoted)
    {
        await using var fixture = new Fixture(false);
        await fixture.StartAsync("view");
        Peer original = fixture.Peers.Peers[0];
        await WaitUntilAsync(() => !original.Frames.IsEmpty);
        await fixture.StartAsync("renew", "view");
        Peer candidate = fixture.Peers.Peers[1];
        Peer retiring = promoted ? original : candidate;
        retiring.FailDisposal = true;
        if (!promoted)
            candidate.AdmitVideo = () => throw new ScreenViewWebRtcException("Injected candidate send failure.");
        candidate.Connection.TrySetResult();
        await retiring.Disposal.Task.WaitAsync(TimeSpan.FromSeconds(3));

        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(3));
        while (true)
        {
            ScreenViewStartResult next = await fixture.OfferAsync("next-renewal", "view");
            if (next.Succeeded) break;
            Assert.Equal("busy", next.Code);
            await Task.Delay(5, timeout.Token);
        }
        Assert.False((promoted ? candidate : original).Disposed);
    }

    [Fact]
    public async Task DisplaySwitchDuringCandidateSendKeepsControlResponsiveAndRetiresTheOldHandover()
    {
        await using var fixture = new Fixture(false);
        await fixture.StartAsync("view");
        Peer original = fixture.Peers.Peers[0];
        await WaitUntilAsync(() => !original.Frames.IsEmpty);
        await fixture.StartAsync("renew", "view");
        Peer candidate = fixture.Peers.Peers[1];
        using var allowSend = new ManualResetEventSlim(false);
        var sending = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        candidate.AdmitVideo = () =>
        {
            if (sending.TrySetResult()) return allowSend.Wait(TimeSpan.FromSeconds(5));
            return true;
        };
        candidate.Connection.TrySetResult();
        try
        {
            await sending.Task.WaitAsync(TimeSpan.FromSeconds(3));
            fixture.Capture.SuppressKeyFrames = true;
            ScreenViewOperationResult switched = await Task.Run(() => fixture.Coordinator.SetSource("viewer", "display-2"))
                .WaitAsync(TimeSpan.FromSeconds(3));
            Assert.True(switched.Succeeded);
            Assert.False(original.Disposed);
            int originalFrames = original.Frames.Count;
            int capturedBeforeRelease = Volatile.Read(ref fixture.Capture.SentFrames);
            allowSend.Set();
            await WaitUntilAsync(() => Volatile.Read(ref fixture.Capture.SentFrames) >= capturedBeforeRelease + 3);
            Assert.False(original.Disposed);
            Assert.Equal(originalFrames, original.Frames.Count);
            Assert.Single(candidate.Frames);

            fixture.Capture.SuppressKeyFrames = false;
            await WaitUntilAsync(() => original.Disposed && candidate.Frames.Count >= 2);
            Assert.Equal("display-2", fixture.Capture.LastSource);
            Assert.Equal(0x65, candidate.Frames.ElementAt(1)[0]);
        }
        finally { allowSend.Set(); }
    }

    [Fact]
    public async Task DisplaySwitchDuringPreparationKeepsTheSelectedDisplay()
    {
        await using var fixture = new Fixture(false);
        await fixture.StartAsync("view");
        await WaitUntilAsync(() => !fixture.Peers.Peers[0].Frames.IsEmpty);
        await fixture.StartAsync("renew", "view");
        Assert.True(fixture.Coordinator.SetSource("viewer", "display-2").Succeeded);
        fixture.Peers.Peers[1].Connection.TrySetResult();
        await WaitUntilAsync(() => !fixture.Peers.Peers[1].Frames.IsEmpty);
        Assert.Equal("display-2", fixture.Capture.LastSource);
        Assert.Equal(1, fixture.Capture.EndCount);
        Assert.Equal(1, fixture.Audio.Created);
    }

    private sealed class Fixture : IAsyncDisposable
    {
        private readonly TempPairingStore _store = new();
        private readonly ScreenViewHostIdentity _identity = ScreenViewHostIdentity.CreateEphemeral();
        public PairingTestKey Key { get; } = new();
        public Capture Capture { get; }
        public PeerFactory Peers { get; } = new();
        public AudioFactory Audio { get; } = new();
        public RelayTurnConfiguration Relay { get; } = new([], [], DateTimeOffset.UtcNow.AddMinutes(15), 0,
            DateTimeOffset.UtcNow, RelayScreenQuality.High);
        public ScreenViewCoordinator Coordinator { get; }
        public PairingManager Manager { get; }
        public Fixture(bool staticDesktop)
        {
            AppPermissionSettings.Save(AppPermissionSettings.Load() with { AllowScreenViewing = true });
            var manager = new PairingManager(_store.Store, _identity);
            Manager = manager;
            Assert.True(manager.AcceptPairing("viewer", "Phone", manager.CreatePairingToken(), reconnectPublicKey: Key.PublicKey).Accepted);
            var status = new HostStatusPayloadFactory(manager, null!, null!, null!, null!, null!, null!, null!,
                null!, null!, null!, null!, null!, null!, null!);
            Capture = new Capture(staticDesktop);
            Coordinator = new ScreenViewCoordinator(manager, status, Capture, Peers, audioFactory: Audio);
        }
        public Task<ScreenViewStartResult> OfferAsync(
            string operation,
            string? renewalOf = null,
            RelayScreenQuality? quality = null,
            WebSocket? owner = null,
            bool useRelay = true,
            bool turnOnly = false)
        {
            string transcript = $"VolturaAir screen-view:start:v2:viewer:{operation}:display-1";
            if (renewalOf is not null) transcript += $":renew:{renewalOf}";
            if (turnOnly) transcript += ":turn-only";
            return Coordinator.StartAsync("viewer", operation, "display-1", Key.SignPayload(transcript),
                CancellationToken.None, useRelay ? Relay with { EffectiveQuality = quality ?? Relay.EffectiveQuality } : null,
                renewalOf: renewalOf, owner: owner, turnOnly: turnOnly);
        }
        public async Task StartAsync(string operation, string? renewalOf = null, WebSocket? owner = null)
        {
            int previousAudioRuns = Volatile.Read(ref Audio.Created);
            Assert.True((await OfferAsync(operation, renewalOf, owner: owner)).Succeeded);
            if (renewalOf is null) Peers.Peers[^1].Connection.TrySetResult();
            Assert.True(Answer(operation, owner: owner).Succeeded);
            if (renewalOf is null) await WaitUntilAsync(() => Volatile.Read(ref Audio.Created) > previousAudioRuns);
        }
        public ScreenViewOperationResult Answer(
            string operation,
            string? proof = null,
            WebSocket? owner = null,
            bool relayTrickle = false,
            DateTimeOffset? now = null)
        {
            string answerSdp = relayTrickle ? RelayAnswerSdp : Peer.Sdp;
            string transcript = $"VolturaAir screen-view:answer:v2:viewer:{operation}:display-1:{Hash(Peer.Sdp)}:{Hash(answerSdp)}";
            if (relayTrickle) transcript += ":trickle";
            return Coordinator.CompleteAnswer("viewer", operation, answerSdp, proof ?? Key.SignPayload(transcript),
                now, owner, relayTrickle);
        }
        public string CandidateProof(string operation, string candidate) => Key.SignPayload(
            $"VolturaAir screen-view:ice-candidate:v1:viewer:{operation}:{Hash(Peer.Sdp)}:{Hash(RelayAnswerSdp)}:{Hash($"0\n{candidate}")}");

        public bool SendCandidate(string operation, string candidate, WebSocket owner, DateTimeOffset? now = null) =>
            Coordinator.ApplyRemoteCandidate("viewer", operation, candidate, "0", CandidateProof(operation, candidate), owner, now);

        public async ValueTask DisposeAsync()
        {
            await Coordinator.DisposeAsync();
            Key.Dispose();
            _identity.Dispose();
            _store.Dispose();
        }
    }

    private sealed class Capture(bool staticDesktop) : IScreenViewCaptureSource
    {
        public int EndCount;
        public int SentFrames;
        public volatile bool SuppressKeyFrames;
        public string? LastSource;
        public ConcurrentQueue<(ScreenViewCaptureProfile, int)> Profiles { get; } = new();
        public IReadOnlyList<ScreenViewSource> GetSources() => [new("display-1", "Display", 1920, 1080, true), new("display-2", "Other", 1080, 1920, false)];
        public async Task<ScreenViewEncodedFrame?> CaptureVideoAsync(string sourceId, ScreenViewCaptureProfile profile,
            int bitrate, bool forceKeyFrame, CancellationToken cancellationToken)
        {
            await Task.Delay(5, cancellationToken);
            LastSource = sourceId;
            forceKeyFrame = forceKeyFrame && !SuppressKeyFrames;
            Profiles.Enqueue((profile, bitrate));
            if (staticDesktop && !forceKeyFrame) return null;
            int sequence = Interlocked.Increment(ref SentFrames);
            // Real transports copy a borrowed payload. Mark each synthetic frame so a
            // duplicate send is detected by content even across different buffers.
            return new([(byte)(forceKeyFrame ? 0x65 : 0x41), .. BitConverter.GetBytes(sequence)],
                profile.MaxWidth, profile.MaxHeight, profile.FramesPerSecond, forceKeyFrame);
        }
        public void EndCapture() => Interlocked.Increment(ref EndCount);
    }

    private sealed class PeerFactory : IScreenViewWebRtcPeerFactory
    {
        public List<Peer> Peers { get; } = [];
        public List<ScreenViewPeerConfiguration?> Configurations { get; } = [];
        public Action? OnCreate { get; set; }
        public IScreenViewWebRtcPeer Create() => Create(null);
        public IScreenViewWebRtcPeer Create(ScreenViewPeerConfiguration? configuration)
        {
            var peer = new Peer();
            Peers.Add(peer);
            Configurations.Add(configuration);
            OnCreate?.Invoke();
            return peer;
        }
    }

    private sealed class Peer : IScreenViewWebRtcPeer
    {
        public const string Sdp = "v=0\r\ns=isolated-renewal\r\n";
        public TaskCompletionSource Connection { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public Task Connected => Connection.Task;
        public ConcurrentQueue<byte[]> Frames { get; } = new();
        public ConcurrentQueue<byte[]> AudioAvailability { get; } = new();
        public ConcurrentQueue<(string Candidate, string Mid)> RemoteCandidates { get; } = new();
        public string? AnswerSdp { get; private set; }
        public Func<bool>? AdmitVideo { get; set; }
        public Func<string, bool>? AdmitRemoteCandidate { get; set; }
        public Func<CancellationToken, Task<string>>? OnCreateOffer { get; set; }
        public Action? OnApplyAnswer { get; set; }
        public Action? OnDispose { get; set; }
        public bool TransportStopped { get; private set; }
        public bool AudioTrackStopped { get; private set; }
        public bool FailDisposal { get; set; }
        public volatile bool PictureReceived;
        public bool ReplacementPictureReceived => PictureReceived;
        public volatile bool Confirmed;
        public volatile bool Disposed;
        public TaskCompletionSource Disposal { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public event EventHandler? Stopped;
        public event EventHandler? AudioStopped;
        public event EventHandler? KeyFrameRequested;
        public Action CaptureStopCallback() { EventHandler? callback = Stopped; return () => callback?.Invoke(this, EventArgs.Empty); }
        public Action CaptureAudioStopCallback() { EventHandler? callback = AudioStopped; return () => callback?.Invoke(this, EventArgs.Empty); }
        public Task<string> CreateOfferAsync(CancellationToken cancellationToken) =>
            OnCreateOffer?.Invoke(cancellationToken) ?? Task.FromResult(Sdp);
        public void ApplyAnswer(string answerSdp)
        {
            AnswerSdp = answerSdp;
            OnApplyAnswer?.Invoke();
        }
        public bool TryAddRemoteCandidate(string candidate, string mid)
        {
            if (Disposed || AdmitRemoteCandidate?.Invoke(candidate) == false) return false;
            RemoteCandidates.Enqueue((candidate, mid));
            return true;
        }
        public void StopTransport()
        {
            TransportStopped = true;
            Stopped?.Invoke(this, EventArgs.Empty);
        }
        public void StopAudioTrack()
        {
            AudioTrackStopped = true;
            AudioStopped?.Invoke(this, EventArgs.Empty);
        }
        public bool TrySendH264(ReadOnlySpan<byte> accessUnit, int framesPerSecond)
        {
            if (Disposed || AdmitVideo?.Invoke() == false) return false;
            Frames.Enqueue(accessUnit.ToArray());
            return true;
        }
        public bool TrySendOpus(ReadOnlySpan<byte> packet, uint rtpTimestamp) => !Disposed;
        public bool TrySendEvent(byte[] eventBytes)
        {
            if (Disposed) return false;
            if (eventBytes is [7, ..]) AudioAvailability.Enqueue(eventBytes);
            if (eventBytes is [9]) Confirmed = true;
            return true;
        }
        public void Dispose()
        {
            OnDispose?.Invoke();
            Disposed = true;
            Connection.TrySetCanceled();
            Disposal.TrySetResult();
            _ = KeyFrameRequested;
            if (FailDisposal) throw new IOException("Injected peer cleanup failure.");
        }
    }

    private sealed class AudioFactory : IScreenViewSystemAudioCaptureFactory, IScreenViewSystemAudioCapture
    {
        public int Created;
        public volatile bool Stopped;
        public Action? OnCanceled { get; set; }
        public TaskCompletionSource Started { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public IScreenViewSystemAudioCapture Create() { Interlocked.Increment(ref Created); return this; }
        public async Task RunAsync(ScreenViewAudioSender send, Action<ScreenViewAudioAvailability> reportAvailability,
            Func<ScreenViewSoundQuality> getSoundQuality, CancellationToken cancellationToken)
        {
            using CancellationTokenRegistration registration = OnCanceled is { } callback ? cancellationToken.Register(callback) : default;
            reportAvailability(new(true, "audio-ready", "PC sound is available."));
            Started.TrySetResult();
            try { await Task.Delay(Timeout.InfiniteTimeSpan, cancellationToken); }
            finally { Stopped = true; }
        }
        public ValueTask DisposeAsync() => ValueTask.CompletedTask;
    }
}
