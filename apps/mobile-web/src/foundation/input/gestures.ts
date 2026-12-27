import type {
  PointerButtonMessage,
  PointerMoveMessage,
  PointerWheelMessage,
  PointerZoomMessage,
} from "../protocol/messages";

export interface TouchPoint {
  id: number;
  x: number;
  y: number;
}

export type GestureOutput =
  | PointerMoveMessage
  | PointerWheelMessage
  | PointerZoomMessage
  | PointerButtonMessage;

export interface TrackpadSettings {
  verticalScroll: boolean;
  horizontalScroll: boolean;
  scrollDirection: "normal" | "inverted";
  pointerSpeed: number;
  gyroSensitivity: number;
  pointerSmoothing: boolean;
  pointerAcceleration: boolean;
  scrollAcceleration: boolean;
  tapToClick: boolean;
  zoomGestures: boolean;
  showVolumeControl: boolean;
  enableSplitMode: boolean;
  splitTrackpadPlacement: "left" | "right";
  splitShowStatusRow: boolean;
  hapticFeedback: boolean;
  leftHandedButtons: boolean;
  largeClickButtons: boolean;
}

type Mode = "idle" | "pointer" | "twoFinger" | "cancelled";
export type TwoFingerMode = "scroll" | "zoom";

const tapMs = 260;
const longPressMs = 620;
const tapDistance = 10;
const scrollTapDistance = 12;
const pointerSensitivity = 1.35;
const wheelSensitivity = 1.1;
const zoomDistanceThreshold = 3;
const pointerSmoothingWeight = 0.35;

export const defaultTrackpadSettings: TrackpadSettings = {
  verticalScroll: true,
  horizontalScroll: true,
  scrollDirection: "normal",
  pointerSpeed: 100,
  gyroSensitivity: 100,
  pointerSmoothing: false,
  pointerAcceleration: false,
  scrollAcceleration: false,
  tapToClick: true,
  zoomGestures: false,
  showVolumeControl: true,
  enableSplitMode: false,
  splitTrackpadPlacement: "right",
  splitShowStatusRow: true,
  hapticFeedback: false,
  leftHandedButtons: false,
  largeClickButtons: false,
};

export function normalizeTrackpadSettings(value: unknown): TrackpadSettings {
  const candidate =
    typeof value === "object" && value !== null
      ? (value as Partial<Record<keyof TrackpadSettings, unknown>>)
      : {};
  return {
    verticalScroll:
      typeof candidate.verticalScroll === "boolean"
        ? candidate.verticalScroll
        : defaultTrackpadSettings.verticalScroll,
    horizontalScroll:
      typeof candidate.horizontalScroll === "boolean"
        ? candidate.horizontalScroll
        : defaultTrackpadSettings.horizontalScroll,
    scrollDirection: candidate.scrollDirection === "inverted" ? "inverted" : "normal",
    pointerSpeed:
      typeof candidate.pointerSpeed === "number" && Number.isFinite(candidate.pointerSpeed)
        ? Math.max(10, Math.min(100, candidate.pointerSpeed))
        : defaultTrackpadSettings.pointerSpeed,
    gyroSensitivity:
      typeof candidate.gyroSensitivity === "number" && Number.isFinite(candidate.gyroSensitivity)
        ? Math.max(25, Math.min(200, Math.round(candidate.gyroSensitivity / 5) * 5))
        : defaultTrackpadSettings.gyroSensitivity,
    pointerSmoothing:
      typeof candidate.pointerSmoothing === "boolean"
        ? candidate.pointerSmoothing
        : defaultTrackpadSettings.pointerSmoothing,
    pointerAcceleration:
      typeof candidate.pointerAcceleration === "boolean"
        ? candidate.pointerAcceleration
        : defaultTrackpadSettings.pointerAcceleration,
    scrollAcceleration:
      typeof candidate.scrollAcceleration === "boolean"
        ? candidate.scrollAcceleration
        : defaultTrackpadSettings.scrollAcceleration,
    tapToClick:
      typeof candidate.tapToClick === "boolean"
        ? candidate.tapToClick
        : defaultTrackpadSettings.tapToClick,
    zoomGestures:
      typeof candidate.zoomGestures === "boolean"
        ? candidate.zoomGestures
        : defaultTrackpadSettings.zoomGestures,
    showVolumeControl:
      typeof candidate.showVolumeControl === "boolean"
        ? candidate.showVolumeControl
        : defaultTrackpadSettings.showVolumeControl,
    enableSplitMode:
      typeof candidate.enableSplitMode === "boolean"
        ? candidate.enableSplitMode
        : defaultTrackpadSettings.enableSplitMode,
    splitTrackpadPlacement: candidate.splitTrackpadPlacement === "left" ? "left" : "right",
    splitShowStatusRow:
      typeof candidate.splitShowStatusRow === "boolean"
        ? candidate.splitShowStatusRow
        : defaultTrackpadSettings.splitShowStatusRow,
    hapticFeedback:
      typeof candidate.hapticFeedback === "boolean"
        ? candidate.hapticFeedback
        : defaultTrackpadSettings.hapticFeedback,
    leftHandedButtons:
      typeof candidate.leftHandedButtons === "boolean"
        ? candidate.leftHandedButtons
        : defaultTrackpadSettings.leftHandedButtons,
    largeClickButtons:
      typeof candidate.largeClickButtons === "boolean"
        ? candidate.largeClickButtons
        : defaultTrackpadSettings.largeClickButtons,
  };
}

export class GestureRecognizer {
  private mode: Mode = "idle";
  private startTime = 0;
  private startPoints: TouchPoint[] = [];
  private lastPoints: TouchPoint[] = [];
  private maxDistance = 0;
  private startSpan = 0;
  private maxTwoFingerSpanChange = 0;
  private twoFingerGestureActive = false;
  private smoothedPointerDelta: { dx: number; dy: number } | null = null;
  private zoomSpan = 0;

  start(points: TouchPoint[], time: number): void {
    const joiningDrag =
      this.mode === "pointer" &&
      points.length === 2 &&
      this.startPoints.some((start) =>
        points.some(
          (point) =>
            start.id === point.id &&
            (this.maxDistance > tapDistance ||
              distance(start, point) > tapDistance ||
              time - this.startTime > tapMs),
        ),
      );
    this.startTime = time;
    this.startPoints = clonePoints(points);
    this.lastPoints = clonePoints(points);
    this.maxDistance = 0;
    this.maxTwoFingerSpanChange = 0;
    this.twoFingerGestureActive = joiningDrag;
    this.smoothedPointerDelta = null;
    this.mode = points.length === 1 ? "pointer" : points.length === 2 ? "twoFinger" : "cancelled";
    this.startSpan = points.length === 2 ? span(points) : 0;
    this.zoomSpan = this.startSpan;
  }

  cancel(): void {
    this.mode = "idle";
    this.smoothedPointerDelta = null;
  }

  move(
    points: TouchPoint[],
    _time: number,
    settings: TrackpadSettings = defaultTrackpadSettings,
    twoFingerMode: TwoFingerMode = "scroll",
  ): GestureOutput[] {
    if (this.mode === "cancelled" || this.mode === "idle") {
      return [];
    }

    if (points.some((point) => !this.lastPoints.some((previous) => previous.id === point.id))) {
      this.mode = "cancelled";
      return [];
    }

    if (this.mode === "pointer") {
      if (points.length !== 1 || this.lastPoints.length !== 1) {
        this.mode = "cancelled";
        return [];
      }

      const current = points[0];
      const previous = this.lastPoints[0];
      if (!current || !previous) {
        this.mode = "cancelled";
        return [];
      }
      this.recordTravel(points);
      this.lastPoints = clonePoints(points);

      let dx = current.x - previous.x;
      let dy = current.y - previous.y;
      if (Math.abs(dx) < 0.01 && Math.abs(dy) < 0.01) {
        return [];
      }

      if (settings.pointerAcceleration) {
        const factor = accelerationFactor(Math.hypot(dx, dy), 28, 0.45);
        dx *= factor;
        dy *= factor;
      }

      if (settings.pointerSmoothing) {
        const smoothed = smoothDelta(dx, dy, this.smoothedPointerDelta);
        this.smoothedPointerDelta = smoothed;
        dx = smoothed.dx;
        dy = smoothed.dy;
      }

      return [
        {
          type: "pointer.move",
          dx: round(dx * pointerSensitivity * speedFactor(settings.pointerSpeed)),
          dy: round(dy * pointerSensitivity * speedFactor(settings.pointerSpeed)),
        },
      ];
    }

    if (this.mode === "twoFinger") {
      if (points.length !== 2 || this.lastPoints.length !== 2) {
        this.mode = "cancelled";
        return [];
      }

      const currentCenter = center(points);
      const previousCenter = center(this.lastPoints);
      const currentSpan = span(points);
      this.recordTravel(points, currentSpan);

      let dx = currentCenter.x - previousCenter.x;
      let dy = currentCenter.y - previousCenter.y;
      const spanDelta = currentSpan - this.zoomSpan;
      this.lastPoints = clonePoints(points);

      if (settings.zoomGestures && twoFingerMode === "zoom") {
        if (Math.abs(spanDelta) < zoomDistanceThreshold) {
          return [];
        }
        this.twoFingerGestureActive = true;
        this.zoomSpan = currentSpan;
        return [{ type: "pointer.zoom", direction: spanDelta > 0 ? "in" : "out" }];
      }

      this.zoomSpan = currentSpan;

      if (Math.abs(dx) < 0.01 && Math.abs(dy) < 0.01) {
        return [];
      }

      if (settings.scrollAcceleration) {
        const factor = accelerationFactor(Math.hypot(dx, dy), 32, 0.7);
        dx *= factor;
        dy *= factor;
      }

      const direction = settings.scrollDirection === "inverted" ? 1 : -1;
      const wheelDx = settings.horizontalScroll ? round(dx * wheelSensitivity * direction) : 0;
      const wheelDy = settings.verticalScroll ? round(dy * wheelSensitivity * direction) : 0;

      this.twoFingerGestureActive ||= wheelDx !== 0 || wheelDy !== 0;
      return wheelDx === 0 && wheelDy === 0
        ? []
        : [{ type: "pointer.wheel", dx: wheelDx, dy: wheelDy }];
    }

    return [];
  }

  end(
    time: number,
    settings: TrackpadSettings = defaultTrackpadSettings,
    releasedPoints: TouchPoint[] = [],
  ): GestureOutput[] {
    if (releasedPoints.length > 0 && (this.mode === "pointer" || this.mode === "twoFinger")) {
      if (
        !releasedPoints.some((released) =>
          this.lastPoints.some((point) => point.id === released.id),
        )
      ) {
        return [];
      }
      const finalPoints = this.lastPoints.map(
        (point) => releasedPoints.find((released) => released.id === point.id) ?? point,
      );
      this.recordTravel(finalPoints, finalPoints.length === 2 ? span(finalPoints) : undefined);
    }
    const duration = time - this.startTime;
    const mode = this.mode;
    const maxDistance = this.maxDistance;
    this.mode = "idle";

    if (
      settings.tapToClick &&
      mode === "pointer" &&
      duration <= tapMs &&
      maxDistance <= tapDistance
    ) {
      return [{ type: "pointer.button", button: "left", action: "click" }];
    }

    if (mode === "pointer" && duration >= longPressMs && maxDistance <= tapDistance) {
      return [{ type: "pointer.button", button: "right", action: "click" }];
    }

    if (
      mode === "twoFinger" &&
      !this.twoFingerGestureActive &&
      duration <= tapMs &&
      maxDistance <= scrollTapDistance &&
      this.maxTwoFingerSpanChange <= scrollTapDistance
    ) {
      return [{ type: "pointer.button", button: "right", action: "click" }];
    }

    return [];
  }

  private recordTravel(points: TouchPoint[], currentSpan?: number): void {
    for (const point of points) {
      const start = this.startPoints.find((candidate) => candidate.id === point.id);
      if (start) {
        this.maxDistance = Math.max(this.maxDistance, distance(point, start));
      }
    }
    if (currentSpan !== undefined) {
      this.maxTwoFingerSpanChange = Math.max(
        this.maxTwoFingerSpanChange,
        Math.abs(currentSpan - this.startSpan),
      );
    }
  }
}

export function touchesFromList(
  touches: ArrayLike<{ identifier: number; clientX: number; clientY: number }>,
): TouchPoint[] {
  return Array.from(touches, (touch) => ({
    id: touch.identifier,
    x: touch.clientX,
    y: touch.clientY,
  }));
}

function clonePoints(points: TouchPoint[]): TouchPoint[] {
  return points.map((point) => ({ ...point }));
}

function center(points: TouchPoint[]): TouchPoint {
  return {
    id: -1,
    x: points.reduce((sum, point) => sum + point.x, 0) / points.length,
    y: points.reduce((sum, point) => sum + point.y, 0) / points.length,
  };
}

function span(points: TouchPoint[]): number {
  return distance(points[0]!, points[1]!);
}

function distance(a: TouchPoint, b: TouchPoint): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function round(value: number): number {
  const rounded = Math.round(value * 100) / 100;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function speedFactor(pointerSpeed: number): number {
  return Math.max(10, Math.min(100, pointerSpeed)) / 100;
}

function accelerationFactor(
  distance: number,
  fullSpeedDistance: number,
  maximumBoost: number,
): number {
  return 1 + Math.min(distance / fullSpeedDistance, 1) * maximumBoost;
}

function smoothDelta(
  dx: number,
  dy: number,
  previous: { dx: number; dy: number } | null,
): { dx: number; dy: number } {
  if (!previous) {
    return { dx, dy };
  }

  return {
    dx: previous.dx * (1 - pointerSmoothingWeight) + dx * pointerSmoothingWeight,
    dy: previous.dy * (1 - pointerSmoothingWeight) + dy * pointerSmoothingWeight,
  };
}
