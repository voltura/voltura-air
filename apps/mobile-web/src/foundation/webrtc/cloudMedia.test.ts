import { afterEach, describe, expect, it, vi } from "vitest";
import { createPairingKeyMaterial, signPrivateKeyPayload } from "../connection/pairingCredentials";
import {
  acceptsMediaOffer,
  credentialDeadline,
  iceConfiguration,
  offerPolicy,
  selectedMediaPath,
} from "./cloudMedia";
import { expectHostRelay, receiveHostRelay } from "./hostRelayCandidate";
import { canTrickleRelayAnswer, mediaAnswer } from "./relayIceCandidates";
import { hashSessionDescription } from "./sessionCrypto";

const parallel =
  "v=0\r\na=x-air-media:parallel-v1\r\na=group:BUNDLE 0\r\nm=video 9 UDP/TLS/RTP/SAVPF 102\r\na=mid:0\r\na=ice-ufrag:fixture\r\n";
const route = "candidate:1 1 UDP 42 192.0.2.1 5000 typ relay ufrag fixture";
const local = route.replace("relay", "host");
const turn = [{ urls: "turns:example.test:443?transport=tcp" }];
afterEach(() => {
  vi.useRealTimers();
});

describe("authenticated mixed media", () => {
  it("keeps local and legacy offers separate from explicit negotiated policies", () => {
    expect(offerPolicy("v=0")).toBe("relay");
    expect(iceConfiguration(false, "relay", undefined)).toEqual({
      iceServers: [],
      iceTransportPolicy: "all",
    });
    expect(iceConfiguration(true, "relay", turn).iceTransportPolicy).toBe("relay");
    expect(iceConfiguration(true, "parallel", turn)).toEqual({
      iceServers: [...turn, { urls: "stun:stun.cloudflare.com:3478" }],
      iceTransportPolicy: "all",
    });
    expect(iceConfiguration(true, "direct", null).iceServers).toHaveLength(1);
    expect(() => iceConfiguration(true, "direct", turn)).toThrow();
    expect(() => iceConfiguration(true, "parallel", null)).toThrow();
    expect(() => iceConfiguration(false, "parallel", turn)).toThrow();
    expect(acceptsMediaOffer(parallel, false)).toBe(false);
    expect(acceptsMediaOffer(parallel, true)).toBe(true);
    expect(acceptsMediaOffer(parallel.replace("parallel-v1", "parallel-v2"), true)).toBe(false);
    expect(acceptsMediaOffer(parallel + "a=x-air-media:direct-v1\r\n", true)).toBe(false);
    expect(acceptsMediaOffer("v=0\r\nm=video\r\na=x-air-media:direct-v1\r\n", true)).toBe(false);
  });

  it("retains numeric UDP paths, filters masked names, TCP, stale generations and forbidden fallback", () => {
    const raw =
      parallel +
      [
        local,
        local.replace("192.0.2.1", "masked.local"),
        local.replace("UDP", "TCP"),
        local.replace("fixture", "other"),
        route,
      ]
        .map((line) => "a=" + line + "\r\n")
        .join("");
    const both = mediaAnswer(raw, "parallel");
    expect(both).toBe(parallel + "a=" + local + "\r\na=" + route + "\r\n");
    expect(canTrickleRelayAnswer(both, "video", "0")).toBe(false);
    expect(canTrickleRelayAnswer(both, "video", "0", "parallel")).toBe(true);
    expect(canTrickleRelayAnswer(both, "video", "0", "direct")).toBe(false);
    expect(mediaAnswer(raw, "direct")).toBe(parallel + "a=" + local + "\r\n");
    expect(canTrickleRelayAnswer(parallel, "video", "0", "parallel")).toBe(true);
    expect(canTrickleRelayAnswer(parallel, "video", "0")).toBe(false);
  });

  it.each(["valid", "stopped", "expired"] as const)(
    "consumes a signed host fallback once (%s)",
    async (state) => {
      vi.useFakeTimers();
      const keys = createPairingKeyMaterial()!;
      const abort = new AbortController();
      const addIceCandidate = vi.fn().mockResolvedValue(undefined);
      const peer = {
        connectionState: "connected",
        addIceCandidate,
      } as unknown as RTCPeerConnection;
      const offerHash = hashSessionDescription(parallel);
      expectHostRelay(
        "parallel",
        parallel,
        offerHash,
        "client",
        keys.reconnectPublicKey,
        peer,
        abort.signal,
      );
      const sign = (mid: string, value: string) =>
        signPrivateKeyPayload(
          keys.privateKey,
          new TextEncoder().encode(
            ["VolturaAir cloud-media:ice:v1", "client", offerHash, mid, value].join("\n"),
          ),
        );
      const frame = {
        type: "cloud.media.ice",
        offerHash,
        sdpMid: "0",
        candidate: route,
        hostSignature: sign("0", route),
      };
      receiveHostRelay({ ...frame, sdpMid: "1", hostSignature: sign("1", route) });
      receiveHostRelay({ ...frame, candidate: local, hostSignature: sign("0", local) });
      receiveHostRelay({ ...frame, hostSignature: sign("0", local) });
      receiveHostRelay({ ...frame, offerHash: hashSessionDescription("other") });
      expect(addIceCandidate).not.toHaveBeenCalled();
      if (state === "stopped") {
        abort.abort();
      }
      if (state === "expired") {
        await vi.advanceTimersByTimeAsync(10_001);
      }
      receiveHostRelay(frame);
      receiveHostRelay(frame);
      expect(addIceCandidate).toHaveBeenCalledTimes(state === "valid" ? 1 : 0);
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it.each([
    ["host", "host", "succeeded", "direct"],
    ["srflx", "prflx", "succeeded", "direct"],
    ["relay", "host", "succeeded", "relay"],
    ["host", "relay", "succeeded", "relay"],
    ["unknown", "host", "succeeded", "unknown"],
    ["host", "host", "failed", "unknown"],
  ])("reads only selected successful paths %s/%s/%s", (a, b, state, expected) => {
    const report = new Map<string, unknown>([
      ["unused", { type: "candidate-pair", state: "succeeded", nominated: true }],
      [
        "selected",
        { type: "candidate-pair", state, localCandidateId: "a", remoteCandidateId: "b" },
      ],
      ["a", { type: "local-candidate", candidateType: a }],
      ["b", { type: "remote-candidate", candidateType: b }],
    ]);
    expect(selectedMediaPath(report)).toBe("unknown");
    report.set("active", { type: "transport", selectedCandidatePairId: "selected" });
    expect(selectedMediaPath(report)).toBe(expected);
    report.set("other", { type: "transport", selectedCandidatePairId: "missing" });
    expect(selectedMediaPath(report)).toBe("unknown");
  });

  it.each([15, 60])(
    "counts %i-minute credentials from request time, independent of phone clock",
    (minutes) => {
      const checkedAt = new Date(0).toISOString();
      const duration = minutes * 60_000;
      expect(credentialDeadline(2345, new Date(duration).toISOString(), checkedAt)).toBe(
        2345 + duration,
      );
      expect(credentialDeadline(1234, null)).toBeNull();
    },
  );
});
