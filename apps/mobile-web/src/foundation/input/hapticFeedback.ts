import type { TrackpadSettings } from "./gestures";

const clickVibrationDurationMs = 30;

export function supportsHapticFeedback(): boolean {
  try {
    return typeof navigator.vibrate === "function";
  } catch {
    return false;
  }
}

export function triggerHapticFeedback(settings: TrackpadSettings): boolean {
  return settings.hapticFeedback && tryVibrate(clickVibrationDurationMs);
}

export function tryVibrate(pattern: number | number[]): boolean {
  try {
    return navigator.vibrate?.(pattern) ?? false;
  } catch {
    return false;
  }
}
