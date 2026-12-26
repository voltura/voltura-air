import { expect, it, vi } from "vitest";
import { observeScreenPictures, networkPressure } from "./screenDelivery";
import { MediaDiagnostics } from "../../foundation/diagnostics/mediaDiagnostics";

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
