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
      let previous: number | undefined;
      const advanced = (time: number, width: number, height: number) => {
        if (track.muted || !Number.isFinite(time) || time < 0 || !(width > 0 && height > 0)) {
          previous = undefined;
          return false;
        }
        if (exceedsCameraLimit(width, height, limit)) {
          reject(new Error("The browser exceeded the video quality limit."));
          return true;
        }
        if (previous !== undefined && time > previous) {
          resolve();
          return true;
        }
        previous = time;
        return false;
      };
      video.srcObject = stream;
      if (
        typeof video.requestVideoFrameCallback === "function" &&
        typeof video.cancelVideoFrameCallback === "function"
      ) {
        const check: VideoFrameRequestCallback = (_now, frame) => {
          callback = undefined;
          if (!advanced(frame.mediaTime, frame.width, frame.height) && !signal.aborted) {
            callback = video.requestVideoFrameCallback(check);
          }
        };
        callback = video.requestVideoFrameCallback(check);
      } else {
        const check = () => {
          if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) {
            advanced(video.currentTime, video.videoWidth, video.videoHeight);
          }
        };
        video.addEventListener("timeupdate", check, options);
        timer = window.setInterval(check, 80);
      }
      void video.play().catch(fail);
    });
    if (signal.aborted) {
      throw webRtcSetupAbortError(signal);
    }
    if (track.muted || track.readyState === "ended") {
      throw new Error("The camera paused.");
    }
    return selectedCameraSettings(track, deviceId, limit);
  } finally {
    listeners.abort();
    window.clearInterval(timer);
    if (callback !== undefined) {
      video.cancelVideoFrameCallback(callback);
    }
    video.srcObject = null;
  }
}

function isLive(track: MediaStreamTrack) {
  return track.readyState !== "ended";
}
