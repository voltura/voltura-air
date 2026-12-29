import type { PhoneWebcamReceivedMessage } from "../../foundation/protocol/messages";

export type CameraLimit = 720 | 1080;
export interface VideoQuality {
  width?: number;
  height?: number;
  fps?: number;
  bitrateMbps?: number | undefined;
}

export function cameraConstraints(deviceId: string, limit: CameraLimit): MediaTrackConstraints {
  const width = limit === 720 ? 1280 : 1920;
  return {
    deviceId: { exact: deviceId },
    width: { ideal: width, max: width },
    height: { ideal: limit, max: limit },
    frameRate: { ideal: 30, max: 30 },
  };
}

function above720({ width, height }: VideoQuality) {
  return (
    width !== undefined &&
    height !== undefined &&
    (Math.max(width, height) > 1280 || Math.min(width, height) > 720)
  );
}

// Windows normally reports every two seconds. Transport uptime, an isolated
// keyframe or a burst of delayed reports cannot replenish the retry budget.
export class WebcamProgress {
  private last = -Infinity;
  private since = 0;
  private healthySince = Infinity;

  reset() {
    this.last = -Infinity;
    this.healthySince = Infinity;
  }

  recent(now: number) {
    return now >= this.last && now - this.last <= 3_500;
  }

  // Match the PC's two-second reporting cadence while its video is healthy.
  // Stay within the 2.5 s encoder freshness limit for Auto. One slow receipt
  // or a gap immediately brings back the normal one-second checks.
  shouldPoll(now: number, lastSample: number | undefined) {
    return (
      lastSample === undefined ||
      now - lastSample >= 1_500 ||
      now - this.last > 2_250 ||
      this.last - this.healthySince < 4_000
    );
  }

  received(now: number, fps: number) {
    if (fps < 20 || !this.recent(now)) {
      this.healthySince = Infinity;
    }
    if (fps >= 20) {
      this.healthySince = Math.min(now, this.healthySince);
    }
    return this.observe(now, fps >= 2, 15_000);
  }

  encoded(now: number, moving: boolean) {
    // Older hosts have no receipts. Insist on progress beyond the native
    // 18-second no-picture deadline before trusting sender evidence alone.
    return this.observe(now, moving, 20_000);
  }

  private observe(now: number, moving: boolean, required: number) {
    if (!moving) {
      this.reset();
      return false;
    }
    if (!this.recent(now)) {
      this.since = now;
    }
    this.last = now;
    return now - this.since >= required;
  }
}

// Keep the signed-in session and the host's bitrate controller intact. Only
// compare independently measured encoder and Windows cadence. A slow sensor
// alone, missing reports and a single burst of loss are insufficient evidence.
export class WebcamQuality {
  limit: CameraLimit = 1080;
  private lastObservation = -Infinity;
  private evidenceSince = 0;
  private cooldownUntil = 0;
  private probed = false;

  resetEvidence() {
    this.lastObservation = -Infinity;
  }

  changed(limit: CameraLimit, now: number) {
    this.limit = limit;
    this.cooldownUntil = now + (limit === 720 ? 30_000 : 10_000);
    this.resetEvidence();
  }

  observe(
    now: number,
    encoded: VideoQuality,
    received: PhoneWebcamReceivedMessage,
  ): CameraLimit | null {
    const recovering = this.limit === 720;
    const fps = encoded.fps;
    const cadence = received.fps;
    const sufficient =
      now >= this.cooldownUntil &&
      fps !== undefined &&
      fps >= 16 &&
      encoded.width === received.width &&
      encoded.height === received.height &&
      (recovering
        ? !this.probed &&
          !above720(encoded) &&
          !received.stalled &&
          cadence !== undefined &&
          cadence >= 16 &&
          cadence >= 0.85 * fps
        : above720(encoded) &&
          (received.stalled || (cadence !== undefined && cadence < 0.65 * fps)));
    if (!sufficient) {
      this.resetEvidence();
      return null;
    }

    if (now - this.lastObservation > 3_500) {
      this.evidenceSince = now;
    }
    this.lastObservation = now;
    if (now - this.evidenceSince < (recovering ? 8_000 : 6_000)) {
      return null;
    }

    // At most one recovery probe and no repeated failed capture attempts
    // until the user selects a different camera or starts another take.
    if (recovering) {
      this.probed = true;
    }
    this.cooldownUntil = Infinity;
    return recovering ? 1080 : 720;
  }
}
