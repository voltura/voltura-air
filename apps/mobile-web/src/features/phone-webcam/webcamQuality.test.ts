import { describe, expect, it } from "vitest";
import type { PhoneWebcamReceivedMessage } from "../../foundation/protocol/messages";
import { cameraConstraints, WebcamProgress, WebcamQuality } from "./webcamQuality";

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

describe("Phone webcam recovery", () => {
  it("only credits a sustained run of moving video and expires evidence across long gaps", () => {
    const progress = new WebcamProgress();
    for (let now = 0; now <= 14_000; now += 2_000) {
      expect(progress.received(now, 30)).toBe(false);
    }
    expect(progress.recent(17_501)).toBe(false);
    expect(progress.received(18_000, 30)).toBe(false);
    expect(progress.received(20_000, 0.5)).toBe(false);
    expect(progress.recent(20_000)).toBe(false);
    for (let now = 22_000; now <= 36_000; now += 2_000) {
      expect(progress.received(now, 30)).toBe(false);
    }
    expect(progress.received(38_000, 30)).toBe(true);
    progress.reset();
    expect(progress.recent(38_000)).toBe(false);
  });

  it("requires encoder progress beyond Windows' idle timeout with a legacy PC", () => {
    const progress = new WebcamProgress();
    for (let now = 0; now <= 19_000; now += 1_000) {
      expect(progress.encoded(now, true)).toBe(false);
    }
    expect(progress.encoded(20_000, true)).toBe(true);
  });

  it("only skips alternate polls with fresh, sustained high-cadence Windows video", () => {
    const progress = new WebcamProgress();
    expect(progress.shouldPoll(1_000, 0)).toBe(true);
    progress.received(2_000, 30);
    progress.received(4_000, 30);
    expect(progress.shouldPoll(5_000, 4_000)).toBe(true);
    progress.received(6_000, 29);
    expect(progress.shouldPoll(7_000, undefined)).toBe(true);
    expect(progress.shouldPoll(7_000, 6_000)).toBe(false);
    expect(progress.shouldPoll(8_000, 6_000)).toBe(true);
    expect(progress.shouldPoll(9_000, 8_000)).toBe(true);
    progress.received(9_000, 12);
    expect(progress.recent(9_000)).toBe(true);
    expect(progress.shouldPoll(9_000, 8_000)).toBe(true);
    progress.reset();
    progress.encoded(10_000, true);
    expect(progress.shouldPoll(10_000, 9_000)).toBe(true);
  });
});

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
