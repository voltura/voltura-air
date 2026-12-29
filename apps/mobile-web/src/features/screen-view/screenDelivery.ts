import { createMediaStatsReader } from "../../foundation/webrtc/mediaStats";
import { currentScreenVideo, type ScreenViewQualitySample } from "./screenViewQuality";

function usableVideo(track: MediaStreamTrack) {
  return track.readyState === "live" && track.enabled !== false && !track.muted;
}

// Keep the visible player and sound on the original peer during a route change.
// The signed replacement owns the only channel allowed to confirm this handshake.
export function prepareReplacementPicture(
  peer: RTCPeerConnection,
  stream: MediaStream,
  channel: RTCDataChannel,
  signal: AbortSignal,
  confirmed: () => void,
) {
  if (signal.aborted) {
    return;
  }
  const preview = document.createElement("video");
  const readStats = createMediaStatsReader(signal);
  preview.muted = true;
  preview.playsInline = true;
  preview.srcObject = stream;
  void preview.play().catch(() => undefined);
  let sent = false;
  let arrivedDuringRead = false;
  let timer: number | undefined;
  const close = () => {
    window.clearTimeout(timer);
    preview.removeEventListener("loadeddata", checkFirstPicture);
    signal.removeEventListener("abort", close);
    channel.removeEventListener("message", receive);
    preview.srcObject = null;
  };
  const receive = (event: MessageEvent<unknown>) => {
    if (
      sent &&
      !signal.aborted &&
      event.data instanceof ArrayBuffer &&
      event.data.byteLength === 1 &&
      new Uint8Array(event.data)[0] === 9
    ) {
      event.stopImmediatePropagation();
      close();
      confirmed();
    }
  };
  const inspect = async (afterLoad = false) => {
    timer = undefined;
    if (signal.aborted || sent) {
      return;
    }
    const track = stream.getVideoTracks().find(usableVideo);
    if (channel.readyState === "open" && peer.connectionState === "connected" && track) {
      try {
        const stats = await readStats(() => peer.getStats(), 1000);
        const sample = stats && currentScreenVideo(stats, track.id);
        if (
          sample &&
          [sample.framesDecoded, sample.frameWidth, sample.frameHeight].every(
            (value) => Number.isFinite(value) && (value ?? 0) > 0,
          ) &&
          usableVideo(track) &&
          stream.getVideoTracks().includes(track) &&
          !signal.aborted &&
          channel.readyState === "open" &&
          peer.connectionState === "connected"
        ) {
          channel.send(new Uint8Array([8]));
          sent = true;
          return;
        }
      } catch {
        // A missing receiver report never authorizes switching the player.
      }
    }
    if (signal.aborted) {
      return;
    }
    if (arrivedDuringRead) {
      arrivedDuringRead = false;
      timer = window.setTimeout(() => void inspect(true), 0);
    } else {
      // The first read after loadeddata may still be a pre-decode snapshot.
      // Give it one early recheck, then return to the normal polling cadence.
      timer = window.setTimeout(() => void inspect(), afterLoad ? 60 : 200);
    }
  };
  // An arriving picture can bring the next poll forward. Only a fresh
  // decoder report on the current track can authorize the handshake.
  function checkFirstPicture() {
    if (timer === undefined) {
      arrivedDuringRead = true;
      return;
    }
    window.clearTimeout(timer);
    void inspect(true);
  }
  preview.addEventListener("loadeddata", checkFirstPicture, { once: true });
  signal.addEventListener("abort", close, { once: true });
  channel.addEventListener("message", receive);
  void inspect();
}

// The first presented picture and the next advancing frame are independent
// observations. A desktop can legitimately remain unchanged indefinitely.
export function observeScreenPictures(
  video: HTMLVideoElement,
  stream: MediaStream,
  signal: AbortSignal,
  first: (kind: "presented" | "decoded") => void,
  advancing: () => void,
) {
  let callback: number | undefined;
  let baseline: number | undefined;
  let canPresent = typeof video.requestVideoFrameCallback === "function";
  let firstRecorded = false;
  let complete = false;
  function cancel() {
    if (callback !== undefined) {
      try {
        video.cancelVideoFrameCallback?.(callback);
      } catch {
        // The lifetime check also retires a queued callback.
      }
    }
    callback = undefined;
    signal.removeEventListener("abort", cancel);
    complete = true;
  }
  function record(kind: "presented" | "decoded", number: number, width: number, height: number) {
    if (
      complete ||
      signal.aborted ||
      video.paused ||
      video.ended ||
      video.srcObject !== stream ||
      !stream.getVideoTracks().some(usableVideo)
    ) {
      return;
    }
    if (!(width > 0 && height > 0 && number > 0)) {
      return;
    }
    if (baseline === undefined) {
      baseline = number;
      if (!firstRecorded) {
        firstRecorded = true;
        first(kind);
      }
    } else if (number > baseline) {
      cancel();
      advancing();
    }
  }
  function requestPicture() {
    if (!canPresent) {
      return;
    }
    try {
      callback = video.requestVideoFrameCallback(presented);
    } catch {
      canPresent = false;
      baseline = undefined;
    }
  }
  function presented(_time: number, metadata: VideoFrameCallbackMetadata) {
    callback = undefined;
    record("presented", metadata.presentedFrames, metadata.width, metadata.height);
    if (!complete && !signal.aborted && video.srcObject === stream) {
      requestPicture();
    }
  }
  if (!signal.aborted) {
    signal.addEventListener("abort", cancel, { once: true });
    requestPicture();
  }
  return (frames: number, width: number, height: number) => {
    if (!canPresent) {
      record("decoded", frames, width, height);
    }
  };
}

// A single burst or an idle desktop must never cause a route change.
export function networkPressure(
  previous: ScreenViewQualitySample | null,
  current: ScreenViewQualitySample,
) {
  if (
    !previous ||
    previous.streamId !== current.streamId ||
    current.sampledAt - previous.sampledAt < 1000 ||
    current.sampledAt - previous.sampledAt > 5000
  ) {
    return false;
  }
  const lost = (current.packetsLost ?? NaN) - (previous.packetsLost ?? NaN);
  const decoded = (current.framesDecoded ?? NaN) - (previous.framesDecoded ?? NaN);
  const dropped = (current.framesDropped ?? NaN) - (previous.framesDropped ?? NaN);
  const freezes = (current.freezeCount ?? NaN) - (previous.freezeCount ?? NaN);
  return lost >= 4 && (freezes > 0 || (decoded >= 0 && dropped >= 3 && dropped >= decoded / 5));
}
