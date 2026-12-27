import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { maximumPresentationBreaks, usePresentationTimer } from "./presentationTimer";

describe("usePresentationTimer", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-07-23T08:00:00.000Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("keeps presenting, slide, and break durations stable across wall-clock changes", () => {
    const { result } = renderHook(() => usePresentationTimer());
    act(() => result.current.startSlideshow("powerpoint"));
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    vi.setSystemTime(new Date("2026-07-23T07:00:01.000Z"));
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(result.current.elapsedSeconds).toBe(2);
    act(() => result.current.pause());
    vi.setSystemTime(new Date("2026-07-23T10:00:02.000Z"));
    act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(result.current.breakElapsedSeconds).toBe(3);
    expect(result.current.slides[0]?.elapsedSeconds).toBe(2);
    act(() => result.current.start("powerpoint"));
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(result.current.elapsedSeconds).toBe(3);
  });

  it("accumulates revisited slide time and keeps the current session slide range", () => {
    const { result } = renderHook(() => usePresentationTimer());

    act(() => {
      result.current.startSlideshow("powerpoint");
    });
    act(() => {
      vi.advanceTimersByTime(10_000);
    });
    act(() => {
      result.current.changeSlide("next", "powerpoint");
    });
    act(() => {
      vi.advanceTimersByTime(5_000);
    });
    act(() => {
      result.current.changeSlide("previous", "powerpoint");
    });
    act(() => {
      vi.advanceTimersByTime(2_000);
    });

    expect(result.current.currentSlideNumber).toBe(1);
    expect(result.current.currentSessionSlideMinimum).toBe(1);
    expect(result.current.currentSessionSlideMaximum).toBe(2);
    expect(result.current.slides).toEqual([
      { slideNumber: 1, elapsedSeconds: 12 },
      { slideNumber: 2, elapsedSeconds: 5 },
    ]);
  });

  it("starts a slide-two session when Next is the first presenter action", () => {
    const { result } = renderHook(() => usePresentationTimer());

    act(() => {
      result.current.changeSlide("next", "google-slides");
    });

    expect(result.current.isRunning).toBe(true);
    expect(result.current.sessionTarget).toBe("google-slides");
    expect(result.current.currentSlideNumber).toBe(2);
    expect(result.current.slides).toEqual([
      { slideNumber: 1, elapsedSeconds: null },
      { slideNumber: 2, elapsedSeconds: 0 },
    ]);
  });

  it("records live and final breaks while counting presenting sessions", () => {
    const { result } = renderHook(() => usePresentationTimer());

    act(() => {
      result.current.start("pdf");
    });
    act(() => {
      vi.advanceTimersByTime(10_000);
    });
    act(() => {
      result.current.pause();
    });
    act(() => {
      vi.advanceTimersByTime(4_000);
    });

    expect(result.current.breaks).toHaveLength(1);
    expect(result.current.breaks[0]?.presentationElapsedSeconds).toBe(10);
    expect(result.current.breaks[0]?.elapsedSeconds).toBe(4);
    expect(result.current.presentationSessionCount).toBe(1);

    act(() => {
      result.current.start("pdf");
    });
    act(() => {
      vi.advanceTimersByTime(6_000);
    });

    expect(result.current.breaks[0]?.elapsedSeconds).toBe(4);
    expect(result.current.breaks[0]?.endedAt).not.toBeNull();
    expect(result.current.elapsedSeconds).toBe(16);
    expect(result.current.presentationSessionCount).toBe(2);
  });

  it("does not count frozen confirmation time when reset is cancelled", () => {
    const { result } = renderHook(() => usePresentationTimer());

    act(() => {
      result.current.start("powerpoint");
    });
    act(() => {
      vi.advanceTimersByTime(10_000);
    });
    act(() => {
      result.current.requestReset();
    });
    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    act(() => {
      result.current.cancelReset();
    });
    act(() => {
      vi.advanceTimersByTime(5_000);
    });

    expect(result.current.isRunning).toBe(true);
    expect(result.current.isResetPending).toBe(false);
    expect(result.current.elapsedSeconds).toBe(15);
  });

  it.each(["presentation", "break"])(
    "keeps the %s duration frozen if an interval runs before React commits completion",
    (mode) => {
      const { result } = renderHook(() => usePresentationTimer());
      act(() => result.current.start("powerpoint"));
      if (mode === "break") {
        act(() => result.current.pause());
      }
      act(() => {
        vi.advanceTimersByTime(2000);
      });
      act(() => {
        result.current.requestReset();
        vi.advanceTimersByTime(1000);
      });
      expect(result.current.isResetPending).toBe(true);
      expect(
        mode === "break" ? result.current.breakElapsedSeconds : result.current.elapsedSeconds,
      ).toBe(2);
    },
  );

  it("records the break's start and end when requested, before deferred React updates", () => {
    const { result } = renderHook(() => usePresentationTimer());
    act(() => result.current.startSlideshow("powerpoint"));
    act(() => {
      result.current.pause();
      vi.setSystemTime(new Date("2026-07-23T08:00:10.000Z"));
    });
    act(() => {
      result.current.start("powerpoint");
      vi.setSystemTime(new Date("2026-07-23T08:00:20.000Z"));
    });
    expect(result.current.breaks[0]).toMatchObject({
      slideNumberAtStart: 1,
      slideNumberAtEnd: 1,
      startedAt: "2026-07-23T08:00:00.000Z",
      endedAt: "2026-07-23T08:00:10.000Z",
    });
  });

  it("reuses completed break history as presentation time advances", () => {
    const { result } = renderHook(() => usePresentationTimer());
    act(() => result.current.start("powerpoint"));
    act(() => result.current.pause());
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    act(() => result.current.start("powerpoint"));
    const history = result.current.breaks;
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    expect(result.current.breaks).toBe(history);
    expect(result.current.totalBreakSeconds).toBe(2);
  });

  it("prevents another break after the bounded break limit", () => {
    const { result } = renderHook(() => usePresentationTimer());

    act(() => {
      result.current.start("powerpoint");
    });
    for (let index = 0; index < maximumPresentationBreaks; index += 1) {
      act(() => {
        result.current.pause();
      });
      if (index < maximumPresentationBreaks - 1) {
        act(() => {
          result.current.start("powerpoint");
        });
      }
    }

    expect(result.current.breaks).toHaveLength(maximumPresentationBreaks);
    expect(result.current.canPause).toBe(false);
    act(() => {
      result.current.pause();
    });
    expect(result.current.breaks).toHaveLength(maximumPresentationBreaks);
  });

  it("updates milestones when the plan is shortened below the elapsed time", () => {
    const { result } = renderHook(() => usePresentationTimer());
    act(() => {
      result.current.start("pdf");
    });
    act(() => {
      vi.advanceTimersByTime(11 * 60 * 1000);
    });
    act(() => {
      result.current.changeDuration(10);
    });
    expect(result.current.milestoneMessage).toBe("Planned time elapsed.");
    act(() => {
      result.current.changeDuration(30);
    });
    expect(result.current.milestoneMessage).toBe("");
  });

  it("does not export out-of-range slide numbers when advancing beyond 1000", () => {
    const { result } = renderHook(() => usePresentationTimer());
    act(() => {
      result.current.startSlideshow("pdf");
    });
    act(() => {
      for (let i = 1; i <= 1000; i += 1) {
        result.current.changeSlide("next", "pdf");
      }
    });
    expect(result.current.slides.length).toBe(1000);
    expect(result.current.currentSlideNumber).toBeNull();
    act(() => result.current.changeSlide("previous", "pdf"));
    expect(result.current.currentSlideNumber).toBe(1000);
  });

  it("does not claim five minutes remain in the final minute", () => {
    const { result } = renderHook(() => usePresentationTimer());
    act(() => {
      result.current.start("pdf");
    });
    act(() => {
      vi.advanceTimersByTime(600000);
    });
    expect(result.current.milestoneMessage).toBe("5 minutes remaining.");
    act(() => {
      vi.advanceTimersByTime(241000);
    });
    expect(result.current.milestoneMessage).toBe("1 minute remaining.");
  });

  it("clears every report and slide field on reset", () => {
    const { result } = renderHook(() => usePresentationTimer());

    act(() => {
      result.current.startSlideshow("powerpoint");
    });
    act(() => {
      vi.advanceTimersByTime(1_000);
    });
    act(() => {
      result.current.reset();
    });

    expect(result.current.sessionStartedAt).toBeNull();
    expect(result.current.sessionReportId).toBeNull();
    expect(result.current.sessionTarget).toBeNull();
    expect(result.current.currentSlideNumber).toBeNull();
    expect(result.current.currentSessionSlideMinimum).toBeNull();
    expect(result.current.currentSessionSlideMaximum).toBeNull();
    expect(result.current.slides).toEqual([]);
    expect(result.current.breaks).toEqual([]);
    expect(result.current.elapsedSeconds).toBe(0);
  });
});
