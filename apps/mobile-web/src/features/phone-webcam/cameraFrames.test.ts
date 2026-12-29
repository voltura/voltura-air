import { afterEach, describe, expect, it, vi } from "vitest";
import { selectedCameraSettings, verifyCameraFrames, watchCameraPreview } from "./cameraFrames";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function stagedCamera(limit: 720 | 1080 = 1080) {
  const video = document.createElement("video");
  Object.defineProperty(video, "paused", { value: false });
  let next: VideoFrameRequestCallback | undefined;
  const cancel = vi.fn();
  Object.assign(video, {
    play: vi.fn().mockResolvedValue(undefined),
    requestVideoFrameCallback: (callback: VideoFrameRequestCallback) => {
      next = callback;
      return 1;
    },
    cancelVideoFrameCallback: cancel,
  });
  vi.spyOn(document, "createElement").mockReturnValueOnce(video);
  const track = Object.assign(new EventTarget(), {
    readyState: "live",
    muted: false,
    getSettings: () => ({ deviceId: "" }),
  });
  const stream = { getVideoTracks: () => [track] } as unknown as MediaStream;
  const abort = new AbortController();
  const verified = verifyCameraFrames(stream, "selected", abort.signal, limit);
  const show = (mediaTime: number, width = 1280) => {
    const callback = next;
    next = undefined;
    expect(callback).toBeDefined();
    callback?.(0, { mediaTime, width, height: 720 } as VideoFrameCallbackMetadata);
  };
  return { abort, stream, track, video, verified, show, cancel };
}

describe("private camera frame proof", () => {
  it("requires visible progress on a preview, with silent callbacks and no clocks", async () => {
    vi.useFakeTimers();
    let total = 10;
    let dropped = 1;
    const video = {
      paused: false,
      srcObject: {},
      requestVideoFrameCallback: () => 1,
      cancelVideoFrameCallback: vi.fn(),
      getVideoPlaybackQuality: () => ({ totalVideoFrames: total, droppedVideoFrames: dropped }),
    } as unknown as HTMLVideoElement;
    const stalled = vi.fn();
    const stop = watchCameraPreview(video, () => true, stalled);
    await vi.advanceTimersByTimeAsync(5000);
    total++;
    await vi.advanceTimersByTimeAsync(5000);
    expect(stalled).not.toHaveBeenCalled();
    total++;
    dropped++;
    await vi.advanceTimersByTimeAsync(5000);
    expect(stalled).toHaveBeenCalledOnce();
    video.srcObject = null;
    await vi.advanceTimersByTimeAsync(2500);
    expect(stalled).toHaveBeenCalledOnce();
    stop();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not mistake switching counter sources for advancement, and closes temporary frames", async () => {
    vi.useFakeTimers();
    const { video, verified } = stagedCamera();
    let decoded = 2;
    let timestamp = 20_000;
    const close = vi.fn();
    vi.stubGlobal(
      "VideoFrame",
      class {
        readonly timestamp = timestamp;
        close = close;
      },
    );
    Object.defineProperties(video, {
      readyState: { value: 4 },
      videoWidth: { value: 960 },
      videoHeight: { value: 540 },
      webkitDecodedFrameCount: { get: () => decoded },
    });
    try {
      await vi.advanceTimersByTimeAsync(200);
      decoded = 0;
      await vi.advanceTimersByTimeAsync(400);
      expect(video.srcObject).not.toBeNull();
      timestamp += 40_000;
      await vi.advanceTimersByTimeAsync(200);
      await expect(verified).resolves.toEqual({ deviceId: "" });
      expect(video.srcObject).toBeNull();
      expect(close).toHaveBeenCalledTimes(3);
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it.each(["missing", "silent", "throwing"])(
    "checks real frames if the browser frame callback is %s",
    async (mode) => {
      vi.useFakeTimers();
      const video = document.createElement("video");
      let totalVideoFrames = 1;
      Object.defineProperties(video, {
        paused: { value: false },
        readyState: { value: 4 },
        videoWidth: { value: 1280 },
        videoHeight: { value: 720 },
      });
      Object.assign(video, {
        play: vi.fn().mockResolvedValue(undefined),
        getVideoPlaybackQuality: () => ({ totalVideoFrames, droppedVideoFrames: totalVideoFrames }),
        requestVideoFrameCallback:
          mode === "missing"
            ? undefined
            : () => {
                if (mode === "throwing") {
                  throw new Error("unavailable");
                }
                return 1;
              },
        cancelVideoFrameCallback: vi.fn(),
      });
      vi.spyOn(document, "createElement").mockReturnValueOnce(video);
      const track = Object.assign(new EventTarget(), {
        readyState: "live",
        muted: false,
        getSettings: () => ({ deviceId: "front" }),
      });
      const stream = { getVideoTracks: () => [track] } as unknown as MediaStream;
      const abort = new AbortController();
      const done = vi.fn();
      const verified = verifyCameraFrames(stream, "front", abort.signal).then(done, done);
      try {
        for (let i = 1; i <= 20; i++) {
          video.currentTime = i / 10;
          await vi.advanceTimersByTimeAsync(100);
        }
        expect(done).not.toHaveBeenCalled();
        totalVideoFrames++;
        await vi.advanceTimersByTimeAsync(200);
        expect(done).toHaveBeenCalledExactlyOnceWith({ deviceId: "front" });
        expect(video.srcObject).toBeNull();
        expect(vi.getTimerCount()).toBe(0);
      } finally {
        abort.abort();
        await verified;
      }
    },
  );

  it("requires advancing media with visible dimensions, even without a reported device ID", async () => {
    const { verified, video, stream, show, track } = stagedCamera();
    expect(video.srcObject).toBe(stream);
    expect(video.muted && video.playsInline).toBe(true);
    show(0, 0);
    show(1);
    show(1);
    show(0.5);
    track.muted = true;
    show(2);
    track.muted = false;
    show(3);
    show(3.1);
    await expect(verified).resolves.toEqual({ deviceId: "" });
    expect(video.srcObject).toBeNull();
  });

  it.each(["hide", "ended", "identity"])("cleans up an interrupted proof on %s", async (cause) => {
    const { verified, video, show, track, cancel, abort } = stagedCamera();
    show(0);
    if (cause === "identity") {
      track.getSettings = () => ({ deviceId: "other" });
      show(0.1);
    } else if (cause === "ended") {
      track.dispatchEvent(new Event("ended"));
    } else {
      abort.abort();
    }
    await expect(verified).rejects.toThrow();
    if (cause !== "identity") {
      expect(cancel).toHaveBeenCalledOnce();
    }
    expect(video.srcObject).toBeNull();
  });
});

it("rejects oversize advancing frames even if the browser omits capture dimensions", async () => {
  const { verified, video, show } = stagedCamera(720);
  show(0, 1280);
  show(1, 1920);
  await expect(verified).rejects.toThrow(/quality limit/);
  expect(video.srcObject).toBeNull();
});
it.each([{ width: 1920 }, { height: 1920 }])(
  "rejects an oversize single reported dimension at the 720p cap %o",
  (settings) => {
    const track = { getSettings: () => settings } as unknown as MediaStreamTrack;
    expect(() => selectedCameraSettings(track, "selected", 720)).toThrow(/quality limit/);
  },
);
