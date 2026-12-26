import { verifyHostSessionSignature } from "./sessionCrypto";
import { isPermittedRoute } from "./relayIceCandidates";
import type { CloudPolicy } from "./cloudMedia";

type Receiver = (candidate: string, mid: string, signature: string) => void;
const pending = new Map<string, Receiver>();

// Arm just before sending the signed answer, after local gathering. One delayed
// relay candidate per offer, never a new address from an unrelated session.
export function expectHostRelay(
  policy: CloudPolicy,
  offer: string,
  offerHash: string,
  clientId: string,
  publicKey: string,
  peer: RTCPeerConnection,
  signal: AbortSignal,
) {
  if (policy !== "parallel" || signal.aborted || /^a=candidate:.* typ relay\b/mu.test(offer)) {
    return;
  }
  const mid = /^a=mid:([A-Za-z0-9._-]{1,16})$/mu.exec(offer)?.[1];
  const ufrag = /^a=ice-ufrag:([^\r\n]{1,256})$/mu.exec(offer)?.[1];
  if (!mid || !ufrag || pending.has(offerHash)) {
    return;
  }
  const deadline = performance.now() + 10_000;
  const stop = () => {
    if (pending.get(offerHash) === receive) {
      pending.delete(offerHash);
    }
    signal.removeEventListener("abort", stop);
    window.clearTimeout(timer);
  };
  const receive: Receiver = (candidate, sdpMid, signature) => {
    if (
      signal.aborted ||
      performance.now() >= deadline ||
      peer.connectionState === "closed" ||
      sdpMid !== mid ||
      !isPermittedRoute(candidate, ufrag, "relay")
    ) {
      return;
    }
    const transcript = `VolturaAir cloud-media:ice:v1\n${clientId}\n${offerHash}\n${sdpMid}\n${candidate}`;
    if (!verifyHostSessionSignature(publicKey, signature, transcript)) {
      return;
    }
    stop();
    void peer.addIceCandidate({ candidate, sdpMid, usernameFragment: ufrag }).catch(() => {
      // The direct path can already be live or the operation may have stopped.
    });
  };
  const timer = window.setTimeout(stop, 10_000);
  signal.addEventListener("abort", stop, { once: true });
  pending.set(offerHash, receive);
}

export function receiveHostRelay(frame: Record<string, unknown>) {
  const { offerHash, candidate, sdpMid, hostSignature } = frame;
  if (
    Object.keys(frame).length === 5 &&
    frame.type === "cloud.media.ice" &&
    typeof offerHash === "string" &&
    /^[A-Za-z0-9_-]{43}$/u.test(offerHash) &&
    typeof candidate === "string" &&
    candidate.length <= 1024 &&
    typeof sdpMid === "string" &&
    typeof hostSignature === "string" &&
    /^[A-Za-z0-9_-]{86}$/u.test(hostSignature)
  ) {
    pending.get(offerHash)?.(candidate, sdpMid, hostSignature);
  }
}
