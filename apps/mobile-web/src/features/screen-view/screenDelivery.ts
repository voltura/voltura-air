import type { ScreenViewQualitySample } from "./screenViewQuality";

// Keep the visible player and sound on the original peer during a route change.
// The signed replacement owns the only channel allowed to confirm this handshake.
export function prepareReplacementPicture(
  peer: RTCPeerConnection,
  stream: MediaStream,
  channel: RTCDataChannel,
  signal: AbortSignal,
  confirmed: () => void,
) {
  const preview = document.createElement("video");
  preview.muted = true;
  preview.playsInline = true;
  preview.srcObject = stream;
  void preview.play().catch(() => undefined);
  let sent = false;
  let timer: number | undefined;
  const close = () => {
    window.clearTimeout(timer);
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
  const inspect = async () => {
    if (signal.aborted || sent) {
      return;
    }
    if (
      channel.readyState === "open" &&
      peer.connectionState === "connected" &&
      stream.getVideoTracks().some((track) => track.readyState === "live" && !track.muted)
    ) {
      try {
        const stats = await peer.getStats();
        let decoded = false;
        stats.forEach((row: unknown) => {
          if (!row || typeof row !== "object") {
            return;
          }
          const sample = row as Record<string, unknown>;
          if (
            sample.type === "inbound-rtp" &&
            (sample.kind ?? sample.mediaType) === "video" &&
            Number(sample.framesDecoded) > 0 &&
            Number(sample.frameWidth) > 0 &&
            Number(sample.frameHeight) > 0
          ) {
            decoded = true;
          }
        });
        if (
          decoded &&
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
    if (!signal.aborted) {
      timer = window.setTimeout(() => void inspect(), 200);
    }
  };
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
  let complete = false;
  function cancel() {
    if (callback !== undefined) {
      video.cancelVideoFrameCallback?.(callback);
    }
    callback = undefined;
    signal.removeEventListener("abort", cancel);
    complete = true;
  }
  function record(kind: "presented" | "decoded", number: number, width: number, height: number) {
    if (
      complete ||
      signal.aborted ||
      video.srcObject !== stream ||
      !stream.getVideoTracks().some((track) => track.readyState !== "ended")
    ) {
      return;
    }
    if (!(width > 0 && height > 0 && number > 0)) {
      return;
    }
    if (baseline === undefined) {
      baseline = number;
      first(kind);
    } else if (number > baseline) {
      cancel();
      advancing();
    }
  }
  const presented = (_time: number, metadata: VideoFrameCallbackMetadata) => {
    callback = undefined;
    record("presented", metadata.presentedFrames, metadata.width, metadata.height);
    if (!complete && !signal.aborted && video.srcObject === stream) {
      callback = video.requestVideoFrameCallback(presented);
    }
  };
  if (!signal.aborted) {
    signal.addEventListener("abort", cancel, { once: true });
    if (typeof video.requestVideoFrameCallback === "function") {
      callback = video.requestVideoFrameCallback(presented);
    }
  }
  return (frames: number, width: number, height: number) => {
    if (typeof video.requestVideoFrameCallback !== "function") {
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
