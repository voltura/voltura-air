import { afterEach, expect, it, vi } from "vitest";
import {
  observeScreenPictures,
  networkPressure,
  prepareReplacementPicture,
} from "./screenDelivery";
import { MediaDiagnostics } from "../../foundation/diagnostics/mediaDiagnostics";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it.each([
  { pending: false, cached: false },
  { pending: true, cached: false },
  { pending: false, cached: true },
  { pending: true, cached: true },
])(
  "checks a loaded picture promptly without overlapping reads (pending $pending, cached $cached)",
  async ({ pending, cached }) => {
    vi.useFakeTimers();
    const preview = document.createElement("video");
    vi.spyOn(preview, "play").mockResolvedValue();
    vi.spyOn(document, "createElement").mockReturnValueOnce(preview);
    const track = { id: "current", readyState: "live", muted: false, enabled: true };
    const stream = { getVideoTracks: () => [track] } as unknown as MediaStream;
    const sample = {
      type: "inbound-rtp",
      kind: "video",
      frameWidth: 1920,
      frameHeight: 1080,
      framesDecoded: 1,
      trackIdentifier: "current",
    };
    const first = Promise.withResolvers<Map<string, unknown>>();
    const getStats = vi
      .fn()
      .mockReturnValueOnce(first.promise)
      .mockResolvedValue(new Map([["video", sample]]));
    if (cached) {
      getStats.mockResolvedValueOnce(new Map());
    }
    const peer = { connectionState: "connected", getStats } as unknown as RTCPeerConnection;
    const send = vi.fn();
    const channel = Object.assign(new EventTarget(), {
      readyState: "open",
      send,
    }) as unknown as RTCDataChannel;
    const lifetime = new AbortController();
    const confirmed = vi.fn();
    prepareReplacementPicture(peer, stream, channel, lifetime.signal, confirmed);
    if (!pending) {
      first.resolve(new Map());
    }
    await vi.advanceTimersByTimeAsync(35);
    preview.dispatchEvent(new Event("loadeddata"));
    if (pending) {
      expect(getStats).toHaveBeenCalledOnce();
      first.resolve(new Map());
    }
    await vi.advanceTimersByTimeAsync(1);
    expect(getStats).toHaveBeenCalledTimes(2);
    if (cached) {
      expect(send).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(80);
      expect(getStats).toHaveBeenCalledTimes(3);
    }
    expect(send).toHaveBeenCalledExactlyOnceWith(new Uint8Array([8]));
    expect(confirmed).not.toHaveBeenCalled();
    channel.dispatchEvent(new MessageEvent("message", { data: new Uint8Array([9]).buffer }));
    expect(confirmed).toHaveBeenCalledOnce();
    expect(preview.srcObject).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  },
);

it("retries a hung handoff and never promotes a retired or newly muted track", async () => {
  vi.useFakeTimers();
  const preview = document.createElement("video");
  vi.spyOn(preview, "play").mockResolvedValue();
  vi.spyOn(document, "createElement").mockReturnValueOnce(preview);
  const track = { id: "current", readyState: "live", muted: false, enabled: true };
  const stream = { getVideoTracks: () => [track] } as unknown as MediaStream;
  const stats = (trackIdentifier: string, framesDecoded: unknown = 2) =>
    new Map([
      [
        "video",
        {
          type: "inbound-rtp",
          kind: "video",
          frameWidth: 1920,
          frameHeight: 1080,
          framesDecoded,
          trackIdentifier,
        },
      ],
    ]);
  const getStats = vi
    .fn()
    .mockReturnValueOnce(new Promise(() => undefined))
    .mockResolvedValueOnce(stats("retired"))
    .mockResolvedValueOnce(stats("current", Infinity))
    .mockImplementationOnce(() => {
      track.muted = true;
      return Promise.resolve(stats("current"));
    })
    .mockResolvedValue(stats("current"));
  const peer = { connectionState: "connected", getStats } as unknown as RTCPeerConnection;
  const send = vi.fn();
  const channel = Object.assign(new EventTarget(), {
    readyState: "open",
    send,
  }) as unknown as RTCDataChannel;
  const lifetime = new AbortController();
  const confirmed = vi.fn();
  prepareReplacementPicture(peer, stream, channel, lifetime.signal, confirmed);
  await vi.advanceTimersByTimeAsync(2000);
  expect(getStats).toHaveBeenCalledTimes(4);
  expect(send).not.toHaveBeenCalled();
  track.muted = false;
  await vi.advanceTimersByTimeAsync(200);
  expect(send).toHaveBeenCalledExactlyOnceWith(new Uint8Array([8]));
  lifetime.abort();
  channel.dispatchEvent(new MessageEvent("message", { data: new Uint8Array([9]).buffer }));
  expect(confirmed).not.toHaveBeenCalled();
  expect(preview.srcObject).toBeNull();
  expect(vi.getTimerCount()).toBe(0);
});

it("reports one real presented picture then progression and ignores callbacks from retired operations", () => {
  const callbacks: VideoFrameRequestCallback[] = [];
  const stream = { getVideoTracks: () => [{ readyState: "live" }] } as unknown as MediaStream;
  const video = {
    srcObject: stream,
    requestVideoFrameCallback: (callback: VideoFrameRequestCallback) => callbacks.push(callback),
    cancelVideoFrameCallback: vi.fn(),
  } as unknown as HTMLVideoElement;
  const first = vi.fn(),
    progress = vi.fn();
  const controller = new AbortController();
  const decode = observeScreenPictures(video, stream, controller.signal, first, progress);
  const frame = (presentedFrames: number, width = 1280) =>
    callbacks.shift()!(0, { width, height: 720, presentedFrames } as VideoFrameCallbackMetadata);
  decode(2, 1280, 720);
  frame(1, 0);
  expect(first).not.toHaveBeenCalled();
  frame(2);
  frame(2);
  expect(progress).not.toHaveBeenCalled();
  frame(3);
  expect(first).toHaveBeenCalledExactlyOnceWith("presented");
  expect(progress).toHaveBeenCalledOnce();
  expect(callbacks).toHaveLength(0);
  observeScreenPictures(video, stream, controller.signal, first, progress);
  controller.abort();
  frame(6);
  expect(first).toHaveBeenCalledOnce();
});

it("keeps the first presentation when further frame callbacks fail and ignores paused decode", () => {
  const stream = { getVideoTracks: () => [{ readyState: "live" }] } as unknown as MediaStream;
  const request = vi
    .fn<(callback: VideoFrameRequestCallback) => number>()
    .mockReturnValueOnce(1)
    .mockImplementation(() => {
      throw new Error("Unavailable");
    });
  const player = { srcObject: stream, paused: false, requestVideoFrameCallback: request };
  const first = vi.fn();
  const progress = vi.fn();
  const decode = observeScreenPictures(
    player as unknown as HTMLVideoElement,
    stream,
    new AbortController().signal,
    first,
    progress,
  );
  request.mock.calls[0]![0](0, {
    presentedFrames: 1,
    width: 1280,
    height: 720,
  } as VideoFrameCallbackMetadata);
  player.paused = true;
  decode(2, 1280, 720);
  player.paused = false;
  decode(3, 1280, 720);
  expect(progress).not.toHaveBeenCalled();
  decode(4, 1280, 720);
  expect(first).toHaveBeenCalledExactlyOnceWith("presented");
  expect(progress).toHaveBeenCalledOnce();
});

it("requires non-zero decoded dimensions and monotonic progression without presentation callbacks", () => {
  const stream = { getVideoTracks: () => [{ readyState: "live" }] } as unknown as MediaStream;
  const video = { srcObject: stream } as HTMLVideoElement;
  const first = vi.fn(),
    progressing = vi.fn();
  const decode = observeScreenPictures(
    video,
    stream,
    new AbortController().signal,
    first,
    progressing,
  );
  decode(0, 1280, 720);
  decode(2, 0, 0);
  expect(first).not.toHaveBeenCalled();
  decode(3, 1280, 720);
  decode(3, 1280, 720);
  expect(first).toHaveBeenCalledExactlyOnceWith("decoded");
  expect(progressing).not.toHaveBeenCalled();
  decode(5, 1280, 720);
  expect(progressing).toHaveBeenCalledOnce();
});

it("ignores idle desks and counter resets and accounts for unknown time separately", () => {
  const base = {
    streamId: "fixture",
    sampledAt: 1,
    framesDropped: 0,
    freezeCount: 0,
    packetsLost: 0,
    framesDecoded: 1,
  };
  const next = { ...base, sampledAt: 2001, packetsLost: 8 };
  expect(networkPressure(base, next)).toBe(false);
  expect(networkPressure(base, { ...next, freezeCount: 1 })).toBe(true);
  expect(networkPressure(base, { ...next, streamId: "new", freezeCount: 1 })).toBe(false);
  const stats = new MediaDiagnostics();
  stats.begin("start");
  stats.begin("renewal");
  stats.begin("retry");
  stats.sample("direct", 1000);
  stats.sample("relay", 3000);
  stats.stop(10_000);
  stats.picture(222.2);
  stats.progressing(333.3);
  expect(stats.summary()).toContain("2.0 s direct · 5.0 s TURN · 2.0 s unknown");
  expect(stats.summary()).toContain("last in 222 ms");
  expect(stats.summary()).not.toContain("fixture");
});
