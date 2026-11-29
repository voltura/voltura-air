import {
  canTrickleRelayAnswer,
  hasScreenRelayIceBundle,
  sendRelayCandidates,
} from "../../foundation/webrtc/relayIceCandidates";

export { hasScreenRelayIceBundle as hasScreenViewRelayIceBundle };

export function canTrickleScreenViewRelayAnswer(sdp: string): boolean {
  return canTrickleRelayAnswer(sdp, "video", "0");
}

export function sendScreenViewRelayCandidates(
  peer: RTCPeerConnection,
  answerSdp: string,
  signal: AbortSignal,
  sendCandidate: (sdpMid: string, candidate: string) => boolean,
): void {
  sendRelayCandidates(peer, answerSdp, "video", "0", signal, sendCandidate);
}
