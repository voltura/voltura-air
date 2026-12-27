import { act, createEvent, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { defaultTrackpadSettings } from "../../../foundation/input/gestures";
import { TrackpadMode } from "./TrackpadMode";

const baseProps = {
  audioState: { type: "audio.state" as const, volume: 45, muted: false },
  isExpanded: false,
  supportsVolumeControl: true,
  trackpadSettings: defaultTrackpadSettings,
  twoFingerMode: "scroll" as const,
  onMouseButtonClick: vi.fn(),
  onMouseButtonDown: vi.fn(),
  onMouseButtonUp: vi.fn(),
  onSetVolume: vi.fn(),
  onToggleExpanded: vi.fn(),
  onToggleMute: vi.fn(),
  onTwoFingerModeChange: vi.fn(),
  onTouchCancel: vi.fn(),
  onTouchEnd: vi.fn(),
  onTouchInputCancel: vi.fn(),
  onTouchMove: vi.fn(),
  onTouchStart: vi.fn(),
};

afterEach(() => {
  Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("TrackpadMode volume control", () => {
  it("does not send a primary PC press for a secondary mouse press", () => {
    const down = vi.fn();
    render(<TrackpadMode {...baseProps} onMouseButtonDown={down} />);
    fireEvent.pointerDown(screen.getByRole("button", { name: "Left" }), {
      button: 2,
      pointerId: 1,
    });
    expect(down).not.toHaveBeenCalled();
  });
  it.each([false, true])(
    "supports keyboard activation of mouse buttons in expanded=%s",
    (isExpanded) => {
      const click = vi.fn();
      render(<TrackpadMode {...baseProps} isExpanded={isExpanded} onMouseButtonClick={click} />);
      fireEvent.click(screen.getByRole("button", { name: "Left" }), { detail: 0 });
      expect(click).toHaveBeenCalledWith("left");
    },
  );
  it.each(["pagehide", "layout", "hidden-buttons", "handedness"])(
    "releases a held mouse button after %s",
    (reason) => {
      const up = vi.fn();
      const view = render(<TrackpadMode {...baseProps} onMouseButtonUp={up} />);
      up.mockClear();
      fireEvent.pointerDown(screen.getByRole("button", { name: "Left" }), {
        button: 0,
        pointerId: 1,
      });
      if (reason === "pagehide") {
        window.dispatchEvent(new Event("pagehide"));
      } else {
        view.rerender(
          <TrackpadMode
            {...baseProps}
            onMouseButtonUp={up}
            isExpanded={reason === "layout"}
            showRestoredMouseButtons={reason !== "hidden-buttons"}
            trackpadSettings={{
              ...defaultTrackpadSettings,
              leftHandedButtons: reason === "handedness",
            }}
          />,
        );
      }
      expect(up).toHaveBeenCalledExactlyOnceWith("left");
    },
  );
  it("renders in normal mode when enabled and audio state exists", () => {
    render(<TrackpadMode {...baseProps} />);

    expect(screen.getByRole("button", { name: "Mute PC" })).toBeTruthy();
    expect(screen.getByRole("slider", { name: "PC volume" })).toHaveProperty("value", "45");
  });

  it("does not render when disabled", () => {
    render(
      <TrackpadMode
        {...baseProps}
        trackpadSettings={{ ...defaultTrackpadSettings, showVolumeControl: false }}
      />,
    );

    expect(screen.queryByRole("slider", { name: "PC volume" })).toBeNull();
  });

  it("does not render when the host does not allow volume control", () => {
    render(<TrackpadMode {...baseProps} supportsVolumeControl={false} />);

    expect(screen.queryByRole("slider", { name: "PC volume" })).toBeNull();
  });

  it("does not render in expanded mode", () => {
    render(<TrackpadMode {...baseProps} isExpanded />);

    expect(screen.queryByRole("slider", { name: "PC volume" })).toBeNull();
  });

  it("sends toggle and set-volume actions", () => {
    const onToggleMute = vi.fn();
    const onSetVolume = vi.fn();
    render(<TrackpadMode {...baseProps} onSetVolume={onSetVolume} onToggleMute={onToggleMute} />);

    fireEvent.click(screen.getByRole("button", { name: "Mute PC" }));
    fireEvent.change(screen.getByRole("slider", { name: "PC volume" }), {
      target: { value: "77" },
    });

    expect(onToggleMute).toHaveBeenCalledOnce();
    expect(onSetVolume).toHaveBeenCalledWith(77);
  });
});

describe("TrackpadMode gyro movement", () => {
  it.each([
    ["insecure", "Gyro requires a secure connection. Use Enhanced Direct or Cloud Relay.", false],
    ["missing-api", "Motion sensors are unavailable in this browser", false],
    ["denied", "Motion access denied. Reopen Voltura Air or check browser permissions", true],
    ["no-data", "No motion sensor data received", true],
  ] as const)("shows actionable recovery for %s", (availability, message, canRetry) => {
    const enableFromUserGesture = vi.fn();
    render(
      <TrackpadMode
        {...baseProps}
        gyro={{
          availability,
          enableFromUserGesture,
          engaged: false,
          selected: true,
          setEngaged: vi.fn(),
          setSelected: vi.fn(),
        }}
      />,
    );

    expect(screen.getByText(message)).toBeTruthy();
    if (canRetry) {
      fireEvent.click(screen.getByRole("button", { name: "Retry" }));
      expect(enableFromUserGesture).toHaveBeenCalledOnce();
    } else {
      expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    }
  });

  it("keeps a surface press motion-free until it becomes a hold", () => {
    vi.useFakeTimers();
    const setEngaged = vi.fn();
    const onTouchStart = vi.fn();
    const view = render(
      <TrackpadMode
        {...baseProps}
        onTouchStart={onTouchStart}
        gyro={{
          availability: "ready",
          enableFromUserGesture: vi.fn(),
          engaged: false,
          selected: true,
          setEngaged,
          setSelected: vi.fn(),
        }}
      />,
    );
    const surface = view.container.querySelector(".trackpad-surface")!;

    fireEvent.pointerDown(surface, { pointerId: 41, button: 0, isPrimary: true });
    expect(setEngaged).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(301);
    });
    expect(setEngaged).toHaveBeenLastCalledWith(true);

    fireEvent.pointerUp(surface, { pointerId: 41 });

    expect(onTouchStart).not.toHaveBeenCalled();
    expect(setEngaged).toHaveBeenLastCalledWith(false);
  });

  it("uses a short stationary clutch tap as a primary click", () => {
    const calls: string[] = [];
    const view = render(
      <TrackpadMode
        {...baseProps}
        onMouseButtonClick={(button) => {
          calls.push(`${button}-click`);
        }}
        onMouseButtonDown={(button) => {
          calls.push(`${button}-down`);
        }}
        onMouseButtonUp={(button) => {
          calls.push(`${button}-up`);
        }}
        gyro={{
          availability: "ready",
          enableFromUserGesture: vi.fn(),
          engaged: false,
          selected: true,
          setEngaged: (value) => {
            calls.push(value ? "move-on" : "move-off");
          },
          setSelected: vi.fn(),
        }}
      />,
    );
    const surface = view.container.querySelector(".trackpad-surface")!;

    fireEvent.pointerDown(surface, { pointerId: 51, button: 0, isPrimary: true });
    fireEvent.pointerUp(surface, { pointerId: 51 });

    expect(calls).toEqual(["move-off", "left-click"]);
  });

  it("uses press duration rather than live sensor noise to recognize a tap", () => {
    const onMouseButtonClick = vi.fn();
    const onMouseButtonDown = vi.fn();
    const onMouseButtonUp = vi.fn();
    const view = render(
      <TrackpadMode
        {...baseProps}
        onMouseButtonClick={onMouseButtonClick}
        onMouseButtonDown={onMouseButtonDown}
        onMouseButtonUp={onMouseButtonUp}
        gyro={{
          availability: "ready",
          enableFromUserGesture: vi.fn(),
          engaged: false,
          selected: true,
          setEngaged: vi.fn(),
          setSelected: vi.fn(),
        }}
      />,
    );
    const surface = view.container.querySelector(".trackpad-surface")!;

    fireEvent.pointerDown(surface, { pointerId: 52, button: 0, isPrimary: true });
    fireEvent.pointerUp(surface, { pointerId: 52 });

    expect(onMouseButtonClick).toHaveBeenCalledExactlyOnceWith("left");
    expect(onMouseButtonDown).not.toHaveBeenCalled();
    expect(onMouseButtonUp).not.toHaveBeenCalled();
  });

  it("uses the touch lifecycle for a phone tap and ignores its duplicate pointer events", () => {
    const calls: string[] = [];
    const view = render(
      <TrackpadMode
        {...baseProps}
        onMouseButtonClick={(button) => {
          calls.push(`${button}-click`);
        }}
        onMouseButtonDown={(button) => {
          calls.push(`${button}-down`);
        }}
        onMouseButtonUp={(button) => {
          calls.push(`${button}-up`);
        }}
        gyro={{
          availability: "ready",
          enableFromUserGesture: vi.fn(),
          engaged: false,
          selected: true,
          setEngaged: (value) => {
            calls.push(value ? "move-on" : "move-off");
          },
          setSelected: vi.fn(),
        }}
      />,
    );
    const surface = view.container.querySelector(".trackpad-surface")!;
    const touch = { identifier: 71 };

    fireEvent.pointerDown(surface, {
      pointerId: 71,
      pointerType: "touch",
      button: 0,
      isPrimary: true,
    });
    fireEvent.touchStart(surface, { touches: [touch], changedTouches: [touch] });
    fireEvent.pointerUp(surface, {
      pointerId: 71,
      pointerType: "touch",
      button: 0,
      isPrimary: true,
    });
    fireEvent.touchEnd(surface, { touches: [], changedTouches: [touch] });

    expect(calls).toEqual(["move-off", "left-click"]);
  });

  it("turns two iPhone-style taps into exactly two atomic clicks", () => {
    const onMouseButtonClick = vi.fn();
    const onMouseButtonDown = vi.fn();
    const onMouseButtonUp = vi.fn();
    const setEngaged = vi.fn();
    const view = render(
      <TrackpadMode
        {...baseProps}
        onMouseButtonClick={onMouseButtonClick}
        onMouseButtonDown={onMouseButtonDown}
        onMouseButtonUp={onMouseButtonUp}
        gyro={{
          availability: "ready",
          enableFromUserGesture: vi.fn(),
          engaged: false,
          selected: true,
          setEngaged,
          setSelected: vi.fn(),
        }}
      />,
    );
    const surface = view.container.querySelector(".trackpad-surface")!;

    for (const identifier of [72, 73]) {
      const touch = { identifier };
      fireEvent.pointerDown(surface, {
        pointerId: identifier,
        pointerType: "touch",
        button: 0,
        isPrimary: true,
      });
      fireEvent.touchStart(surface, { touches: [touch], changedTouches: [touch] });
      fireEvent.pointerUp(surface, {
        pointerId: identifier,
        pointerType: "touch",
        button: 0,
        isPrimary: true,
      });
      fireEvent.touchEnd(surface, { touches: [], changedTouches: [touch] });
    }

    expect(onMouseButtonClick).toHaveBeenCalledTimes(2);
    expect(onMouseButtonClick).toHaveBeenNthCalledWith(1, "left");
    expect(onMouseButtonClick).toHaveBeenNthCalledWith(2, "left");
    expect(onMouseButtonDown).not.toHaveBeenCalled();
    expect(onMouseButtonUp).not.toHaveBeenCalled();
    expect(setEngaged).not.toHaveBeenCalledWith(true);
  });

  it("does not click after a held or cancelled clutch press", () => {
    const onMouseButtonDown = vi.fn();
    const onMouseButtonUp = vi.fn();
    const view = render(
      <TrackpadMode
        {...baseProps}
        onMouseButtonDown={onMouseButtonDown}
        onMouseButtonUp={onMouseButtonUp}
        gyro={{
          availability: "ready",
          enableFromUserGesture: vi.fn(),
          engaged: false,
          selected: true,
          setEngaged: vi.fn(),
          setSelected: vi.fn(),
        }}
      />,
    );
    const surface = view.container.querySelector(".trackpad-surface")!;

    const heldDown = createEvent.pointerDown(surface, {
      pointerId: 53,
      button: 0,
      isPrimary: true,
    });
    const heldUp = createEvent.pointerUp(surface, { pointerId: 53 });
    Object.defineProperty(heldDown, "timeStamp", { value: 100 });
    Object.defineProperty(heldUp, "timeStamp", { value: 401 });
    fireEvent(surface, heldDown);
    fireEvent(surface, heldUp);
    fireEvent.pointerDown(surface, { pointerId: 54, button: 0, isPrimary: true });
    fireEvent.pointerCancel(surface, { pointerId: 54 });
    fireEvent.pointerUp(surface, { pointerId: 54 });

    expect(onMouseButtonDown).not.toHaveBeenCalled();
    expect(onMouseButtonUp).not.toHaveBeenCalled();
  });

  it("clicks with Enter and uses Space as the keyboard movement clutch", () => {
    const calls: string[] = [];
    render(
      <TrackpadMode
        {...baseProps}
        onMouseButtonClick={(button) => {
          calls.push(`${button}-click`);
        }}
        onMouseButtonDown={(button) => {
          calls.push(`${button}-down`);
        }}
        onMouseButtonUp={(button) => {
          calls.push(`${button}-up`);
        }}
        gyro={{
          availability: "ready",
          enableFromUserGesture: vi.fn(),
          engaged: false,
          selected: true,
          setEngaged: (value) => {
            calls.push(value ? "move-on" : "move-off");
          },
          setSelected: vi.fn(),
        }}
      />,
    );
    const clutch = screen.getByRole("button", {
      name: "Tap to click, double-tap to double-click, hold to move the mouse, two fingers to scroll",
    });

    fireEvent.keyDown(clutch, { key: "Enter" });
    fireEvent.keyDown(clutch, { key: " ", code: "Space" });
    fireEvent.keyUp(clutch, { key: " ", code: "Space" });

    expect(calls).toEqual(["left-click", "move-on", "move-off"]);
  });

  it.each(["keyboard", "mouse"])(
    "keeps the other Gyro clutch engaged after %s release",
    (first) => {
      const setEngaged = vi.fn();
      render(
        <TrackpadMode
          {...baseProps}
          gyro={{
            availability: "ready",
            enableFromUserGesture: vi.fn(),
            engaged: false,
            selected: true,
            setEngaged,
            setSelected: vi.fn(),
          }}
        />,
      );
      const clutch = screen.getByRole("button", {
        name: "Tap to click, double-tap to double-click, hold to move the mouse, two fingers to scroll",
      });
      const left = screen.getByRole("button", { name: "Left" });
      fireEvent.keyDown(clutch, { key: " " });
      fireEvent.pointerDown(left, { button: 0, pointerId: 7 });
      const release = {
        keyboard: () => fireEvent.keyUp(clutch, { key: " " }),
        mouse: () => fireEvent.pointerUp(left, { pointerId: 7 }),
      };
      if (first === "keyboard") {
        release.keyboard();
        expect(setEngaged).toHaveBeenLastCalledWith(true);
        release.mouse();
      } else {
        release.mouse();
        expect(setEngaged).toHaveBeenLastCalledWith(true);
        release.keyboard();
      }
      expect(setEngaged).toHaveBeenLastCalledWith(false);
    },
  );

  it("does not leave a Gyro hold armed when an uncaptured pointer leaves the surface", () => {
    vi.useFakeTimers();
    const setEngaged = vi.fn();
    const onMouseButtonClick = vi.fn();
    const { container } = render(
      <TrackpadMode
        {...baseProps}
        onMouseButtonClick={onMouseButtonClick}
        gyro={{
          availability: "ready",
          enableFromUserGesture: vi.fn(),
          engaged: false,
          selected: true,
          setEngaged,
          setSelected: vi.fn(),
        }}
      />,
    );
    const surface = container.querySelector(".trackpad-surface")!;
    fireEvent.pointerDown(surface, { button: 0, pointerId: 5, pointerType: "mouse" });
    fireEvent.pointerOut(surface, { pointerId: 5, pointerType: "mouse" });
    act(() => {
      vi.advanceTimersByTime(350);
    });
    expect(setEngaged).not.toHaveBeenCalledWith(true);
    expect(onMouseButtonClick).not.toHaveBeenCalled();
  });

  it("supports synthetic assistive activation without doubling a physical click", () => {
    const onMouseButtonClick = vi.fn();
    const onMouseButtonDown = vi.fn();
    const onMouseButtonUp = vi.fn();
    render(
      <TrackpadMode
        {...baseProps}
        onMouseButtonClick={onMouseButtonClick}
        onMouseButtonDown={onMouseButtonDown}
        onMouseButtonUp={onMouseButtonUp}
        gyro={{
          availability: "ready",
          enableFromUserGesture: vi.fn(),
          engaged: false,
          selected: true,
          setEngaged: vi.fn(),
          setSelected: vi.fn(),
        }}
      />,
    );
    const clutch = screen.getByRole("button", {
      name: "Tap to click, double-tap to double-click, hold to move the mouse, two fingers to scroll",
    });

    fireEvent.click(clutch, { detail: 0 });
    fireEvent.click(clutch, { detail: 1 });

    expect(onMouseButtonClick).toHaveBeenCalledExactlyOnceWith("left");
    expect(onMouseButtonDown).not.toHaveBeenCalled();
    expect(onMouseButtonUp).not.toHaveBeenCalled();
  });

  it("clears an active clutch when Gyro stops accepting input", () => {
    vi.useFakeTimers();
    const setEngaged = vi.fn();
    const gyroBase = {
      enableFromUserGesture: vi.fn(),
      engaged: false,
      selected: true,
      setEngaged,
      setSelected: vi.fn(),
    };
    const view = render(
      <TrackpadMode {...baseProps} gyro={{ ...gyroBase, availability: "ready" }} />,
    );
    const surface = view.container.querySelector(".trackpad-surface")!;

    fireEvent.pointerDown(surface, { pointerId: 61, button: 0, isPrimary: true });
    view.rerender(<TrackpadMode {...baseProps} gyro={{ ...gyroBase, availability: "no-data" }} />);
    expect(setEngaged).toHaveBeenLastCalledWith(false);

    view.rerender(<TrackpadMode {...baseProps} gyro={{ ...gyroBase, availability: "ready" }} />);
    fireEvent.pointerDown(surface, { pointerId: 62, button: 0, isPrimary: true });
    act(() => {
      vi.advanceTimersByTime(301);
    });
    expect(setEngaged).toHaveBeenLastCalledWith(true);
  });

  it("rejects secondary pointers and invalidates a tap when another pointer joins", () => {
    const onMouseButtonDown = vi.fn();
    const onMouseButtonUp = vi.fn();
    const setEngaged = vi.fn();
    const view = render(
      <TrackpadMode
        {...baseProps}
        onMouseButtonDown={onMouseButtonDown}
        onMouseButtonUp={onMouseButtonUp}
        gyro={{
          availability: "ready",
          enableFromUserGesture: vi.fn(),
          engaged: false,
          selected: true,
          setEngaged,
          setSelected: vi.fn(),
        }}
      />,
    );
    const surface = view.container.querySelector(".trackpad-surface")!;

    fireEvent.pointerDown(surface, { pointerId: 63, button: 2, isPrimary: true });
    expect(setEngaged).not.toHaveBeenCalled();
    fireEvent.pointerDown(surface, { pointerId: 64, button: 0, isPrimary: true });
    fireEvent.pointerDown(surface, { pointerId: 65, button: 0, isPrimary: false });
    fireEvent.pointerUp(surface, { pointerId: 64, button: 0, isPrimary: true });

    expect(onMouseButtonDown).not.toHaveBeenCalled();
    expect(onMouseButtonUp).not.toHaveBeenCalled();
  });

  it("gives two fingers exclusive scroll ownership and waits for a fresh contact", () => {
    vi.useFakeTimers();
    const onMouseButtonClick = vi.fn();
    const onTouchEnd = vi.fn();
    const onTouchMove = vi.fn();
    const onTouchStart = vi.fn();
    const setEngaged = vi.fn();
    const view = render(
      <TrackpadMode
        {...baseProps}
        onMouseButtonClick={onMouseButtonClick}
        onTouchEnd={onTouchEnd}
        onTouchMove={onTouchMove}
        onTouchStart={onTouchStart}
        gyro={{
          availability: "ready",
          enableFromUserGesture: vi.fn(),
          engaged: false,
          selected: true,
          setEngaged,
          setSelected: vi.fn(),
        }}
      />,
    );
    const surface = view.container.querySelector(".trackpad-surface")!;
    const first = { identifier: 71, clientX: 100, clientY: 100 };
    const second = { identifier: 72, clientX: 140, clientY: 100 };

    fireEvent.touchStart(surface, { touches: [first], targetTouches: [first] });
    act(() => {
      vi.advanceTimersByTime(301);
    });
    expect(setEngaged).toHaveBeenLastCalledWith(true);

    fireEvent.touchStart(surface, {
      touches: [first, second],
      targetTouches: [first, second],
    });
    expect(setEngaged).toHaveBeenLastCalledWith(false);
    expect(onTouchStart).toHaveBeenCalledOnce();

    fireEvent.touchMove(surface, {
      touches: [
        { ...first, clientY: 120 },
        { ...second, clientY: 120 },
      ],
      targetTouches: [
        { ...first, clientY: 120 },
        { ...second, clientY: 120 },
      ],
    });
    expect(onTouchMove.mock.calls[0]?.[1]).toBe("scroll");

    fireEvent.touchEnd(surface, {
      touches: [second],
      targetTouches: [second],
      changedTouches: [first],
    });
    expect(onTouchEnd.mock.calls[0]?.[1]).toBe(false);
    fireEvent.touchEnd(surface, {
      touches: [],
      targetTouches: [],
      changedTouches: [second],
    });

    const fresh = { identifier: 73, clientX: 100, clientY: 100 };
    fireEvent.touchStart(surface, { touches: [fresh], targetTouches: [fresh] });
    act(() => {
      vi.advanceTimersByTime(301);
    });
    expect(setEngaged).toHaveBeenLastCalledWith(true);
    expect(onMouseButtonClick).not.toHaveBeenCalled();
  });

  it("does not add a surface click after an explicit button tap during the clutch", () => {
    const buttonCalls: string[] = [];
    const view = render(
      <TrackpadMode
        {...baseProps}
        onMouseButtonDown={(button) => {
          buttonCalls.push(`${button}-down`);
        }}
        onMouseButtonUp={(button) => {
          buttonCalls.push(`${button}-up`);
        }}
        gyro={{
          availability: "ready",
          enableFromUserGesture: vi.fn(),
          engaged: false,
          selected: true,
          setEngaged: vi.fn(),
          setSelected: vi.fn(),
        }}
      />,
    );
    const surface = view.container.querySelector(".trackpad-surface")!;
    const right = screen.getByRole("button", { name: "Right" });

    fireEvent.pointerDown(surface, { pointerId: 66, button: 0, isPrimary: true });
    fireEvent.pointerDown(right, { pointerId: 67, button: 0, isPrimary: true });
    fireEvent.pointerUp(right, { pointerId: 67, button: 0, isPrimary: true });
    fireEvent.pointerUp(surface, { pointerId: 66, button: 0, isPrimary: true });

    expect(buttonCalls).toEqual(["right-down", "right-up"]);
  });

  it("engages movement while a mouse button is held and preserves button ordering", () => {
    const calls: string[] = [];
    render(
      <TrackpadMode
        {...baseProps}
        onMouseButtonDown={(button) => {
          calls.push(`${button}-down`);
        }}
        onMouseButtonUp={(button) => {
          calls.push(`${button}-up`);
        }}
        gyro={{
          availability: "ready",
          enableFromUserGesture: vi.fn(),
          engaged: false,
          selected: true,
          setEngaged: (value) => {
            calls.push(value ? "move-on" : "move-off");
          },
          setSelected: vi.fn(),
        }}
      />,
    );
    const left = screen.getByRole("button", { name: "Left" });

    fireEvent.pointerDown(left, { pointerId: 42 });
    fireEvent.pointerUp(left, { pointerId: 42 });

    expect(calls).toEqual(["move-on", "left-down", "left-up", "move-off"]);
  });
});

describe("TrackpadMode two-finger mode", () => {
  it("shows an isolated Scroll and Zoom switch when Pinch zoom is enabled", () => {
    const onTouchStart = vi.fn();
    const onTwoFingerModeChange = vi.fn();
    const view = render(
      <TrackpadMode
        {...baseProps}
        onTouchStart={onTouchStart}
        onTwoFingerModeChange={onTwoFingerModeChange}
        trackpadSettings={{ ...defaultTrackpadSettings, zoomGestures: true }}
      />,
    );
    const scrollButton = screen.getByRole("button", {
      name: "Two-finger mode: Scroll. Switch to Zoom",
    });

    fireEvent.touchStart(scrollButton, {
      targetTouches: [{ identifier: 1, clientX: 20, clientY: 20 }],
    });
    fireEvent.touchEnd(scrollButton, { targetTouches: [] });
    fireEvent.click(scrollButton);

    expect(onTouchStart).not.toHaveBeenCalled();
    expect(onTwoFingerModeChange).toHaveBeenCalledExactlyOnceWith("zoom");

    view.rerender(
      <TrackpadMode
        {...baseProps}
        onTwoFingerModeChange={onTwoFingerModeChange}
        trackpadSettings={{ ...defaultTrackpadSettings, zoomGestures: true }}
        twoFingerMode="zoom"
      />,
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Two-finger mode: Zoom. Switch to Scroll" }),
    );
    expect(onTwoFingerModeChange).toHaveBeenLastCalledWith("scroll");
  });

  it("hides the switch when Pinch zoom is disabled", () => {
    render(<TrackpadMode {...baseProps} />);

    expect(
      screen.queryByRole("button", { name: "Two-finger mode: Scroll. Switch to Zoom" }),
    ).toBeNull();
  });
});

describe("TrackpadMode click buttons", () => {
  it.each([false, true])(
    "releases an uncaptured button when the pointer leaves in expanded=%s",
    (isExpanded) => {
      const onMouseButtonDown = vi.fn();
      const onMouseButtonUp = vi.fn();
      render(
        <TrackpadMode
          {...baseProps}
          isExpanded={isExpanded}
          {...{ onMouseButtonDown, onMouseButtonUp }}
        />,
      );
      const left = screen.getByRole("button", { name: "Left" });
      fireEvent.pointerDown(left, { button: 0, pointerId: 9, pointerType: "mouse" });
      fireEvent.pointerOut(left, { pointerId: 9, pointerType: "mouse" });
      expect(onMouseButtonDown).toHaveBeenCalledExactlyOnceWith("left");
      expect(onMouseButtonUp).toHaveBeenCalledExactlyOnceWith("left");
    },
  );
  it("renders left then right by default", () => {
    render(<TrackpadMode {...baseProps} />);

    const buttons = screen.getAllByRole("button", { name: /left|right/i });

    expect(buttons.map((button) => button.textContent)).toEqual(["Left", "Right"]);
  });

  it("renders right then left for left-handed layout", () => {
    render(
      <TrackpadMode
        {...baseProps}
        trackpadSettings={{ ...defaultTrackpadSettings, leftHandedButtons: true }}
      />,
    );

    const buttons = screen.getAllByRole("button", { name: /left|right/i });

    expect(buttons.map((button) => button.textContent)).toEqual(["Right", "Left"]);
  });

  it("marks large click button layout", () => {
    render(
      <TrackpadMode
        {...baseProps}
        trackpadSettings={{ ...defaultTrackpadSettings, largeClickButtons: true }}
      />,
    );

    expect(
      document.querySelector(".trackpad-mode")?.classList.contains("large-click-buttons"),
    ).toBe(true);
  });

  it("sends button down and up so buttons can be held while moving", () => {
    const onMouseButtonDown = vi.fn();
    const onMouseButtonUp = vi.fn();
    render(
      <TrackpadMode
        {...baseProps}
        onMouseButtonDown={onMouseButtonDown}
        onMouseButtonUp={onMouseButtonUp}
      />,
    );

    const leftButton = screen.getByRole("button", { name: "Left" });
    fireEvent.pointerDown(leftButton, { pointerId: 7 });
    fireEvent.pointerUp(leftButton, { pointerId: 7 });

    expect(onMouseButtonDown).toHaveBeenCalledWith("left");
    expect(onMouseButtonUp).toHaveBeenCalledExactlyOnceWith("left");
  });

  it("still sends button events when pointer capture fails", () => {
    const onMouseButtonDown = vi.fn();
    const onMouseButtonUp = vi.fn();
    render(
      <TrackpadMode
        {...baseProps}
        onMouseButtonDown={onMouseButtonDown}
        onMouseButtonUp={onMouseButtonUp}
      />,
    );

    const leftButton = screen.getByRole("button", { name: "Left" });
    leftButton.setPointerCapture = vi.fn(() => {
      throw new DOMException("Pointer capture is unavailable", "InvalidStateError");
    });
    leftButton.hasPointerCapture = vi.fn(() => true);
    leftButton.releasePointerCapture = vi.fn(() => {
      throw new DOMException("Pointer capture was already released", "NotFoundError");
    });

    fireEvent.pointerDown(leftButton, { pointerId: 8 });
    fireEvent.pointerUp(leftButton, { pointerId: 8 });

    expect(onMouseButtonDown).toHaveBeenCalledWith("left");
    expect(onMouseButtonUp).toHaveBeenCalledWith("left");
  });

  it("releases a held button exactly once when the component unmounts", () => {
    const onMouseButtonUp = vi.fn();
    const view = render(<TrackpadMode {...baseProps} onMouseButtonUp={onMouseButtonUp} />);

    fireEvent.pointerDown(screen.getByRole("button", { name: "Left" }), { pointerId: 9 });
    view.unmount();

    expect(onMouseButtonUp).toHaveBeenCalledExactlyOnceWith("left");
  });

  it("releases a held button after pointer capture is lost", () => {
    const onMouseButtonUp = vi.fn();
    render(<TrackpadMode {...baseProps} onMouseButtonUp={onMouseButtonUp} />);
    const leftButton = screen.getByRole("button", { name: "Left" });

    fireEvent.pointerDown(leftButton, { pointerId: 10 });
    fireEvent.lostPointerCapture(leftButton, { pointerId: 10 });

    expect(onMouseButtonUp).toHaveBeenCalledExactlyOnceWith("left");
  });

  it("releases a held button when the window loses focus", () => {
    const onMouseButtonUp = vi.fn();
    render(<TrackpadMode {...baseProps} onMouseButtonUp={onMouseButtonUp} />);

    fireEvent.pointerDown(screen.getByRole("button", { name: "Left" }), { pointerId: 11 });
    fireEvent.blur(window);

    expect(onMouseButtonUp).toHaveBeenCalledExactlyOnceWith("left");
  });

  it("releases a held button when the document becomes hidden", () => {
    const onMouseButtonUp = vi.fn();
    render(<TrackpadMode {...baseProps} onMouseButtonUp={onMouseButtonUp} />);

    fireEvent.pointerDown(screen.getByRole("button", { name: "Left" }), { pointerId: 12 });
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    fireEvent(document, new Event("visibilitychange"));

    expect(onMouseButtonUp).toHaveBeenCalledExactlyOnceWith("left");
  });

  it("does not duplicate releases when several cleanup signals arrive", () => {
    const onMouseButtonUp = vi.fn();
    const view = render(<TrackpadMode {...baseProps} onMouseButtonUp={onMouseButtonUp} />);
    const leftButton = screen.getByRole("button", { name: "Left" });

    fireEvent.pointerDown(leftButton, { pointerId: 13 });
    fireEvent.blur(window);
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    fireEvent(document, new Event("visibilitychange"));
    fireEvent.pointerCancel(leftButton, { pointerId: 13 });
    view.unmount();

    expect(onMouseButtonUp).toHaveBeenCalledExactlyOnceWith("left");
  });

  it("releases each independently held logical button", () => {
    const onMouseButtonUp = vi.fn();
    render(<TrackpadMode {...baseProps} onMouseButtonUp={onMouseButtonUp} />);

    fireEvent.pointerDown(screen.getByRole("button", { name: "Left" }), { pointerId: 14 });
    fireEvent.pointerDown(screen.getByRole("button", { name: "Right" }), { pointerId: 15 });
    fireEvent.blur(window);

    expect(onMouseButtonUp).toHaveBeenCalledTimes(2);
    expect(onMouseButtonUp).toHaveBeenCalledWith("left");
    expect(onMouseButtonUp).toHaveBeenCalledWith("right");
  });

  it("releases a logical button once when multiple pointers own it", () => {
    const onMouseButtonUp = vi.fn();
    render(<TrackpadMode {...baseProps} onMouseButtonUp={onMouseButtonUp} />);
    const leftButton = screen.getByRole("button", { name: "Left" });

    fireEvent.pointerDown(leftButton, { pointerId: 16 });
    fireEvent.pointerDown(leftButton, { pointerId: 17 });
    fireEvent.blur(window);

    expect(onMouseButtonUp).toHaveBeenCalledExactlyOnceWith("left");
  });

  it("does not treat a callback-only rerender as a cleanup boundary", () => {
    const onMouseButtonUp = vi.fn();
    const view = render(
      <TrackpadMode
        {...baseProps}
        onMouseButtonUp={(button) => {
          onMouseButtonUp(button);
        }}
      />,
    );
    const leftButton = screen.getByRole("button", { name: "Left" });
    fireEvent.pointerDown(leftButton, { pointerId: 18 });

    view.rerender(
      <TrackpadMode
        {...baseProps}
        onMouseButtonUp={(button) => {
          onMouseButtonUp(button);
        }}
      />,
    );

    expect(onMouseButtonUp).not.toHaveBeenCalled();
    fireEvent.pointerUp(leftButton, { pointerId: 18 });
    expect(onMouseButtonUp).toHaveBeenCalledExactlyOnceWith("left");
  });

  it("removes its global cleanup listeners on unmount", () => {
    const addWindowListener = vi.spyOn(window, "addEventListener");
    const removeWindowListener = vi.spyOn(window, "removeEventListener");
    const addDocumentListener = vi.spyOn(document, "addEventListener");
    const removeDocumentListener = vi.spyOn(document, "removeEventListener");
    const view = render(<TrackpadMode {...baseProps} />);
    const blurListener = addWindowListener.mock.calls.find(([type]) => type === "blur")?.[1];
    const visibilityListener = addDocumentListener.mock.calls.find(
      ([type]) => type === "visibilitychange",
    )?.[1];

    view.unmount();

    expect(blurListener).toBeTypeOf("function");
    expect(visibilityListener).toBeTypeOf("function");
    expect(removeWindowListener).toHaveBeenCalledWith("blur", blurListener);
    expect(removeDocumentListener).toHaveBeenCalledWith("visibilitychange", visibilityListener);
  });
});

it.each(["touchEnd", "touchCancel"] as const)(
  "returns Gyro movement to the held mouse button after a two-finger %s",
  (end) => {
    const setEngaged = vi.fn();
    const gyro = {
      availability: "ready" as const,
      enableFromUserGesture: vi.fn(),
      engaged: false,
      selected: true,
      setEngaged,
      setSelected: vi.fn(),
    };
    const view = render(<TrackpadMode {...baseProps} gyro={gyro} />);
    const surface = view.container.querySelector(".trackpad-surface")!;
    fireEvent.pointerDown(screen.getByRole("button", { name: "Left" }), {
      pointerId: 1,
      button: 0,
    });
    expect(setEngaged).toHaveBeenLastCalledWith(true);
    const two = [{ identifier: 2 }, { identifier: 3 }];
    fireEvent.touchStart(surface, { touches: two, targetTouches: two });
    expect(setEngaged).toHaveBeenLastCalledWith(false);
    fireEvent[end](surface, { touches: [], targetTouches: [], changedTouches: two });
    expect(setEngaged).toHaveBeenLastCalledWith(true);
  },
);

it.each(["Expand trackpad", "Touch", "Gyro", "Left"])(
  "isolates a canceled %s contact from another trackpad gesture",
  (name) => {
    const cancel = vi.fn();
    render(<TrackpadMode {...baseProps} isExpanded={name === "Left"} onTouchCancel={cancel} />);
    fireEvent.touchCancel(screen.getByRole("button", { name }));
    expect(cancel).not.toHaveBeenCalled();
  },
);

it("does not click through the padding of the movement selector", () => {
  const start = vi.fn();
  render(<TrackpadMode {...baseProps} onTouchStart={start} />);
  fireEvent.touchStart(screen.getByRole("group", { name: "Trackpad movement" }));
  expect(start).not.toHaveBeenCalled();
});
