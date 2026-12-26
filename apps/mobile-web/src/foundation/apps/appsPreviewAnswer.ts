import { hasOnlyRelayCandidates, waitForIceGathering } from "../webrtc/iceGathering";
import {
  canTrickleRelayAnswer,
  getRelayDataChannelMid,
  mediaAnswer,
} from "../webrtc/relayIceCandidates";
import { offerPolicy } from "../webrtc/cloudMedia";

export async function gatherAppsPreviewAnswer(
  peer: RTCPeerConnection,
  offerSdp: string,
  relay: boolean,
  signal: AbortSignal,
): Promise<{ answerSdp: string; trickleMid: string | null }> {
  const session = offerSdp.split(/^m=/m, 1)[0] ?? "";
  const policy = offerPolicy(offerSdp);
  if (!policy) {
    throw new Error("Invalid preview route.");
  }
  const mid =
    relay && session.split(/\r?\n/).includes("a=x-voltura-apps-relay-trickle:1")
      ? getRelayDataChannelMid(offerSdp)
      : null;
  let earlySdp: string | undefined;
  await waitForIceGathering(
    peer,
    relay,
    signal,
    mid
      ? () => {
          const local = peer.localDescription?.sdp;
          if (!local) {
            return false;
          }
          const sdp = mediaAnswer(local, policy);
          if (
            (policy === "relay" && !hasOnlyRelayCandidates(sdp)) ||
            !canTrickleRelayAnswer(sdp, "application", mid, policy)
          ) {
            return false;
          }
          earlySdp = sdp;
          return true;
        }
      : undefined,
  );

  const useEarlyAnswer = peer.iceGatheringState !== "complete" && earlySdp !== undefined;
  const answerSdp = useEarlyAnswer
    ? earlySdp
    : mediaAnswer(peer.localDescription?.sdp ?? "", policy);
  if (
    !answerSdp ||
    answerSdp.length > 32 * 1024 ||
    (relay && policy === "relay" && !hasOnlyRelayCandidates(answerSdp))
  ) {
    throw new Error("Invalid Apps preview answer.");
  }
  return { answerSdp, trickleMid: useEarlyAnswer ? mid : null };
}
