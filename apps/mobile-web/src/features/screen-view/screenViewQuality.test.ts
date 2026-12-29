import { afterEach, describe, expect, it, vi } from "vitest";
import {
  preferLowDelayVideo,
  screenViewQualityFromStats,
  startScreenViewQualityMonitor,
} from "./screenViewQuality";

afterEach(() => {
  vi.useRealTimers();
});

describe("preferLowDelayVideo", () => {
  it("requests minimum video buffering only when the receiver supports it", () => {
    const receiver = { jitterBufferTarget: 40 };
    preferLowDelayVideo(receiver);
    expect(receiver.jitterBufferTarget).toBe(0);
    const unsupported = {};
    preferLowDelayVideo(unsupported);
    expect(unsupported).toEqual({});
    expect(() => preferLowDelayVideo(Object.freeze({ jitterBufferTarget: 50 }))).not.toThrow();
  });
});

describe("screenViewQualityFromStats", () => {
  it("uses the current track's newest active row regardless of report order", () => {
    const active = {
      type: "inbound-rtp",
      kind: "video",
      frameWidth: 1920,
      frameHeight: 1080,
      trackIdentifier: "screen",
      id: "current",
      lastPacketReceivedTimestamp: 12,
    };
    const stale = { ...active, id: "stale", frameWidth: 320, frameHeight: 180 };
    const rows = [
      { ...stale, lastPacketReceivedTimestamp: 30, active: false },
      { ...stale, lastPacketReceivedTimestamp: 25, trackIdentifier: "retired" },
      { ...stale, lastPacketReceivedTimestamp: 20, trackIdentifier: "" },
      { ...stale, lastPacketReceivedTimestamp: 5 },
      active,
    ];
    for (const order of [rows, [...rows].reverse()]) {
      const report = new Map(order.entries()) as unknown as RTCStatsReport;
      const result = screenViewQualityFromStats(report, null, null, 2_000, "screen");
      expect(result?.text).toBe("1920×1080");
      expect(result?.sample.streamId).toBe("current");
    }
  });

  it("reports exact inbound dimensions, frame rate, and interval bitrate", () => {
    const report = new Map([
      [
        "video",
        {
          id: "video",
          timestamp: 2_000,
          type: "inbound-rtp",
          kind: "video",
          frameWidth: 3840,
          frameHeight: 2160,
          framesPerSecond: 59.94,
          bytesReceived: 5_000_000,
          framesDecoded: 120,
          framesDropped: 2,
          freezeCount: 1,
          packetsLost: 3,
        },
      ],
    ]) as unknown as RTCStatsReport;

    const result = screenViewQualityFromStats(
      report,
      null,
      {
        streamId: "video",
        bytesReceived: 1_000_000,
        sampledAt: 1_000,
        framesDecoded: 0,
        framesDropped: 0,
        freezeCount: 0,
        packetsLost: 0,
      },
      2_000,
    );

    expect(result?.text).toBe("3840×2160 · 59.9 fps · 32.00 Mbps");
    expect(result?.feedback).toEqual({
      width: 3840,
      height: 2160,
      framesPerSecond: 59.94,
      framesDecoded: 120,
      framesDropped: 2,
      freezeCount: 1,
      packetsLost: 3,
    });
  });

  it("takes a baseline during a slow first picture only when video bytes arrive", () => {
    const stats = (bytesReceived: number, framesDecoded?: number) =>
      new Map([
        [
          "video",
          {
            id: "in",
            type: "inbound-rtp",
            kind: "video",
            bytesReceived,
            framesDecoded,
          },
        ],
      ]) as unknown as RTCStatsReport;
    expect(screenViewQualityFromStats(stats(0, 0), null, null, 250)).toBeNull();
    expect(screenViewQualityFromStats(stats(1024), null, null, 250)).toBeNull();
    const first = screenViewQualityFromStats(stats(1024, 0), null, null, 250);
    expect(first?.text).toBe("");
    expect(first?.feedback).toBeUndefined();
    const second = screenViewQualityFromStats(stats(2048, 0), null, first!.sample, 500);
    expect(second?.feedback).toEqual({
      width: 0,
      height: 0,
      framesPerSecond: 0,
      framesDecoded: 0,
      framesDropped: 0,
      freezeCount: 0,
      packetsLost: 0,
    });
  });

  it("ignores reports without an inbound video stream", () => {
    const report = new Map([
      ["audio", { id: "audio", timestamp: 0, type: "inbound-rtp", kind: "audio" }],
    ]) as unknown as RTCStatsReport;

    expect(screenViewQualityFromStats(report, null, null, 1_000)).toBeNull();
  });

  it.each([0, undefined])("uses the complete player size when RTCStats has height %s", (height) => {
    const presentation = document.createElement("video");
    Object.defineProperties(presentation, {
      videoWidth: { value: 1920 },
      videoHeight: { value: 1080 },
    });
    const report = new Map([
      [
        "video",
        {
          id: "video",
          type: "inbound-rtp",
          kind: "video",
          frameWidth: 640,
          frameHeight: height,
        },
      ],
    ]) as unknown as RTCStatsReport;
    const result = screenViewQualityFromStats(
      report,
      presentation,
      { streamId: "video", sampledAt: 1_000 },
      2_000,
    );
    expect(result?.text).toBe("1920×1080");
    expect(result?.feedback).toMatchObject({ width: 1920, height: 1080 });
  });

  it("uses only video counters when the peer also carries system audio", () => {
    const report = new Map([
      [
        "video",
        {
          id: "video",
          type: "inbound-rtp",
          kind: "video",
          frameWidth: 1920,
          frameHeight: 1080,
          framesPerSecond: 30,
          bytesReceived: 2_000_000,
          framesDecoded: 60,
          framesDropped: 1,
          freezeCount: 0,
          packetsLost: 2,
        },
      ],
      [
        "audio",
        {
          id: "audio",
          type: "inbound-rtp",
          kind: "audio",
          bytesReceived: 99_000_000,
          packetsLost: 50_000,
        },
      ],
    ]) as unknown as RTCStatsReport;

    const result = screenViewQualityFromStats(
      report,
      null,
      {
        streamId: "video",
        bytesReceived: 1_000_000,
        sampledAt: 1_000,
        framesDecoded: 30,
        framesDropped: 0,
        freezeCount: 0,
        packetsLost: 1,
      },
      2_000,
    );

    expect(result?.text).toBe("1920×1080 · 30.0 fps · 8.00 Mbps");
    expect(result?.feedback?.packetsLost).toBe(1);
  });

  it.each([
    { previousStreamId: "old-video", previousAt: 1_000 },
    { previousStreamId: "video", previousAt: 2_000 },
  ])(
    "does not use an unrelated interval baseline at $previousAt for $previousStreamId",
    ({ previousStreamId, previousAt }) => {
      const report = new Map([
        [
          "video",
          {
            id: "video",
            type: "inbound-rtp",
            kind: "video",
            framesPerSecond: 30,
            bytesReceived: 8_000_000,
            framesDropped: 300,
          },
        ],
      ]) as unknown as RTCStatsReport;

      const result = screenViewQualityFromStats(
        report,
        null,
        { streamId: previousStreamId, sampledAt: previousAt, bytesReceived: 1_000_000 },
        2_000,
      );

      expect(result?.text).toBe("30.0 fps");
      expect(result?.feedback).toBeUndefined();
      expect(result?.sample.streamId).toBe("video");
    },
  );

  it("restarts optional counter baselines after a missing sample", () => {
    const video = {
      id: "video",
      type: "inbound-rtp",
      kind: "video",
      framesPerSecond: 30,
    };
    const report = (stats: object) => new Map([["video", stats]]) as unknown as RTCStatsReport;
    const missing = screenViewQualityFromStats(
      report(video),
      null,
      { streamId: "video", sampledAt: 1_000, bytesReceived: 1_000_000, framesDropped: 20 },
      2_000,
    );
    const resumed = screenViewQualityFromStats(
      report({ ...video, bytesReceived: 4_000_000, framesDropped: 120 }),
      null,
      missing?.sample ?? null,
      3_000,
    );
    const next = screenViewQualityFromStats(
      report({ ...video, bytesReceived: 5_000_000, framesDropped: 122 }),
      null,
      resumed?.sample ?? null,
      4_000,
    );

    expect(missing?.text).toBe("30.0 fps");
    expect(resumed?.text).toBe("30.0 fps");
    expect(resumed?.feedback?.framesDropped).toBe(0);
    expect(next?.text).toBe("30.0 fps · 8.00 Mbps");
    expect(next?.feedback?.framesDropped).toBe(2);
  });

  it("keeps receiver feedback within the host's numeric ranges", () => {
    const report = new Map([
      [
        "video",
        {
          id: "video",
          type: "inbound-rtp",
          kind: "video",
          frameWidth: 16_385.5,
          frameHeight: 1000.8,
          framesPerSecond: Number.POSITIVE_INFINITY,
          framesDecoded: Number.NaN,
          framesDropped: 1_000_010,
          packetsLost: 1,
        },
      ],
    ]) as unknown as RTCStatsReport;
    const result = screenViewQualityFromStats(
      report,
      null,
      { streamId: "video", sampledAt: 1_000, framesDecoded: 5, framesDropped: 5, packetsLost: -1 },
      2_000,
    );

    expect(result?.feedback).toEqual({
      width: 16_384,
      height: 1_000,
      framesPerSecond: 0,
      framesDecoded: 0,
      framesDropped: 1_000_000,
      freezeCount: 0,
      packetsLost: 2,
    });
  });
});

function qualityPeer(
  getStats: () => Promise<RTCStatsReport>,
  connectionState: RTCPeerConnectionState = "connected",
) {
  return Object.assign(new EventTarget(), { getStats, connectionState });
}

describe("startScreenViewQualityMonitor", () => {
  it("replaces a hung read, retires late results and bounds native calls on repeated hangs", async () => {
    vi.useFakeTimers();
    const first = Promise.withResolvers<RTCStatsReport>();
    const live = new Map() as unknown as RTCStatsReport;
    const never = new Promise<RTCStatsReport>(() => undefined);
    const read = vi
      .fn()
      .mockReturnValueOnce(first.promise)
      .mockResolvedValueOnce(live)
      .mockReturnValue(never);
    const onReport = vi.fn();
    const stop = startScreenViewQualityMonitor(qualityPeer(read), onReport);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(onReport).toHaveBeenCalledExactlyOnceWith(live);
    expect(read).toHaveBeenCalledTimes(3);
    first.resolve(new Map() as unknown as RTCStatsReport);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(read).toHaveBeenCalledTimes(4);
    expect(onReport).toHaveBeenCalledOnce();
    stop();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("ends rapid startup sampling once video starts, or after eight attempts", async () => {
    vi.useFakeTimers();
    for (const limit of [2, 8]) {
      const getStats = vi.fn().mockResolvedValue(new Map() as unknown as RTCStatsReport);
      const onReport = vi.fn();
      const stop = startScreenViewQualityMonitor(
        qualityPeer(getStats),
        onReport,
        () => limit === 8 || onReport.mock.calls.length < limit,
      );
      await vi.advanceTimersByTimeAsync(limit * 250);
      expect(getStats).toHaveBeenCalledTimes(limit);
      await vi.advanceTimersByTimeAsync(1_999);
      expect(getStats).toHaveBeenCalledTimes(limit);
      await vi.advanceTimersByTimeAsync(1);
      expect(getStats).toHaveBeenCalledTimes(limit + 1);
      stop();
    }
  });

  it("keeps at most one browser statistics request in flight", async () => {
    vi.useFakeTimers();
    let resolveFirst: ((report: RTCStatsReport) => void) | undefined;
    const getStats = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<RTCStatsReport>((resolve) => {
            resolveFirst = resolve;
          }),
      )
      .mockResolvedValue(new Map() as unknown as RTCStatsReport);
    const onReport = vi.fn();
    const stop = startScreenViewQualityMonitor(qualityPeer(getStats), onReport);

    await vi.advanceTimersByTimeAsync(5_000);
    expect(getStats).toHaveBeenCalledTimes(1);
    resolveFirst?.(new Map() as unknown as RTCStatsReport);
    await Promise.resolve();
    await vi.advanceTimersByTimeAsync(1_999);
    expect(getStats).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(getStats).toHaveBeenCalledTimes(2);
    stop();
  });

  it("does not publish or reschedule an in-flight sample after cleanup", async () => {
    vi.useFakeTimers();
    let resolve: ((report: RTCStatsReport) => void) | undefined;
    const getStats = vi.fn(
      () =>
        new Promise<RTCStatsReport>((complete) => {
          resolve = complete;
        }),
    );
    const onReport = vi.fn();
    const stop = startScreenViewQualityMonitor(qualityPeer(getStats), onReport);

    await vi.advanceTimersByTimeAsync(2_000);
    stop();
    resolve?.(new Map() as unknown as RTCStatsReport);
    await Promise.resolve();
    await vi.advanceTimersByTimeAsync(5_000);

    expect(onReport).not.toHaveBeenCalled();
    expect(getStats).toHaveBeenCalledTimes(1);
  });

  it("samples only while the screen peer is connected", async () => {
    vi.useFakeTimers();
    const report = new Map() as unknown as RTCStatsReport;
    const peer = qualityPeer(vi.fn().mockResolvedValue(report), "connecting");
    const onReport = vi.fn();
    const stop = startScreenViewQualityMonitor(peer, onReport);
    await vi.advanceTimersByTimeAsync(6_000);
    expect(peer.getStats).not.toHaveBeenCalled();

    peer.connectionState = "connected";
    peer.dispatchEvent(new Event("connectionstatechange"));
    await vi.advanceTimersByTimeAsync(2_000);
    expect(onReport).toHaveBeenCalledExactlyOnceWith(report);
    peer.connectionState = "disconnected";
    peer.dispatchEvent(new Event("connectionstatechange"));
    await vi.advanceTimersByTimeAsync(6_000);
    expect(peer.getStats).toHaveBeenCalledOnce();
    stop();
  });

  it("discards a sample started before reconnection and keeps requests serial", async () => {
    vi.useFakeTimers();
    let resolveOld!: (report: RTCStatsReport) => void;
    const old = new Promise<RTCStatsReport>((resolve) => {
      resolveOld = resolve;
    });
    const report = new Map() as unknown as RTCStatsReport;
    const getStats = vi.fn().mockReturnValueOnce(old).mockResolvedValue(report);
    const peer = qualityPeer(getStats);
    const onReport = vi.fn();
    const stop = startScreenViewQualityMonitor(peer, onReport);
    await vi.advanceTimersByTimeAsync(2_000);
    peer.connectionState = "disconnected";
    peer.dispatchEvent(new Event("connectionstatechange"));
    peer.connectionState = "connected";
    peer.dispatchEvent(new Event("connectionstatechange"));
    await vi.advanceTimersByTimeAsync(4_000);
    expect(getStats).toHaveBeenCalledOnce();

    resolveOld(new Map() as unknown as RTCStatsReport);
    await old;
    expect(onReport).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(onReport).toHaveBeenCalledExactlyOnceWith(report);
    stop();
  });
});
