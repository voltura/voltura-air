import { afterEach, describe, expect, it, vi } from "vitest";
import {
  canTrickleScreenViewRelayAnswer,
  sendScreenViewRelayCandidates,
} from "./screenViewRelayIce";

function relayCandidate(id: number): string {
  return `candidate:${id} 1 udp 100 192.0.2.1 ${50000 + id} typ relay ufrag session`;
}

function createSdp(candidates: string[], audioCandidates: string[] = []): string {
  return [
    "v=0",
    "a=group:BUNDLE 0 1 2",
    "a=ice-ufrag:session",
    "m=video 9 UDP/TLS/RTP/SAVPF 102",
    "a=mid:0",
    ...candidates.map((candidate) => `a=${candidate}`),
    "m=audio 9 UDP/TLS/RTP/SAVPF 111",
    "a=mid:1",
    ...audioCandidates.map((candidate) => `a=${candidate}`),
  ].join("\r\n");
}

class IcePeer extends EventTarget {
  localDescription = { sdp: createSdp([relayCandidate(1)]) };
  iceGatheringState = "gathering";

  change(sdp: string, state = "gathering") {
    this.localDescription.sdp = sdp;
    this.iceGatheringState = state;
    this.dispatchEvent(
      new Event(state === "complete" ? "icegatheringstatechange" : "icecandidate"),
    );
  }

  start(signal: AbortSignal, send: (sdpMid: string, candidate: string) => boolean) {
    sendScreenViewRelayCandidates(
      this as unknown as RTCPeerConnection,
      this.localDescription.sdp,
      signal,
      send,
    );
  }
}

afterEach(() => vi.useRealTimers());

describe("Relay Screen View ICE updates", () => {
  it.each([
    "candidate:2 1 tcp 100 192.0.2.1 50003 typ relay",
    "candidate:2 1 udp 100 192.0.2.01 50003 typ relay",
    "candidate:2 1 udp 100 192.0.2.1 50003 typ relay ufrag stale",
    "candidate:2 1 udp 100 192.0.2.1 50003 typ host",
  ])("waits for complete gathering when the signed snapshot would include %s", (invalid) => {
    expect(canTrickleScreenViewRelayAnswer(createSdp([relayCandidate(1)]))).toBe(true);
    expect(canTrickleScreenViewRelayAnswer(createSdp([relayCandidate(1), invalid]))).toBe(false);
    expect(canTrickleScreenViewRelayAnswer(createSdp([], [relayCandidate(1)]))).toBe(false);
  });

  it("includes the signed answer in the route cap and flushes only new bundled routes", () => {
    vi.useFakeTimers();
    const peer = new IcePeer();
    const send = vi.fn(() => true);
    peer.start(new AbortController().signal, send);
    peer.change(
      createSdp(
        Array.from({ length: 26 }, (_, index) => relayCandidate(index + 1)),
        [relayCandidate(27)],
      ),
    );
    expect(send.mock.calls).toHaveLength(23);
    expect(send).toHaveBeenNthCalledWith(1, "0", relayCandidate(2));
    expect(send).toHaveBeenLastCalledWith("0", relayCandidate(24));
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(["complete", "deadline", "abort", "send-failed"])(
    "releases the candidate listeners after %s",
    (finish) => {
      vi.useFakeTimers();
      const peer = new IcePeer();
      const controller = new AbortController();
      const send = vi.fn(() => finish !== "send-failed");
      const removeListener = vi.spyOn(peer, "removeEventListener");
      peer.start(controller.signal, send);
      if (finish === "complete") {
        peer.change(createSdp([relayCandidate(1), relayCandidate(2)]), "complete");
      } else if (finish === "deadline") {
        vi.advanceTimersByTime(10_000);
      } else if (finish === "abort") {
        controller.abort();
      } else {
        peer.change(createSdp([relayCandidate(1), relayCandidate(2)]));
      }
      const sent = send.mock.calls.length;
      peer.change(createSdp([relayCandidate(1), relayCandidate(2), relayCandidate(3)]));
      expect(send).toHaveBeenCalledTimes(sent);
      expect(removeListener).toHaveBeenCalledTimes(2);
      expect(vi.getTimerCount()).toBe(0);
    },
  );
});
