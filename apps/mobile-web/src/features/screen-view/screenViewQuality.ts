import { createMediaStatsReader } from "../../foundation/webrtc/mediaStats";

export interface ScreenViewQualitySample {
  streamId: string;
  sampledAt: number;
  bytesReceived?: number | undefined;
  framesDecoded?: number | undefined;
  framesDropped?: number | undefined;
  freezeCount?: number | undefined;
  packetsLost?: number | undefined;
}

export interface ScreenViewQualityResult {
  text: string;
  sample: ScreenViewQualitySample;
  feedback?: {
    width: number;
    height: number;
    framesPerSecond: number;
    framesDecoded: number;
    framesDropped: number;
    freezeCount: number;
    packetsLost: number;
  };
}

export function preferLowDelayVideo(
  receiver: Partial<Pick<RTCRtpReceiver, "jitterBufferTarget">> | undefined,
) {
  if (receiver && "jitterBufferTarget" in receiver) {
    try {
      receiver.jitterBufferTarget = 0;
    } catch {
      // Some engines expose the hint but reject changes. Keep normal playback.
    }
  }
}

export function startScreenViewQualityMonitor(
  peer: Pick<
    RTCPeerConnection,
    "connectionState" | "getStats" | "addEventListener" | "removeEventListener"
  >,
  onReport: (report: RTCStatsReport) => void,
  waitingForVideo?: () => boolean,
  onTimeout?: () => void,
): () => void {
  // A large first picture can still be in flight when the next few arrive.
  // Limit startup polling to two seconds, even if the browser lacks counters.
  let startupSamples = 8;
  const lifetime = new AbortController();
  const readStats = createMediaStatsReader(lifetime.signal);
  let sampling = false;
  let generation = 0;
  let timeout: number | undefined;
  const schedule = () => {
    if (
      lifetime.signal.aborted ||
      sampling ||
      timeout !== undefined ||
      peer.connectionState !== "connected"
    ) {
      return;
    }
    const starting = startupSamples > 0 && waitingForVideo?.();
    startupSamples = starting ? startupSamples - 1 : 0;
    timeout = window.setTimeout(
      async () => {
        timeout = undefined;
        sampling = true;
        const epoch = generation;
        try {
          const report = await readStats(() => peer.getStats());
          if (
            !lifetime.signal.aborted &&
            generation === epoch &&
            peer.connectionState === "connected"
          ) {
            if (report) {
              onReport(report);
            } else {
              onTimeout?.();
            }
          }
        } catch {
          // Browser statistics are optional display information.
        } finally {
          sampling = false;
          schedule();
        }
      },
      starting ? 250 : 2_000,
    );
  };
  const onConnectionStateChange = () => {
    generation += 1;
    window.clearTimeout(timeout);
    timeout = undefined;
    schedule();
  };
  peer.addEventListener("connectionstatechange", onConnectionStateChange);
  schedule();
  return () => {
    lifetime.abort();
    peer.removeEventListener("connectionstatechange", onConnectionStateChange);
    window.clearTimeout(timeout);
  };
}

// Old RTP rows may outlive a source switch. Prefer the receiver's current
// track and then the newest packet, independent of report iteration order.
export function currentScreenVideo(report: RTCStatsReport, trackId?: string) {
  type Inbound = RTCInboundRtpStreamStats & { mediaType?: string; active?: boolean };
  let inbound: Inbound | undefined;
  for (const candidate of report.values()) {
    const row = candidate as Inbound;
    if (
      row?.type !== "inbound-rtp" ||
      (row.kind ?? row.mediaType) !== "video" ||
      row.active === false ||
      (trackId && row.trackIdentifier && row.trackIdentifier !== trackId)
    ) {
      continue;
    }
    if (inbound) {
      const matched = Boolean(trackId) && row.trackIdentifier === trackId;
      const previousMatched = Boolean(trackId) && inbound.trackIdentifier === trackId;
      if (
        matched !== previousMatched
          ? !matched
          : (nonNegativeStat(row.lastPacketReceivedTimestamp) ?? 0) <=
            (nonNegativeStat(inbound.lastPacketReceivedTimestamp) ?? 0)
      ) {
        continue;
      }
    }
    inbound = row;
  }
  return inbound;
}

export function screenViewQualityFromStats(
  report: RTCStatsReport,
  video: HTMLVideoElement | null,
  previous: ScreenViewQualitySample | null,
  sampledAt: number,
  trackId?: string,
): ScreenViewQualityResult | null {
  const inbound = currentScreenVideo(report, trackId);
  if (!inbound) {
    return null;
  }
  const reportedWidth = nonNegativeStat(inbound.frameWidth);
  const reportedHeight = nonNegativeStat(inbound.frameHeight);
  const hasReportedDimensions =
    reportedWidth !== undefined &&
    reportedWidth > 0 &&
    reportedHeight !== undefined &&
    reportedHeight > 0;
  const width = hasReportedDimensions ? reportedWidth : (video?.videoWidth ?? 0);
  const height = hasReportedDimensions ? reportedHeight : (video?.videoHeight ?? 0);
  const fps = nonNegativeStat(inbound.framesPerSecond);
  const bytesReceived = nonNegativeStat(inbound.bytesReceived);
  const framesDecoded = nonNegativeStat(inbound.framesDecoded);
  const framesDropped = nonNegativeStat(inbound.framesDropped);
  const freezeCount = nonNegativeStat(inbound.freezeCount);
  const packetsLost = Number.isFinite(inbound.packetsLost) ? inbound.packetsLost : undefined;
  const baseline =
    previous?.streamId === inbound.id && sampledAt > previous.sampledAt ? previous : null;
  const bitrateMbps =
    baseline?.bytesReceived !== undefined &&
    bytesReceived !== undefined &&
    bytesReceived >= baseline.bytesReceived
      ? ((bytesReceived - baseline.bytesReceived) * 8) / (sampledAt - baseline.sampledAt) / 1000
      : undefined;
  const parts = [width > 0 && height > 0 ? `${width}×${height}` : ""];
  if (fps !== undefined) {
    parts.push(`${fps.toFixed(1)} fps`);
  }
  if (bitrateMbps !== undefined) {
    parts.push(`${bitrateMbps.toFixed(2)} Mbps`);
  }
  const text = parts.filter(Boolean).join(" · ");
  // Keep the first real packet count as a baseline before dimensions exist.
  if (!text && !((bytesReceived ?? 0) > 0 && framesDecoded === 0)) {
    return null;
  }
  const sample: ScreenViewQualitySample = {
    streamId: inbound.id,
    sampledAt,
    bytesReceived,
    framesDecoded,
    framesDropped,
    freezeCount,
    packetsLost,
  };
  const feedback = baseline
    ? {
        width: Math.min(16_384, Math.trunc(width)),
        height: Math.min(16_384, Math.trunc(height)),
        framesPerSecond: Math.min(240, fps ?? 0),
        framesDecoded: intervalDelta(framesDecoded, baseline.framesDecoded),
        framesDropped: intervalDelta(framesDropped, baseline.framesDropped),
        freezeCount: intervalDelta(freezeCount, baseline.freezeCount),
        packetsLost: intervalDelta(packetsLost, baseline.packetsLost),
      }
    : undefined;
  return feedback ? { text, sample, feedback } : { text, sample };
}

function nonNegativeStat(value: number | undefined): number | undefined {
  return value !== undefined && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function intervalDelta(current: number | undefined, previous: number | undefined): number {
  return current === undefined || previous === undefined
    ? 0
    : Math.max(0, Math.min(1_000_000, Math.trunc(current - previous)));
}
