import { useCallback, useRef, useState } from "react";
import type { PhoneWebcamReceivedMessage } from "../../foundation/protocol/messages";
import { WebcamProgress, WebcamQuality, type VideoQuality } from "./webcamQuality";

const receiptLifetimeMs = 6_000;

export function useWebcamFeedback() {
  const [capture, setCapture] = useState<VideoQuality>({});
  const [encoded, setEncoded] = useState<VideoQuality>({});
  const [received, setReceived] = useState<PhoneWebcamReceivedMessage | null>(null);
  const latestEncoding = useRef<VideoQuality>({});
  const latestReceipt = useRef<PhoneWebcamReceivedMessage | null>(null);
  const measurementsVisible = useRef(true);
  const receivedTimer = useRef<number | undefined>(undefined);
  const progress = useRef(new WebcamProgress());
  const auto = useRef(new WebcamQuality());
  const resetAuto = useCallback(() => {
    auto.current = new WebcamQuality();
  }, []);

  // The expanded camera covers the readout. Continue measuring for Auto and
  // recovery, then restore both latest values with the controls in one render.
  const setMeasurementsVisible = (visible: boolean) => {
    measurementsVisible.current = visible;
    if (visible) {
      setEncoded(latestEncoding.current);
      setReceived(latestReceipt.current);
    }
  };

  const updateEncoded = useCallback((next: VideoQuality) => {
    const current = latestEncoding.current;
    latestEncoding.current = next;
    if (!measurementsVisible.current) {
      return;
    }
    if (
      current.width !== next.width ||
      current.height !== next.height ||
      current.fps !== next.fps ||
      current.bitrateMbps?.toFixed(2) !== next.bitrateMbps?.toFixed(2)
    ) {
      setEncoded(next);
    }
  }, []);

  const clearReceived = useCallback(() => {
    window.clearTimeout(receivedTimer.current);
    progress.current.reset();
    latestReceipt.current = null;
    setReceived(null);
    auto.current.resetEvidence();
  }, []);

  const noteReceived = useCallback(
    (value: PhoneWebcamReceivedMessage, freshEncoding: boolean) => {
      window.clearTimeout(receivedTimer.current);
      receivedTimer.current = window.setTimeout(clearReceived, receiptLifetimeMs);
      // Repeated reports still refresh the watchdog and feed Auto, but the
      // video workspace need only render a changed measurement.
      const current = latestReceipt.current;
      if (
        current?.operationId !== value.operationId ||
        current.width !== value.width ||
        current.height !== value.height ||
        current.fps !== value.fps ||
        current.stalled !== value.stalled
      ) {
        latestReceipt.current = value;
        if (measurementsVisible.current || Boolean(current?.stalled) !== value.stalled) {
          setReceived(value);
        }
      }
      if (!freshEncoding) {
        auto.current.resetEvidence();
        return null;
      }
      return auto.current.observe(performance.now(), latestEncoding.current, value);
    },
    [clearReceived],
  );

  return {
    capture,
    setCapture,
    encoded,
    updateEncoded,
    received,
    clearReceived,
    noteReceived,
    setMeasurementsVisible,
    progress,
    resetAuto,
    auto,
  };
}
