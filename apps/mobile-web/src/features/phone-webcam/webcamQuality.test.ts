import { describe, expect, it } from "vitest";
import type { PhoneWebcamReceivedMessage } from "../../foundation/protocol/messages";
import { cameraConstraints, WebcamQuality } from "./webcamQuality";

const high = { width: 1080, height: 1920, fps: 30 };
const low = { width: 1280, height: 720, fps: 24 };
const slow = { ...high, fps: 8.5 };
function receipt(
  size = high,
  fps: number | null = 10,
  stalled = false,
): PhoneWebcamReceivedMessage {
  return {
    width: size.width,
    height: size.height,
    ...(fps === null ? {} : { fps }),
    stalled,
    operationId: "test",
    type: "phone.webcam.received",
  };
}

describe("Phone webcam quality", () => {
  it("requests only the selected camera, within the selected cap", () => {
    expect(cameraConstraints("camera", 720)).toEqual({
      deviceId: { exact: "camera" },
      width: { ideal: 1280, max: 1280 },
      height: { ideal: 720, max: 720 },
      frameRate: { ideal: 30, max: 30 },
    });
    expect(cameraConstraints("camera", 1080).width).toEqual({ ideal: 1920, max: 1920 });
  });

  it("requires contiguous independent evidence and never loops on a low-rate camera", () => {
    const quality = new WebcamQuality();
    for (let now = 0; now < 90_000; now += 2_000) {
      expect(quality.observe(now, slow, receipt(slow, 8.5))).toBeNull();
    }
    expect(quality.observe(90_000, high, receipt())).toBeNull();
    expect(quality.observe(92_000, high, receipt())).toBeNull();
    expect(quality.observe(94_000, high, receipt(low))).toBeNull();
    expect(quality.observe(96_000, high, receipt())).toBeNull();
    expect(quality.observe(105_000, high, receipt())).toBeNull();
    expect(quality.observe(107_000, high, receipt())).toBeNull();
    expect(quality.observe(109_000, high, receipt(high, null, true))).toBeNull();
    expect(quality.observe(111_000, high, receipt(high, null, true))).toBe(720);
    expect(quality.observe(115_000, high, receipt())).toBeNull();
  });

  it("cools down before a single recovery probe and falls back if it degrades", () => {
    const quality = new WebcamQuality();
    quality.changed(720, 0);
    for (let now = 0; now < 38_000; now += 2_000) {
      expect(quality.observe(now, low, receipt(low, 24))).toBeNull();
    }
    expect(quality.observe(38_000, low, receipt(low, 24))).toBe(1080);
    quality.changed(1080, 38_000);
    for (let now = 40_000; now < 54_000; now += 2_000) {
      expect(quality.observe(now, high, receipt())).toBeNull();
    }
    expect(quality.observe(54_000, high, receipt())).toBe(720);
    quality.changed(720, 54_000);
    for (let now = 56_000; now < 154_000; now += 2_000) {
      expect(quality.observe(now, low, receipt(low, 24))).toBeNull();
    }
  });
});
