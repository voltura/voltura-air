import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  type HTMLAttributes,
  type KeyboardEvent,
  type PointerEvent,
} from "react";
import { isInteractiveRemoteTarget, roundRemoteDelta } from "./remotePointerMath";
import type { RepeatablePressProps } from "./RemoteButton";
import type { RemoteModeId } from "../../../foundation/settings/remoteSettings";

const repeatDelayMs = 400;
const repeatMs = 55;
const trackpadScale = 1.35;
const tapDistance = 8;
const doubleTapMs = 280;
const doubleTapDistance = 24;

interface PointerState {
  id: number;
  startX: number;
  startY: number;
  lastX: number;
  lastY: number;
  maxDistance: number;
}

interface PendingTap {
  timeout: number;
  x: number;
  y: number;
  time: number;
}

interface RemoteInteractionOptions {
  sessionId: string;
  isConnected: boolean;
  mode: RemoteModeId;
  navigationRing: boolean;
  showUtilityPanel: boolean;
  onPointerButtonClick: (button: "left" | "right") => void;
  onPointerMove: (dx: number, dy: number) => void;
  sendSpecial: (key: string, modifiers?: string[]) => void;
}

export function useRemoteInteractions({
  sessionId,
  isConnected,
  mode,
  navigationRing,
  showUtilityPanel,
  onPointerButtonClick,
  onPointerMove,
  sendSpecial,
}: RemoteInteractionOptions) {
  const isKodiMode = mode === "kodi";
  const repeatPointerRef = useRef<number | null>(null);
  const repeatTimeoutRef = useRef<number | null>(null);
  const repeatIntervalRef = useRef<number | null>(null);
  const miniTrackpadPointerRef = useRef<PointerState | null>(null);
  const navigationPanelPointerRef = useRef<PointerState | null>(null);
  const pendingTapRef = useRef<PendingTap | null>(null);

  const stopRepeatingPress = useCallback(() => {
    repeatPointerRef.current = null;
    if (repeatTimeoutRef.current !== null) {
      window.clearTimeout(repeatTimeoutRef.current);
      repeatTimeoutRef.current = null;
    }

    if (repeatIntervalRef.current !== null) {
      window.clearInterval(repeatIntervalRef.current);
      repeatIntervalRef.current = null;
    }
  }, []);

  const clearPendingTap = useCallback(() => {
    if (pendingTapRef.current !== null) {
      window.clearTimeout(pendingTapRef.current.timeout);
      pendingTapRef.current = null;
    }
  }, []);

  const cancelInteractions = useCallback(() => {
    stopRepeatingPress();
    clearPendingTap();
    miniTrackpadPointerRef.current = null;
    navigationPanelPointerRef.current = null;
  }, [clearPendingTap, stopRepeatingPress]);

  useEffect(() => {
    const stopWhenHidden = () => {
      if (document.visibilityState === "hidden") {
        cancelInteractions();
      }
    };
    window.addEventListener("blur", cancelInteractions);
    window.addEventListener("pagehide", cancelInteractions);
    document.addEventListener("visibilitychange", stopWhenHidden);
    return () => {
      window.removeEventListener("blur", cancelInteractions);
      window.removeEventListener("pagehide", cancelInteractions);
      document.removeEventListener("visibilitychange", stopWhenHidden);
    };
  }, [cancelInteractions]);

  useLayoutEffect(
    () => cancelInteractions,
    [cancelInteractions, sessionId, isConnected, mode, navigationRing, showUtilityPanel],
  );

  const finishRepeatingPress = (event: PointerEvent<HTMLButtonElement>) => {
    if (repeatPointerRef.current === event.pointerId) {
      stopRepeatingPress();
    }
  };

  const getRepeatablePressProps = (action: () => void): RepeatablePressProps => ({
    onPointerDown: (event) => {
      if (!isConnected || event.button !== 0) {
        return;
      }

      event.preventDefault();
      capturePointer(event.currentTarget, event.pointerId);
      stopRepeatingPress();
      repeatPointerRef.current = event.pointerId;
      action();
      repeatTimeoutRef.current = window.setTimeout(() => {
        action();
        repeatIntervalRef.current = window.setInterval(action, repeatMs);
      }, repeatDelayMs);
    },
    onPointerUp: finishRepeatingPress,
    onPointerCancel: finishRepeatingPress,
    onPointerLeave: finishRepeatingPress,
    onLostPointerCapture: finishRepeatingPress,
    onClick: (event) => {
      if (isConnected && event.detail === 0) {
        action();
      }
    },
  });

  const queuePointerTap = (x: number, y: number, time: number) => {
    const previousTap = pendingTapRef.current;
    if (
      previousTap &&
      time - previousTap.time <= doubleTapMs &&
      Math.hypot(x - previousTap.x, y - previousTap.y) <= doubleTapDistance
    ) {
      clearPendingTap();
      onPointerButtonClick("right");
      return;
    }

    if (previousTap) {
      clearPendingTap();
      onPointerButtonClick("left");
    }
    pendingTapRef.current = {
      x,
      y,
      time,
      timeout: window.setTimeout(() => {
        pendingTapRef.current = null;
        onPointerButtonClick("left");
      }, doubleTapMs),
    };
  };

  const startPointer = (event: PointerEvent<HTMLDivElement>): PointerState => ({
    id: event.pointerId,
    startX: event.clientX,
    startY: event.clientY,
    lastX: event.clientX,
    lastY: event.clientY,
    maxDistance: 0,
  });

  const movePointer = (event: PointerEvent<HTMLDivElement>, pointer: PointerState) => {
    event.preventDefault();
    const dx = event.clientX - pointer.lastX;
    const dy = event.clientY - pointer.lastY;
    pointer.lastX = event.clientX;
    pointer.lastY = event.clientY;
    pointer.maxDistance = Math.max(
      pointer.maxDistance,
      Math.hypot(event.clientX - pointer.startX, event.clientY - pointer.startY),
    );
    if (Math.abs(dx) >= 0.01 || Math.abs(dy) >= 0.01) {
      onPointerMove(roundRemoteDelta(dx * trackpadScale), roundRemoteDelta(dy * trackpadScale));
    }
  };

  const releaseCapture = (event: PointerEvent<HTMLDivElement>) => {
    try {
      if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
        event.currentTarget.releasePointerCapture?.(event.pointerId);
      }
    } catch {
      // The browser can already have retired capture when pointerup arrives.
    }
  };

  const activateMiniTrackpad = () => {
    if (isKodiMode) {
      clearPendingTap();
      sendSpecial("Enter");
    } else {
      onPointerButtonClick("left");
    }
  };

  const miniTrackpadProps: HTMLAttributes<HTMLDivElement> = {
    onClick: (event) => {
      event.preventDefault();
      if (isConnected && event.detail === 0) {
        activateMiniTrackpad();
      }
    },
    onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => {
      if (!isConnected || (event.key !== "Enter" && event.key !== " ")) {
        return;
      }

      event.preventDefault();
      if (!event.repeat) {
        activateMiniTrackpad();
      }
    },
    onPointerDown: (event) => {
      if (
        !isConnected ||
        event.button !== 0 ||
        miniTrackpadPointerRef.current ||
        navigationPanelPointerRef.current
      ) {
        return;
      }

      event.preventDefault();
      event.stopPropagation();
      capturePointer(event.currentTarget, event.pointerId);
      miniTrackpadPointerRef.current = startPointer(event);
    },
    onPointerMove: (event) => {
      const pointer = miniTrackpadPointerRef.current;
      if (pointer?.id === event.pointerId) {
        event.stopPropagation();
        movePointer(event, pointer);
      }
    },
    onPointerUp: (event) => {
      const pointer = miniTrackpadPointerRef.current;
      if (pointer?.id !== event.pointerId) {
        return;
      }

      event.preventDefault();
      event.stopPropagation();
      miniTrackpadPointerRef.current = null;
      releaseCapture(event);
      if (
        Math.max(
          pointer.maxDistance,
          Math.hypot(event.clientX - pointer.startX, event.clientY - pointer.startY),
        ) <= tapDistance
      ) {
        if (isKodiMode) {
          clearPendingTap();
          sendSpecial("Enter");
        } else {
          queuePointerTap(event.clientX, event.clientY, event.timeStamp);
        }
      }
    },
    onPointerCancel: (event) => {
      if (miniTrackpadPointerRef.current?.id === event.pointerId) {
        event.stopPropagation();
        miniTrackpadPointerRef.current = null;
      }
    },
    onLostPointerCapture: (event) => {
      if (miniTrackpadPointerRef.current?.id === event.pointerId) {
        miniTrackpadPointerRef.current = null;
      }
    },
    onPointerLeave: (event) => {
      if (miniTrackpadPointerRef.current?.id === event.pointerId) {
        event.stopPropagation();
        miniTrackpadPointerRef.current = null;
      }
    },
  };

  const navigationPanelProps: HTMLAttributes<HTMLDivElement> = {
    onPointerDown: (event) => {
      if (
        !isConnected ||
        !navigationRing ||
        miniTrackpadPointerRef.current !== null ||
        navigationPanelPointerRef.current !== null ||
        event.button !== 0 ||
        isInteractiveRemoteTarget(event.target)
      ) {
        return;
      }

      event.preventDefault();
      capturePointer(event.currentTarget, event.pointerId);
      navigationPanelPointerRef.current = startPointer(event);
    },
    onPointerMove: (event) => {
      const pointer = navigationPanelPointerRef.current;
      if (pointer?.id === event.pointerId) {
        movePointer(event, pointer);
      }
    },
    onPointerUp: (event) => {
      const pointer = navigationPanelPointerRef.current;
      if (pointer?.id !== event.pointerId) {
        return;
      }

      event.preventDefault();
      navigationPanelPointerRef.current = null;
      releaseCapture(event);
      if (
        Math.max(
          pointer.maxDistance,
          Math.hypot(event.clientX - pointer.startX, event.clientY - pointer.startY),
        ) <= tapDistance
      ) {
        queuePointerTap(event.clientX, event.clientY, event.timeStamp);
      }
    },
    onPointerCancel: (event) => {
      if (navigationPanelPointerRef.current?.id === event.pointerId) {
        navigationPanelPointerRef.current = null;
      }
    },
    onLostPointerCapture: (event) => {
      if (navigationPanelPointerRef.current?.id === event.pointerId) {
        navigationPanelPointerRef.current = null;
      }
    },
    onPointerLeave: (event) => {
      if (navigationPanelPointerRef.current?.id === event.pointerId) {
        navigationPanelPointerRef.current = null;
      }
    },
  };

  return { getRepeatablePressProps, miniTrackpadProps, navigationPanelProps };
}

function capturePointer(target: HTMLElement, pointerId: number): void {
  try {
    target.setPointerCapture?.(pointerId);
  } catch {
    // Input still works without capture. Leaving the surface ends the press.
  }
}
