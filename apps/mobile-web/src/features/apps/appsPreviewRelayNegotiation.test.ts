import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  clearStoredReconnectKey,
  createPairingKeyMaterial,
  handlePairAccepted,
  signPrivateKeyPayload,
} from "../../foundation/connection/pairingCredentials";
import type { AppsPreviewOfferMessage, ClientMessage } from "../../foundation/protocol/messages";
import {
  hashSessionDescription,
  verifyHostSessionSignature,
} from "../../foundation/webrtc/sessionCrypto";
import { PreviewPeer } from "./appsPreviewTestPeer";
import { useAppsPreviews } from "./useAppsPreviews";

const clientId = "preview-client";
const pcId = "preview-pc";
const marker = "a=x-voltura-apps-relay-trickle:1\r\n";
const dataSection =
  "m=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\na=mid:data\r\na=ice-ufrag:abc\r\n";
const initialSdp = `v=0\r\n${dataSection}`;
const firstRoute = "candidate:1 1 udp 123 192.0.2.1 50001 typ relay";
const laterRoute = "candidate:2 1 udp 124 192.0.2.2 50002 typ relay";

class GatheringPreviewPeer extends PreviewPeer {
  iceGatheringState: RTCIceGatheringState = "gathering";

  addRoute(candidate: string) {
    if (!this.localDescription?.sdp) {
      throw new Error("Expected the browser to have set its local description.");
    }
    this.localDescription = {
      type: "answer",
      sdp: `${this.localDescription.sdp}a=${candidate}\r\n`,
    };
    this.dispatchEvent(new Event("icecandidate"));
    return this.localDescription.sdp!;
  }
}

afterEach(() => {
  clearStoredReconnectKey(clientId, pcId);
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

async function start(relay: boolean, offerSdp: string) {
  vi.useFakeTimers();
  const host = createPairingKeyMaterial()!;
  const client = createPairingKeyMaterial()!;
  handlePairAccepted(
    { type: "pair.accepted", clientId, pcName: "PC", paired: true },
    pcId,
    client.privateKey,
  );
  const peer = new GatheringPreviewPeer();
  peer.createAnswer.mockResolvedValue({ type: "answer", sdp: initialSdp });
  vi.stubGlobal("RTCPeerConnection", function () {
    return peer;
  });
  const sent: ClientMessage[] = [];
  const send = (message: ClientMessage) => {
    sent.push(message);
  };
  const setMessage = vi.fn();
  const { result } = renderHook(() =>
    useAppsPreviews({
      activePc: {
        id: pcId,
        name: "PC",
        customName: false,
        url: "https://pc.example",
        hostIdentityPublicKey: host.reconnectPublicKey,
        transportMode: relay ? "relay" : undefined,
      },
      capability: { enabled: true, canUse: true, previewAvailable: true, permissionGranted: true },
      clientId,
      isListOperationPending: () => false,
      revision: null,
      selectedIndex: 0,
      send,
      setMessage,
      state: "paired",
      windows: [],
    }),
  );
  const operationId = "list-op";
  const previewId = "a".repeat(32);
  const offerHash = hashSessionDescription(offerSdp);
  const offerTranscript = [
    "VolturaAir apps-preview:offer:v1",
    clientId,
    host.reconnectPublicKey,
    operationId,
    previewId,
    offerHash,
  ].join("\n");
  const offer: AppsPreviewOfferMessage = {
    type: "apps.preview.offer",
    operationId,
    previewId,
    offerSdp,
    hostSignature: signPrivateKeyPayload(
      host.privateKey,
      new TextEncoder().encode(offerTranscript),
    ),
    ...(relay ? { iceServers: [{ urls: ["turns:test.example:443?transport=tcp"] }] } : {}),
  };
  let accepting!: Promise<void>;
  await act(async () => {
    accepting = result.current.acceptPreviewOffer(offer);
    await vi.advanceTimersByTimeAsync(1);
  });
  expect(peer.setLocalDescription).toHaveBeenCalledOnce();
  return { sent, accepting, result, peer, offer, offerHash, host, client };
}

describe("Apps Relay preview negotiation", () => {
  it("signs the first usable answer before gathering completes and signals a later route on the same preview", async () => {
    const { sent, accepting, result, peer, offer, offerHash, host, client } = await start(
      true,
      `v=0\r\n${marker}${dataSection}`,
    );
    let firstSdp = "";
    await act(async () => {
      firstSdp = peer.addRoute(firstRoute);
      // The browser can gather another TURN route before the answer is sent.
      peer.addRoute(laterRoute);
      await vi.advanceTimersByTimeAsync(1);
    });
    const [answer, update] = sent;
    expect(answer?.type).toBe("apps.preview.answer");
    expect(update?.type).toBe("apps.preview.ice");
    if (answer?.type !== "apps.preview.answer" || update?.type !== "apps.preview.ice") {
      throw new Error("Expected a signed early answer and its candidate update.");
    }
    await accepting;
    expect(answer.answerSdp).toBe(firstSdp);
    expect(answer.relayTrickle).toBe(true);
    const session = [
      clientId,
      host.reconnectPublicKey,
      offer.operationId,
      answer.operationId,
      offer.previewId,
      offerHash,
      hashSessionDescription(firstSdp),
    ];
    expect(
      verifyHostSessionSignature(
        client.reconnectPublicKey,
        answer.clientSignature,
        ["VolturaAir apps-preview:answer:v1", ...session, "trickle"].join("\n"),
      ),
    ).toBe(true);
    const { clientSignature, ...candidateMessage } = update;
    expect(candidateMessage).toEqual({
      type: "apps.preview.ice",
      operationId: answer.operationId,
      offerOperationId: offer.operationId,
      previewId: offer.previewId,
      sdpMid: "data",
      candidate: laterRoute,
    });
    expect(
      verifyHostSessionSignature(
        client.reconnectPublicKey,
        clientSignature,
        ["VolturaAir apps-preview:ice:v1", ...session, "data", laterRoute].join("\n"),
      ),
    ).toBe(true);
    act(() => result.current.closePreview());
    act(() => {
      peer.addRoute("candidate:3 1 udp 123 192.0.2.3 50003 typ relay");
    });
    expect(sent.filter((message) => message.type === "apps.preview.ice")).toHaveLength(1);
  });

  it.each([
    { name: "unmarked Relay offer", relay: true, sdp: initialSdp },
    { name: "marker inside a media section", relay: true, sdp: initialSdp + marker },
    { name: "marked Direct offer", relay: false, sdp: `v=0\r\n${marker}${dataSection}` },
    {
      name: "different answer MID",
      relay: true,
      sdp: `v=0\r\n${marker}${dataSection.replace("mid:data", "mid:other")}`,
    },
  ])("keeps the complete single answer for a $name", async ({ relay, sdp }) => {
    const { sent, peer, accepting, client, host, offer, offerHash } = await start(relay, sdp);
    await act(async () => {
      peer.addRoute(firstRoute);
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(sent).toHaveLength(0);
    await act(async () => {
      peer.addRoute(laterRoute);
      peer.iceGatheringState = "complete";
      peer.dispatchEvent(new Event("icegatheringstatechange"));
      await accepting;
    });
    const [answer] = sent;
    expect(sent).toHaveLength(1);
    if (answer?.type !== "apps.preview.answer") {
      throw new Error("Expected a single answer.");
    }
    expect(answer.answerSdp).toBe(peer.localDescription?.sdp);
    expect(answer).not.toHaveProperty("relayTrickle");
    expect(
      verifyHostSessionSignature(
        client.reconnectPublicKey,
        answer.clientSignature,
        [
          "VolturaAir apps-preview:answer:v1",
          clientId,
          host.reconnectPublicKey,
          offer.operationId,
          answer.operationId,
          offer.previewId,
          offerHash,
          hashSessionDescription(answer.answerSdp),
        ].join("\n"),
      ),
    ).toBe(true);
  });
});
