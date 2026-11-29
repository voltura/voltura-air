import { afterEach, describe, expect, it, vi } from "vitest";
import { waitForIceGathering } from "./iceGathering";
import {
  canTrickleRelayAnswer,
  getRelayDataChannelMid,
  sendRelayCandidates,
} from "./relayIceCandidates";

const mid = "data";
const first = "candidate:f1 1 UDP 100 192.0.2.1 5000 typ relay ufrag phone";
const second = "candidate:f2 1 UDP 90 2001:db8::1 5001 typ relay ufrag phone";
const third = "candidate:f3 1 UDP 80 192.0.2.2 5002 typ relay ufrag phone";

function dataSdp(candidates: string[], bundle = true): string {
  return [
    "v=0",
    ...(bundle ? ["a=group:BUNDLE data"] : []),
    "m=application 9 UDP/DTLS/SCTP webrtc-datachannel",
    "a=mid:data",
    "a=sctp-port:5000",
    "a=ice-ufrag:phone",
    ...candidates.map((candidate) => `a=${candidate}`),
    "",
  ].join("\r\n");
}

class GatheringPeer extends EventTarget {
  localDescription = { sdp: dataSdp([]) };
  iceGatheringState: RTCIceGatheringState = "gathering";
  connectionState: RTCPeerConnectionState = "new";

  candidate(sdp: string) {
    this.localDescription.sdp = sdp;
    this.dispatchEvent(new Event("icecandidate"));
  }
}

afterEach(() => vi.useRealTimers());

describe("Relay data channel ICE candidates", () => {
  it.each([true, false])("uses the sole data transport's actual MID (BUNDLE=%s)", (bundle) => {
    const sdp = dataSdp([first], bundle);
    expect(getRelayDataChannelMid(sdp)).toBe(mid);
    expect(canTrickleRelayAnswer(sdp, "application", mid)).toBe(true);
    expect(canTrickleRelayAnswer(sdp, "application", "0")).toBe(false);
  });

  it.each([
    ["a=group:BUNDLE data", "a=group:BUNDLE 0"],
    ["a=group:BUNDLE data", "a=group:BUNDLE data video"],
    ["a=mid:data", "a=mid:data\r\na=group:BUNDLE other"],
    ["a=mid:data", "a=mid:data\r\na=mid:duplicate"],
    ["a=mid:data", "a=mid:invalid mid"],
    ["v=0", "v=0\r\na=mid:data"],
    ["v=0", `v=0\r\na=${second}`],
    ["application 9", "application 0"],
    ["application 9", "application 65536"],
    ["UDP/DTLS/SCTP", "udp/dtls/sctp"],
    ["UDP/DTLS/SCTP", "UDP/TLS/RTP/SAVPF"],
    ["a=sctp-port:5000", "a=sctp-port:5000\r\nm=video 9 UDP/TLS/RTP/SAVPF 102"],
  ])("declines early ICE for ambiguous or unusable SDP with %s changed to %s", (from, to) => {
    const sdp = dataSdp([first]).replace(from, to);
    expect(getRelayDataChannelMid(sdp)).toBeNull();
    expect(canTrickleRelayAnswer(sdp, "application", mid)).toBe(false);
  });

  it("gathers the first usable route without waiting for completion and forwards later relay routes once", async () => {
    vi.useFakeTimers();
    const gathering = new GatheringPeer();
    const peer = gathering as unknown as RTCPeerConnection;
    const controller = new AbortController();
    const sent = vi.fn(() => true);
    let answer = "";
    const ready = waitForIceGathering(peer, true, controller.signal, () => {
      const sdp = gathering.localDescription.sdp;
      if (!canTrickleRelayAnswer(sdp, "application", mid)) {
        return false;
      }
      answer = sdp;
      return true;
    });
    gathering.candidate(dataSdp([first.replace("typ relay", "typ host")]));
    expect(answer).toBe("");
    gathering.candidate(dataSdp([first]));
    await ready;
    expect(answer).toBe(dataSdp([first]));
    expect(peer.iceGatheringState).toBe("gathering");

    gathering.candidate(dataSdp([first, second]));
    sendRelayCandidates(peer, answer, "application", mid, controller.signal, sent);
    expect(sent).toHaveBeenCalledExactlyOnceWith(mid, second);
    gathering.candidate(dataSdp([first, second, third]).replaceAll("ufrag:phone", "ufrag:other"));
    gathering.candidate(
      dataSdp([first, second, third])
        .replace("BUNDLE data", "BUNDLE wrong")
        .replace("mid:data", "mid:wrong"),
    );
    expect(sent).toHaveBeenCalledTimes(1);
    gathering.candidate(dataSdp([first, second, third]));
    gathering.candidate(dataSdp([first, second, third]));
    expect(sent).toHaveBeenCalledTimes(2);
    expect(sent).toHaveBeenLastCalledWith(mid, third);
    controller.abort();
    expect(vi.getTimerCount()).toBe(0);
  });
});
