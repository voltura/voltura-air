import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { AccentColorPickerDialog } from "./AccentColorPickerDialog";
afterEach(() => vi.restoreAllMocks());
function setup(width = 100, height = 100) {
  render(
    <AccentColorPickerDialog initialColor="#12A894" isOpen onApply={vi.fn()} onCancel={vi.fn()} />,
  );
  const surface = screen.getByRole("slider", { name: "Saturation and brightness" });
  vi.spyOn(surface, "getBoundingClientRect").mockReturnValue({
    left: 0,
    top: 0,
    width,
    height,
  } as DOMRect);
  const capture = vi.fn();
  const release = vi.fn();
  Object.assign(surface, {
    setPointerCapture: capture,
    hasPointerCapture: () => false,
    releasePointerCapture: release,
  });
  return {
    surface,
    capture,
    release,
    input: screen.getByRole<HTMLInputElement>("textbox", { name: "Hex color" }),
  };
}
it("does not change a color on a secondary-button press", () => {
  const { surface, input } = setup();
  fireEvent.pointerDown(surface, {
    button: 2,
    pointerId: 1,
    isPrimary: true,
    clientX: 90,
    clientY: 90,
  });
  expect(input.value).toBe("#12A894");
});
it("ignores a color pick when the surface has no measurable area", () => {
  const { surface, input } = setup(0, 0);
  fireEvent.pointerDown(surface, {
    button: 0,
    pointerId: 1,
    isPrimary: true,
    clientX: 0,
    clientY: 0,
  });
  expect(input.value).toBe("#12A894");
});
it("still applies the initial pick when optional pointer capture fails", () => {
  const { surface, capture, input } = setup();
  capture.mockImplementation(() => {
    throw new DOMException("Pointer retired", "NotFoundError");
  });
  fireEvent.pointerDown(surface, {
    button: 0,
    pointerId: 1,
    isPrimary: true,
    clientX: 0,
    clientY: 0,
  });
  expect(input.value).toBe("#FFFFFF");
});
it("does not release a pointer that the browser has already released", () => {
  const { surface, release } = setup();
  release.mockImplementation(() => {
    throw new DOMException("Pointer retired", "NotFoundError");
  });
  fireEvent.pointerUp(surface, { pointerId: 1 });
  expect(release).not.toHaveBeenCalled();
});

function contact(pointerId: number, x: number, y: number) {
  return { button: 0, buttons: 1, isPrimary: true, pointerId, clientX: x, clientY: y };
}
it("uses the last color pick at release even without a final move event", () => {
  const { surface, input } = setup();
  Object.assign(surface, { hasPointerCapture: () => true });
  fireEvent.pointerDown(surface, contact(1, 0, 0));
  fireEvent.pointerUp(surface, { ...contact(1, 60, 100), buttons: 0 });
  expect(input.value).toBe("#000000");
});
it("keeps a color drag responsive on the surface without pointer capture", () => {
  const { surface, capture, input } = setup();
  capture.mockImplementation(() => {
    throw new DOMException("Retired", "NotFoundError");
  });
  fireEvent.pointerDown(surface, contact(1, 0, 0));
  fireEvent.pointerMove(surface, contact(1, 80, 100));
  expect(input.value).toBe("#000000");
  fireEvent.pointerLeave(surface, contact(1, 80, 110));
  fireEvent.pointerMove(surface, contact(1, 0, 0));
  expect(input.value).toBe("#000000");
});
it("keeps a pen from stealing the primary touch color drag", () => {
  const { surface, input } = setup();
  Object.assign(surface, { hasPointerCapture: () => true });
  fireEvent.pointerDown(surface, { ...contact(1, 0, 0), pointerType: "touch" });
  fireEvent.pointerDown(surface, { ...contact(2, 80, 100), pointerType: "pen" });
  fireEvent.pointerUp(surface, { ...contact(2, 80, 100), pointerType: "pen", buttons: 0 });
  expect(input.value).toBe("#FFFFFF");
  fireEvent.pointerMove(surface, contact(1, 80, 100));
  expect(input.value).toBe("#000000");
});
it.each(["pointercancel", "lostpointercapture", "blur", "pagehide"])(
  "retires the color pointer on %s and accepts the next pointer",
  (kind) => {
    const { surface, input } = setup();
    Object.assign(surface, { hasPointerCapture: () => true });
    fireEvent.pointerDown(surface, contact(1, 0, 0));
    if (kind === "blur" || kind === "pagehide") {
      fireEvent(window, new Event(kind));
    } else {
      fireEvent(surface, new PointerEvent(kind, { bubbles: true, pointerId: 1 }));
    }
    fireEvent.pointerMove(surface, contact(1, 50, 100));
    expect(input.value).toBe("#FFFFFF");
    fireEvent.pointerDown(surface, contact(2, 0, 100));
    expect(input.value).toBe("#000000");
  },
);
