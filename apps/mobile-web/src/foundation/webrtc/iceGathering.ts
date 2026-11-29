import { webRtcSetupAbortError } from "./peerSetup";

export class IceGatheringTimeoutError extends Error {}

export function waitForIceGathering(
  peer: RTCPeerConnection,
  allowRelayCandidatesAtDeadline = false,
  signal?: AbortSignal,
  earlyAnswerReady?: () => boolean,
): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(webRtcSetupAbortError(signal));
  }
  if (peer.connectionState === "closed" || peer.connectionState === "failed") {
    return Promise.reject(new Error("WebRTC connection ended while gathering candidates."));
  }
  if (peer.iceGatheringState === "complete" || earlyAnswerReady?.()) {
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      window.clearTimeout(gatheringTimeout);
      peer.removeEventListener("icegatheringstatechange", onState);
      if (earlyAnswerReady) {
        peer.removeEventListener("icecandidate", onState);
      }
      peer.removeEventListener("connectionstatechange", onConnectionState);
      signal?.removeEventListener("abort", onAbort);
    };
    const onAbort = () => {
      cleanup();
      reject(webRtcSetupAbortError(signal));
    };
    const onState = () => {
      if (peer.iceGatheringState === "complete" || earlyAnswerReady?.()) {
        cleanup();
        resolve();
      }
    };
    const onConnectionState = () => {
      if (peer.connectionState === "closed" || peer.connectionState === "failed") {
        cleanup();
        reject(new Error("WebRTC connection ended while gathering candidates."));
      }
    };
    peer.addEventListener("icegatheringstatechange", onState);
    if (earlyAnswerReady) {
      peer.addEventListener("icecandidate", onState);
    }
    peer.addEventListener("connectionstatechange", onConnectionState);
    signal?.addEventListener("abort", onAbort, { once: true });
    const gatheringTimeout = window.setTimeout(() => {
      cleanup();
      // Non-trickle peers need a complete snapshot. Preserve the bounded Relay
      // fallback for browsers that never report completion.
      if (
        allowRelayCandidatesAtDeadline &&
        hasOnlyRelayCandidates(peer.localDescription?.sdp ?? "")
      ) {
        resolve();
        return;
      }
      reject(new IceGatheringTimeoutError("WebRTC candidate gathering timed out."));
    }, 10_000);
  });
}

export function isRelayCandidate(candidate: RTCIceCandidate | null): boolean {
  return candidate?.type === "relay" || /\styp\s+relay(?:\s|$)/.test(candidate?.candidate ?? "");
}

export function hasOnlyRelayCandidates(sdp: string): boolean {
  const candidates = sdp.split(/\r?\n/).filter((line) => line.startsWith("a=candidate:"));
  return candidates.length > 0 && candidates.every((line) => /\styp\s+relay(?:\s|$)/.test(line));
}
