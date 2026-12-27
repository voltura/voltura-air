import { afterEach, describe, expect, it, vi } from "vitest";
import { selectedCameraSettings, verifyCameraFrames } from "./cameraFrames";

afterEach(() => vi.restoreAllMocks());

function stagedCamera(limit: 720 | 1080 = 1080) {
  const video = document.createElement("video");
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
