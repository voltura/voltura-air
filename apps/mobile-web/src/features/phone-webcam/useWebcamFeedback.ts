import { useCallback, useRef, useState } from "react";
import type { PhoneWebcamReceivedMessage } from "../../foundation/protocol/messages";
import { WebcamQuality, type VideoQuality } from "./webcamQuality";

const receiptLifetimeMs = 6_000;

export function useWebcamFeedback() {
  const [capture, setCapture] = useState<VideoQuality>({});
  const [encoded, setEncoded] = useState<VideoQuality>({});
  const [received, setReceived] = useState<PhoneWebcamReceivedMessage | null>(null);
  const latestEncoding = useRef<VideoQuality>({});
  const receivedTimer = useRef<number | undefined>(undefined);
  const auto = useRef(new WebcamQuality());
  const resetAuto = useCallback(() => {
    auto.current = new WebcamQuality();
  }, []);

  const updateEncoded = useCallback((next: VideoQuality) => {
    latestEncoding.current = next;
    setEncoded((current) =>
      current.width === next.width &&
      current.height === next.height &&
      current.fps === next.fps &&
      current.bitrateMbps === next.bitrateMbps
        ? current
        : next,
    );
  }, []);

  const clearReceived = useCallback(() => {
    window.clearTimeout(receivedTimer.current);
    setReceived(null);
    auto.current.resetEvidence();
  }, []);

  const noteReceived = useCallback(
    (value: PhoneWebcamReceivedMessage, freshEncoding: boolean) => {
      window.clearTimeout(receivedTimer.current);
      receivedTimer.current = window.setTimeout(clearReceived, receiptLifetimeMs);
      setReceived(value);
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
    resetAuto,
    auto,
  };
}
