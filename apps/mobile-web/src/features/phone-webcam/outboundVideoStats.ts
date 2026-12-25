interface OutboundVideoStats {
  bytesSent: number;
  framesEncoded?: number;
  keyFramesEncoded?: number;
  frameWidth?: number;
  frameHeight?: number;
  framesPerSecond?: number;
  timestamp?: number;
}

export function validStat(value: unknown, minimum = 0): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= minimum;
}

export function readOutboundVideoReport(report: RTCStatsReport): OutboundVideoStats | null {
  let largest: Record<string, unknown> | undefined;
  let area = -1;
  let bytesSent = 0;
  let frames: number | undefined = 0;
  let keys: number | undefined = 0;
  for (const value of report.values()) {
    if (typeof value !== "object" || value === null) {
      continue;
    }
    const row = value as Record<string, unknown>;
    if (
      row.type !== "outbound-rtp" ||
      (row.kind ?? row.mediaType) !== "video" ||
      row.active === false ||
      !validStat(row.bytesSent)
    ) {
      continue;
    }
    bytesSent += row.bytesSent;
    frames =
      frames !== undefined && validStat(row.framesEncoded) ? frames + row.framesEncoded : undefined;
    keys =
      keys !== undefined && validStat(row.keyFramesEncoded)
        ? keys + row.keyFramesEncoded
        : undefined;
    const rowArea =
      validStat(row.frameWidth, 1) && validStat(row.frameHeight, 1)
        ? row.frameWidth * row.frameHeight
        : 0;
    if (rowArea > area) {
      largest = row;
      area = rowArea;
    }
  }
  if (!largest) {
    return null;
  }
  const { frameWidth, frameHeight, framesPerSecond, timestamp } = largest;
  return {
    bytesSent,
    ...(frames === undefined ? {} : { framesEncoded: frames }),
    ...(keys === undefined || frames === undefined || keys > frames
      ? {}
      : { keyFramesEncoded: keys }),
    ...(validStat(frameWidth, 1) ? { frameWidth } : {}),
    ...(validStat(frameHeight, 1) ? { frameHeight } : {}),
    ...(validStat(framesPerSecond) ? { framesPerSecond } : {}),
    ...(validStat(timestamp) ? { timestamp } : {}),
  };
}
