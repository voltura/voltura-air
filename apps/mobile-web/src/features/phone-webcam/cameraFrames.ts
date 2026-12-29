import { webRtcSetupAbortError } from "../../foundation/webrtc/peerSetup";
import type { CameraLimit } from "./webcamQuality";

function exceedsCameraLimit(
  width: number | undefined,
  height: number | undefined,
  limit: CameraLimit,
) {
  const longSide = limit === 720 ? 1280 : 1920;
  const w = width ?? 0,
    h = height ?? 0;
  return w > longSide || h > longSide || (w > limit && h > limit);
}

export function selectedCameraSettings(
  track: MediaStreamTrack,
  deviceId: string,
  limit: CameraLimit,
) {
  const settings = track.getSettings();
  if (settings.deviceId?.trim() && settings.deviceId !== deviceId) {
    throw new Error("The browser opened a different camera.");
  }
  const { width, height } = settings;
  if (exceedsCameraLimit(width, height, limit)) {
    throw new Error("The browser exceeded the video quality limit.");
  }
  return settings;
}

// A MediaStream playback clock can keep ticking on one frozen picture. A
// detached handoff can legitimately drop every frame before presentation.
function frameCount(video: HTMLVideoElement, visible: boolean) {
  const count = (total: number, dropped = 0) => (visible ? Math.max(0, total - dropped) : total);
  try {
    const quality = video.getVideoPlaybackQuality?.();
    if (quality?.totalVideoFrames > 0) {
      return {
        kind: "quality",
        value: count(quality.totalVideoFrames, quality.droppedVideoFrames),
      } as const;
    }
  } catch {
    // Some browsers expose counters only for file playback.
  }
  const legacy = video as HTMLVideoElement & {
    webkitDecodedFrameCount?: number;
    webkitDroppedFrameCount?: number;
  };
  try {
    const decoded = legacy.webkitDecodedFrameCount;
    if (decoded && decoded > 0) {
      return { kind: "legacy", value: count(decoded, legacy.webkitDroppedFrameCount) } as const;
    }
  } catch {
    // Restricted counters may still allow the current frame timestamp.
  }
  if (typeof VideoFrame === "undefined" || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) {
    return undefined;
  }
  try {
    const frame = new VideoFrame(video);
    try {
      return { kind: "timestamp", value: frame.timestamp } as const;
    } finally {
      frame.close();
    }
  } catch {
    return undefined;
  }
}

function cancelFrame(video: HTMLVideoElement, id: number | undefined) {
  if (id === undefined) {
    return;
  }
  try {
    video.cancelVideoFrameCallback?.(id);
  } catch {
    // The owner also invalidates callbacks before releasing the player.
  }
}

// Keep this sparse. Neither the local player nor optional browser counters
// establish whether an active call is reaching Windows.
export function watchCameraPreview(
  video: HTMLVideoElement,
  active: () => boolean,
  stalled: () => void,
) {
  let cancelProbe: (() => void) | undefined;
  const timer = window.setInterval(() => {
    cancelProbe?.();
    if (!active()) {
      return;
    }
    const source = video.srcObject;
    const before = frameCount(video, true);
    let callback: number | undefined;
    let done = false;
    const deadline = window.setTimeout(() => {
      cancel();
      if (video.srcObject !== source || !active()) {
        return;
      }
      const after = frameCount(video, true);
      // Counters can become available mid-stream. Never compare a timestamp
      // in microseconds with a frame index.
      const comparable = before && after && before.kind === after.kind;
      if (comparable && after.value > before.value && !video.paused) {
        return;
      }
      if (callback !== undefined || comparable || video.paused || video.ended) {
        stalled();
      }
    }, 2500);
    const cancel = () => {
      done = true;
      window.clearTimeout(deadline);
      cancelFrame(video, callback);
      cancelProbe = undefined;
    };
    cancelProbe = cancel;
    try {
      callback = video.requestVideoFrameCallback?.(() => {
        if (done || video.paused || video.srcObject !== source) {
          return;
        }
        callback = undefined;
        cancel();
      });
    } catch {
      // Check the visible counters at the deadline.
    }
  }, 5000);
  return () => {
    window.clearInterval(timer);
    cancelProbe?.();
  };
}

// The capture owner supplies the same deadline for opening and proving the
// stream. This detached, muted element exists only during a handoff.
export async function verifyCameraFrames(
  stream: MediaStream,
  deviceId: string,
  signal: AbortSignal,
  limit: CameraLimit = 1080,
) {
  const track = stream.getVideoTracks()[0];
  if (!track || !isLive(track)) {
    throw new Error("The camera stopped.");
  }
  selectedCameraSettings(track, deviceId, limit);
  if (signal.aborted) {
    throw webRtcSetupAbortError(signal);
  }

  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  const listeners = new AbortController();
  let callback: number | undefined;
  let timer: number | undefined;
  try {
    await new Promise<void>((resolve, reject) => {
      const fail = () => reject(new Error("The camera stopped before sending video."));
      const options = { signal: listeners.signal };
      signal.addEventListener("abort", () => reject(webRtcSetupAbortError(signal)), options);
      track.addEventListener("ended", fail, options);
      video.addEventListener("error", fail, options);
      type Counter = NonNullable<ReturnType<typeof frameCount>>["kind"] | "presented" | "mediaTime";
      const previous: Partial<Record<Counter, number>> = {};
      const advanced = (
        kind: keyof typeof previous,
        value: number,
        width: number,
        height: number,
      ) => {
        if (
          track.muted ||
          track.enabled === false ||
          video.paused ||
          video.ended ||
          !Number.isFinite(value) ||
          value < 0 ||
          !(width > 0 && height > 0)
        ) {
          delete previous[kind];
          return false;
        }
        if (exceedsCameraLimit(width, height, limit)) {
          reject(new Error("The browser exceeded the video quality limit."));
          return true;
        }
        const baseline = previous[kind];
        if (baseline !== undefined && value > baseline) {
          resolve();
          return true;
        }
        previous[kind] = value;
        return false;
      };
      video.srcObject = stream;
      const request = () => {
        try {
          callback = video.requestVideoFrameCallback?.((_now, frame) => {
            if (listeners.signal.aborted || signal.aborted) {
              return;
            }
            callback = undefined;
            if (
              !advanced(
                frame.presentedFrames === undefined ? "mediaTime" : "presented",
                frame.presentedFrames ?? frame.mediaTime,
                frame.width,
                frame.height,
              )
            ) {
              request();
            }
          });
        } catch {
          // A browser can expose the callback but refuse this particular stream.
        }
      };
      request();
      const check = () => {
        if (video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) {
          return;
        }
        const count = frameCount(video, false);
        if (count) {
          advanced(count.kind, count.value, video.videoWidth, video.videoHeight);
        }
      };
      video.addEventListener("timeupdate", check, options);
      timer = window.setInterval(check, callback === undefined ? 80 : 200);
      void video.play().catch(fail);
    });
    if (signal.aborted) {
      throw webRtcSetupAbortError(signal);
    }
    if (track.muted || track.enabled === false || track.readyState === "ended") {
      throw new Error("The camera paused.");
    }
    return selectedCameraSettings(track, deviceId, limit);
  } finally {
    listeners.abort();
    window.clearInterval(timer);
    cancelFrame(video, callback);
    video.srcObject = null;
  }
}

function isLive(track: MediaStreamTrack) {
  return track.readyState !== "ended";
}
