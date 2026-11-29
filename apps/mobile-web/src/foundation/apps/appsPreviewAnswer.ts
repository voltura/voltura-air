import { hasOnlyRelayCandidates, waitForIceGathering } from "../webrtc/iceGathering";
import { canTrickleRelayAnswer, getRelayDataChannelMid } from "../webrtc/relayIceCandidates";

export async function gatherAppsPreviewAnswer(
  peer: RTCPeerConnection,
  offerSdp: string,
  relay: boolean,
  signal: AbortSignal,
): Promise<{ answerSdp: string; trickleMid: string | null }> {
  const session = offerSdp.split(/^m=/m, 1)[0] ?? "";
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
          const sdp = peer.localDescription?.sdp ?? "";
          if (!hasOnlyRelayCandidates(sdp) || !canTrickleRelayAnswer(sdp, "application", mid)) {
            return false;
          }
          earlySdp = sdp;
          return true;
        }
      : undefined,
  );

  const useEarlyAnswer = peer.iceGatheringState !== "complete" && earlySdp !== undefined;
  const answerSdp = useEarlyAnswer ? earlySdp : peer.localDescription?.sdp;
  if (!answerSdp || answerSdp.length > 32 * 1024 || (relay && !hasOnlyRelayCandidates(answerSdp))) {
    throw new Error("Invalid Apps preview answer.");
  }
  return { answerSdp, trickleMid: useEarlyAnswer ? mid : null };
}
