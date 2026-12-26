import type { CloudPolicy } from "../../foundation/webrtc/cloudMedia";
import {
  canTrickleRelayAnswer,
  hasScreenRelayIceBundle,
  sendRelayCandidates,
} from "../../foundation/webrtc/relayIceCandidates";

export { hasScreenRelayIceBundle as hasScreenViewRelayIceBundle };

export function canTrickleScreenViewRelayAnswer(
  sdp: string,
  policy: CloudPolicy = "relay",
): boolean {
  return canTrickleRelayAnswer(sdp, "video", "0", policy);
}

export function sendScreenViewRelayCandidates(
  peer: RTCPeerConnection,
  answerSdp: string,
  signal: AbortSignal,
  sendCandidate: (sdpMid: string, candidate: string) => boolean,
  policy: CloudPolicy = "relay",
): void {
  sendRelayCandidates(peer, answerSdp, "video", "0", signal, sendCandidate, policy);
}
