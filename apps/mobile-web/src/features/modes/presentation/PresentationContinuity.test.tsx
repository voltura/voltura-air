import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { PresentationReportSavePayload } from "../../../foundation/protocol/messages";
import { PresentationMode } from "./PresentationMode";

const defaultProps = {
  audioState: null,
  blackoutAvailable: true,
  capability: { canControl: true, canSaveReports: true, laserPointerActive: false },
  connected: true,
  pending: null,
  pendingPowerAction: null,
  result: null,
  onCommand: vi.fn(),
  onMute: vi.fn(),
  onVolumeDown: vi.fn(),
  onVolumeUp: vi.fn(),
  renderTrackpad: () => null,
} as const;

const deck = {
  runtimePresentationId: "deck",
  name: "Presentation A",
  state: "presenting" as const,
  slideCount: 16,
  currentSlideIndex: 2,
  slideShowState: "running" as const,
};
const session = {
  state: "tracking" as const,
  runtimePresentationId: deck.runtimePresentationId,
  isOwner: true,
  elapsedSeconds: 75,
  breakActive: false,
  breakElapsedSeconds: 0,
  currentSlideIndex: 2,
  slideCount: 16,
  slideShowState: "running" as const,
};
const ready = {
  ...defaultProps.capability,
  powerPoint: {
    state: "ready" as const,
    presentations: [deck],
    foregroundActivationSupported: true,
  },
};
const tracking = { ...ready, powerPoint: { ...ready.powerPoint, session } };
const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
function googleSlides() {
  fireEvent.click(button("Change presentation mode (PowerPoint)"));
  fireEvent.click(screen.getByRole("menuitemradio", { name: "Google Slides" }));
}
afterEach(() => {
  vi.useRealTimers();
  Reflect.deleteProperty(navigator, "vibrate");
});

it("clears the previous PowerPoint deck from the Google Slides trackpad summary and guidance", () => {
  render(<PresentationMode {...defaultProps} capability={ready} />);
  googleSlides();
  fireEvent.click(button("Trackpad"));
  const summary = screen.getByLabelText("Current presentation");
  expect(summary.textContent).toContain("Google Slides");
  expect(summary.textContent).not.toContain(deck.name);
  expect(summary.textContent).not.toContain("Slide 2");
});

it("never redirects an open slide selector to the only remaining deck", () => {
  const onCommand = vi.fn();
  const view = render(
    <PresentationMode {...defaultProps} capability={ready} onCommand={onCommand} />,
  );
  fireEvent.click(button("Go to slide"));
  const slider = screen.getByRole("slider", { name: "Slide number" });
  fireEvent.change(slider, { target: { value: "5" } });
  const replacement = { ...deck, runtimePresentationId: "second", name: "Presentation B" };
  view.rerender(
    <PresentationMode
      {...defaultProps}
      capability={{ ...ready, powerPoint: { ...ready.powerPoint, presentations: [replacement] } }}
      onCommand={onCommand}
    />,
  );
  fireEvent.pointerUp(slider);
  expect(onCommand).not.toHaveBeenCalled();
  expect(screen.queryByRole("dialog", { name: "Go to slide" })).toBeNull();
});

it("prevents a direct jump when the PC loses PowerPoint automation", () => {
  const onCommand = vi.fn();
  const view = render(
    <PresentationMode {...defaultProps} capability={ready} onCommand={onCommand} />,
  );
  fireEvent.click(button("Go to slide"));
  const slider = screen.getByRole("slider", { name: "Slide number" });
  view.rerender(
    <PresentationMode
      {...defaultProps}
      capability={defaultProps.capability}
      onCommand={onCommand}
    />,
  );
  fireEvent.pointerUp(slider);
  expect(onCommand).not.toHaveBeenCalled();
});

it("uses the last-slide command for a running deck beyond the direct number limit", () => {
  const onCommand = vi.fn();
  render(
    <PresentationMode
      {...defaultProps}
      capability={{
        ...ready,
        powerPoint: { ...ready.powerPoint, presentations: [{ ...deck, slideCount: 1024 }] },
      }}
      onCommand={onCommand}
    />,
  );
  fireEvent.click(button("Go to slide"));
  fireEvent.click(button("Last"));
  expect(onCommand).toHaveBeenCalledWith("powerpoint", "last", { runtimePresentationId: "deck" });
});

it("blocks active session actions and Focus PPT after Presentation permission is withdrawn", () => {
  const onSessionCommand = vi.fn();
  const onCommand = vi.fn();
  const props = { ...defaultProps, onSessionCommand, onCommand };
  const view = render(<PresentationMode {...props} capability={tracking} />);
  view.rerender(<PresentationMode {...props} capability={{ ...tracking, canControl: false }} />);
  for (const name of ["Start break", "Save", "Discard", "Focus PPT"]) {
    fireEvent.click(button(name));
  }
  expect(onSessionCommand).not.toHaveBeenCalled();
  expect(onCommand).not.toHaveBeenCalled();
});

it("keeps an active laser stoppable after the selected slideshow disappears", () => {
  const onCommand = vi.fn();
  render(
    <PresentationMode
      {...defaultProps}
      onCommand={onCommand}
      capability={{
        ...ready,
        laserPointerActive: true,
        powerPoint: { ...ready.powerPoint, presentations: [] },
      }}
    />,
  );
  fireEvent.click(button("Laser pointer"));
  expect(onCommand).toHaveBeenCalledWith("powerpoint", "pointer", { enabled: false });
});

it("locks Start tracking while an earlier tracking request is pending", () => {
  const onSessionCommand = vi.fn();
  render(
    <PresentationMode
      {...defaultProps}
      onSessionCommand={onSessionCommand}
      sessionPending
      capability={{
        ...ready,
        powerPoint: { ...ready.powerPoint, session: { ...session, state: "inactive" } },
      }}
    />,
  );
  expect(button("Start tracking").disabled).toBe(true);
});

it("prevents Continue presentation from racing an in-flight save or discard", () => {
  const onCommand = vi.fn();
  render(
    <PresentationMode
      {...defaultProps}
      onCommand={onCommand}
      sessionPending
      capability={{
        ...ready,
        powerPoint: { ...ready.powerPoint, session: { ...session, state: "pending-review" } },
      }}
    />,
  );
  fireEvent.click(button("Continue presentation"));
  expect(onCommand).not.toHaveBeenCalled();
});

it("uses the slide actually known at the end of each break in a local report", async () => {
  vi.useFakeTimers();
  const save = vi.fn<(report: PresentationReportSavePayload) => void>();
  render(<PresentationMode {...defaultProps} reportSavingAvailable onSaveReport={save} />);
  googleSlides();
  fireEvent.click(button("Start"));
  await act(() => vi.advanceTimersByTime(2000));
  fireEvent.click(button("Pause"));
  await act(() => vi.advanceTimersByTime(1000));
  fireEvent.click(button("Resume"));
  fireEvent.click(button("Next"));
  fireEvent.click(button("Reset"));
  fireEvent.click(button("Save and reset"));
  expect(save.mock.calls[0]?.[0].breaks[0]).not.toHaveProperty("slideNumberAtEnd");
});

it("keeps extended timing after a late success for the first frozen report", async () => {
  vi.useFakeTimers();
  const save = vi.fn<(report: PresentationReportSavePayload) => void>();
  const props = { ...defaultProps, reportSavingAvailable: true, onSaveReport: save };
  const view = render(<PresentationMode {...props} />);
  fireEvent.click(button("Start"));
  await act(() => vi.advanceTimersByTime(1000));
  fireEvent.click(button("Reset"));
  fireEvent.click(button("Save and reset"));
  const reportId = save.mock.calls[0]![0].reportId;
  fireEvent.click(button("Cancel"));
  await act(() => vi.advanceTimersByTime(3000));
  view.rerender(
    <PresentationMode
      {...props}
      reportSaveResult={{
        type: "presentation.report.save.result",
        reportId,
        operationId: "one",
        succeeded: true,
        message: "Saved",
      }}
    />,
  );
  fireEvent.click(button("Reset"));
  await act(() => vi.advanceTimersByTime(1));
  expect(screen.queryByRole("button", { name: "Save and reset" })).toBeTruthy();
  fireEvent.click(button("Save and reset"));
  const extended = save.mock.calls[1]![0];
  expect(extended.reportId).not.toBe(reportId);
  expect(extended.presentationDurationSeconds).toBe(4);
});

it("keeps a failed report retry on the same frozen identity", () => {
  const save = vi.fn<(report: PresentationReportSavePayload) => void>();
  render(<PresentationMode {...defaultProps} reportSavingAvailable onSaveReport={save} />);
  fireEvent.click(button("Start"));
  fireEvent.click(button("Reset"));
  fireEvent.click(button("Save and reset"));
  fireEvent.click(button("Save and reset"));
  expect(save.mock.calls[1]?.[0]).toEqual(save.mock.calls[0]?.[0]);
});

it("uses Resume for a break started before the first timer tick", () => {
  vi.useFakeTimers();
  render(<PresentationMode {...defaultProps} />);
  fireEvent.click(button("Start"));
  fireEvent.click(button("Pause"));
  expect(button("Resume")).toBeTruthy();
});

it("keeps the presentation running if the device rejects milestone vibration", async () => {
  vi.useFakeTimers();
  Object.defineProperty(navigator, "vibrate", {
    configurable: true,
    value: () => {
      throw new DOMException("Denied", "NotAllowedError");
    },
  });
  render(<PresentationMode {...defaultProps} />);
  fireEvent.click(screen.getByRole("checkbox", { name: /Vibrate at 5 minutes/u }));
  fireEvent.click(button("Start"));
  await act(() => vi.advanceTimersByTime(600000));
  expect(screen.getByText("5 minutes remaining.")).toBeTruthy();
  expect(button("Pause")).toBeTruthy();
});

it("avoids a second obsolete vibration after the timer skips both milestones", async () => {
  vi.useFakeTimers();
  const vibrate = vi.fn(() => true);
  Object.defineProperty(navigator, "vibrate", { configurable: true, value: vibrate });
  render(<PresentationMode {...defaultProps} />);
  fireEvent.click(screen.getByRole("checkbox", { name: /Vibrate at 5 minutes/u }));
  fireEvent.click(button("Start"));
  await act(() => vi.advanceTimersByTime(900000));
  expect(screen.getByText("Planned time elapsed.")).toBeTruthy();
  expect(vibrate.mock.calls).toEqual([[[300, 150, 300]]]);
});

it("honors PowerPoint startup after going Back from the saved deck chooser", () => {
  const launch = vi.fn();
  const capability = {
    ...ready,
    powerPoint: {
      state: "unavailable" as const,
      presentations: [],
      availablePresentations: [
        { presentationId: "saved", title: "Saved deck", fileName: "saved.pptx" },
      ],
    },
  };
  render(
    <PresentationMode
      {...defaultProps}
      capability={capability}
      pendingPowerPointAppLaunch
      onPowerPointLaunch={launch}
    />,
  );
  fireEvent.click(button("Choose"));
  fireEvent.click(screen.getByRole("radio", { name: /Saved deck/u }));
  fireEvent.click(button("Back"));
  fireEvent.click(button("Start slideshow"));
  expect(launch).not.toHaveBeenCalled();
});

it("keeps a successful save of the current frozen report working", async () => {
  vi.useFakeTimers();
  const save = vi.fn<(report: PresentationReportSavePayload) => void>();
  const props = { ...defaultProps, reportSavingAvailable: true, onSaveReport: save };
  const view = render(<PresentationMode {...props} />);
  fireEvent.click(button("Start"));
  await act(() => vi.advanceTimersByTime(1000));
  fireEvent.click(button("Reset"));
  fireEvent.click(button("Save and reset"));
  const reportId = save.mock.calls[0]![0].reportId;
  view.rerender(
    <PresentationMode
      {...props}
      reportSaveResult={{
        type: "presentation.report.save.result",
        reportId,
        operationId: "one",
        succeeded: true,
        message: "Saved",
      }}
    />,
  );
  await act(() => vi.advanceTimersByTime(1));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(button("Start")).toBeTruthy();
  expect(screen.getByLabelText("Elapsed presentation time").textContent).toBe("00:00");
});
