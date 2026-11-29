import { act, renderHook, waitFor } from "@testing-library/react";
import { useLayoutEffect } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useGyroMouse } from "./useGyroMouse";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
});

describe("useGyroMouse lifecycle", () => {
  it("cancels a pending Gyro activation when the page leaves while visible", async () => {
    let resolve!: (value: boolean) => void;
    const activationRequest = {
      id: 100,
      permission: new Promise<boolean>((done) => {
        resolve = done;
      }),
    };
    const { result } = renderHook(() =>
      useGyroMouse({
        activationRequest,
        connected: true,
        enabledSurface: true,
        onMove: vi.fn(),
        onSelectedChange: vi.fn(),
        onStop: vi.fn(),
        sensitivity: 100,
        sessionKey: 1,
      }),
    );
    act(() => {
      window.dispatchEvent(new Event("pagehide"));
    });
    await act(async () => {
      resolve(true);
      await activationRequest.permission;
    });
    expect(result.current.selected).toBe(false);
  });

  it("preserves permission-denied guidance without allocating sensor timers or a wake lock", async () => {
    vi.useFakeTimers();
    const request = vi.fn(() => Promise.resolve({ release: vi.fn(() => Promise.resolve()) }));
    vi.stubGlobal("navigator", { wakeLock: { request } });
    vi.stubGlobal("isSecureContext", true);
    const listener = vi.spyOn(window, "addEventListener");
    const activationRequest = { id: 10, permission: Promise.resolve(false) };
    const { result } = renderHook(() =>
      useGyroMouse({
        activationRequest,
        connected: true,
        enabledSurface: true,
        onMove: vi.fn(),
        onSelectedChange: vi.fn(),
        onStop: vi.fn(),
        sensitivity: 100,
        sessionKey: 1,
      }),
    );
    await act(async () => {
      await Promise.resolve();
    });
    expect(result.current.availability).toBe("denied");
    act(() => {
      vi.advanceTimersByTime(2_000);
    });
    expect(result.current.availability).toBe("denied");
    expect(listener.mock.calls.some(([type]) => type === "devicemotion")).toBe(false);
    expect(request).not.toHaveBeenCalled();
  });
  it("does not turn Gyro off for a benign mobile window blur", async () => {
    let resolvePermission: ((granted: boolean) => void) | null = null;
    const permission = new Promise<boolean>((resolve) => {
      resolvePermission = resolve;
    });
    const view = renderHook(() =>
      useGyroMouse({
        activationRequest: { id: 6, permission },
        connected: true,
        enabledSurface: true,
        onMove: vi.fn(),
        onSelectedChange: vi.fn(),
        onStop: vi.fn(),
        sensitivity: 100,
        sessionKey: 1,
      }),
    );

    await act(async () => {
      resolvePermission?.(true);
      await permission;
    });
    await waitFor(() => {
      expect(view.result.current.selected).toBe(true);
    });

    act(() => {
      window.dispatchEvent(new Event("blur"));
    });
    expect(view.result.current.selected).toBe(true);
  });

  it("does not reactivate after a pending permission request is cancelled", async () => {
    let resolvePermission: ((granted: boolean) => void) | null = null;
    const permission = new Promise<boolean>((resolve) => {
      resolvePermission = resolve;
    });
    const view = renderHook(() =>
      useGyroMouse({
        activationRequest: { id: 7, permission },
        connected: true,
        enabledSurface: true,
        onMove: vi.fn(),
        onSelectedChange: vi.fn(),
        onStop: vi.fn(),
        sensitivity: 100,
        sessionKey: 1,
      }),
    );

    act(() => {
      view.result.current.setSelected(false);
    });
    await act(async () => {
      resolvePermission?.(true);
      await permission;
    });

    expect(view.result.current.selected).toBe(false);
  });

  it("moves only while engaged and cleans listeners and wake lock when its surface closes", async () => {
    const release = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, "wakeLock", {
      configurable: true,
      value: { request: vi.fn(() => Promise.resolve({ release })) },
    });
    const removeWindowListener = vi.spyOn(window, "removeEventListener");
    const onMove = vi.fn();
    const onSelectedChange = vi.fn();
    const onStop = vi.fn();
    const activationRequest = { id: 1, permission: Promise.resolve(true) };
    const view = renderHook(
      ({ enabledSurface }) =>
        useGyroMouse({
          activationRequest,
          connected: true,
          enabledSurface,
          onMove,
          onSelectedChange,
          onStop,
          sensitivity: 100,
          sessionKey: 1,
        }),
      { initialProps: { enabledSurface: true } },
    );
    await waitFor(() => {
      expect(view.result.current.selected).toBe(true);
    });

    act(() => {
      window.dispatchEvent(sensorEvent("devicemotion", 0));
      window.dispatchEvent(sensorEvent("devicemotion", 20));
    });
    expect(onMove).not.toHaveBeenCalled();

    act(() => {
      view.result.current.setEngaged(true);
      window.dispatchEvent(sensorEvent("devicemotion", 40));
      window.dispatchEvent(sensorEvent("devicemotion", 60));
    });
    expect(onMove).toHaveBeenCalled();

    view.rerender({ enabledSurface: false });
    await waitFor(() => {
      expect(view.result.current.selected).toBe(false);
    });
    expect(removeWindowListener.mock.calls.some(([type]) => type === "devicemotion")).toBe(true);
    await waitFor(() => {
      expect(release).toHaveBeenCalled();
    });
    expect(onSelectedChange).toHaveBeenLastCalledWith(false);
  });

  it("applies sensitivity changes without rebuilding active sensor subscriptions or losing a sample", async () => {
    const addListener = vi.spyOn(window, "addEventListener");
    const removeListener = vi.spyOn(window, "removeEventListener");
    const onMove = vi.fn();
    const activationRequest = { id: 101, permission: Promise.resolve(true) };
    const view = renderHook(
      ({ sensitivity }) =>
        useGyroMouse({
          activationRequest,
          connected: true,
          enabledSurface: true,
          onMove,
          onSelectedChange: vi.fn(),
          onStop: vi.fn(),
          sensitivity,
          sessionKey: 1,
        }),
      { initialProps: { sensitivity: 100 } },
    );
    await waitFor(() => expect(view.result.current.selected).toBe(true));
    act(() => {
      view.result.current.setEngaged(true);
      window.dispatchEvent(sensorEvent("devicemotion", 10));
      window.dispatchEvent(sensorEvent("devicemotion", 30));
    });
    expect(onMove).toHaveBeenCalledOnce();
    const originalDx = Number(onMove.mock.calls[0]?.[0]);
    view.rerender({ sensitivity: 200 });
    act(() => {
      window.dispatchEvent(sensorEvent("devicemotion", 50));
    });
    expect(onMove).toHaveBeenCalledTimes(2);
    expect(Number(onMove.mock.calls[1]?.[0])).toBeGreaterThan(originalDx * 2);
    expect(addListener.mock.calls.filter(([type]) => type === "devicemotion")).toHaveLength(1);
    expect(removeListener.mock.calls.some(([type]) => type === "devicemotion")).toBe(false);
  });

  it("turns off on visibility loss and connection-session replacement", async () => {
    const onSelectedChange = vi.fn();
    const onStop = vi.fn();
    const activationRequest = { id: 2, permission: Promise.resolve(true) };
    const view = renderHook(
      ({ sessionKey }) =>
        useGyroMouse({
          activationRequest,
          connected: true,
          enabledSurface: true,
          onMove: vi.fn(),
          onSelectedChange,
          onStop,
          sensitivity: 100,
          sessionKey,
        }),
      { initialProps: { sessionKey: 1 } },
    );
    await waitFor(() => {
      expect(view.result.current.selected).toBe(true);
    });

    view.rerender({ sessionKey: 2 });
    await waitFor(() => {
      expect(view.result.current.selected).toBe(false);
    });

    act(() => {
      view.result.current.enableFromUserGesture();
    });
    await waitFor(() => {
      expect(view.result.current.selected).toBe(true);
    });
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(view.result.current.selected).toBe(false);
  });

  it("retires gyro samples before the new paired session's layout effects run", async () => {
    const original = vi.fn();
    const replacement = vi.fn();
    const activationRequest = { id: 77, permission: Promise.resolve(true) };
    const view = renderHook(
      ({ sessionKey }) => {
        const gyro = useGyroMouse({
          activationRequest,
          connected: true,
          enabledSurface: true,
          onMove: sessionKey === 1 ? original : replacement,
          onSelectedChange: vi.fn(),
          onStop: vi.fn(),
          sensitivity: 100,
          sessionKey,
        });
        useLayoutEffect(() => {
          if (sessionKey === 2) {
            window.dispatchEvent(sensorEvent("devicemotion", 50));
            window.dispatchEvent(sensorEvent("devicemotion", 70));
          }
        }, [sessionKey]);
        return gyro;
      },
      { initialProps: { sessionKey: 1 } },
    );
    await waitFor(() => expect(view.result.current.selected).toBe(true));
    act(() => {
      view.result.current.setEngaged(true);
      window.dispatchEvent(sensorEvent("devicemotion", 10));
      window.dispatchEvent(sensorEvent("devicemotion", 30));
    });
    expect(original).toHaveBeenCalledOnce();
    view.rerender({ sessionKey: 2 });
    expect(view.result.current.selected).toBe(false);
    expect(original).toHaveBeenCalledOnce();
    expect(replacement).not.toHaveBeenCalled();
  });
});

function sensorEvent(type: string, timeStamp: number): Event {
  const event = new Event(type);
  Object.defineProperties(event, {
    accelerationIncludingGravity: { value: { x: 0, y: 0, z: 9.8 } },
    rotationRate: { value: { alpha: 0, beta: 0, gamma: 30 } },
    timeStamp: { value: timeStamp },
  });
  return event;
}
