import { useCallback, useEffect, useLayoutEffect, useRef, useState, type TouchEvent } from "react";
import type { ConnectionState } from "../connection/connectionTypes";
import {
  GestureRecognizer,
  touchesFromList,
  type TrackpadSettings,
  type TwoFingerMode,
} from "./gestures";
import {
  maxPointerDelta,
  type ClientMessage,
  type InputContext,
  type KeyboardSpecialMessage,
} from "../protocol/messages";
import { triggerHapticFeedback } from "./hapticFeedback";

interface PointerInputOptions {
  send: (payload: ClientMessage) => boolean | void;
  state: ConnectionState;
  sessionKey?: number;
  trackpadSettings: TrackpadSettings;
  twoFingerMode?: TwoFingerMode;
  inputContext?: InputContext | null;
}

interface PendingPointerDelta {
  dx: number;
  dy: number;
  inputContext: InputContext | null;
}

type PointerEmission = Extract<
  ClientMessage,
  {
    type:
      | "pointer.move"
      | "pointer.button"
      | "pointer.wheel"
      | "pointer.zoom"
      | "keyboard.text"
      | "keyboard.special"
      | "audio.mute.toggle"
      | "audio.volume.set"
      | "system.sleep";
  }
>;

export function usePointerInput({
  send,
  state,
  sessionKey,
  trackpadSettings,
  twoFingerMode = "scroll",
  inputContext = "trackpad",
}: PointerInputOptions) {
  const [recognizer] = useState(() => new GestureRecognizer());
  const pointerFrameRef = useRef<number | null>(null);
  const pendingPointerMoveRef = useRef<PendingPointerDelta | null>(null);
  const pendingPointerWheelRef = useRef<PendingPointerDelta | null>(null);
  const sendRef = useRef(send);
  const stateRef = useRef(state);
  const sessionKeyRef = useRef(sessionKey);

  const cancel = useCallback(() => {
    if (pointerFrameRef.current !== null) {
      window.cancelAnimationFrame(pointerFrameRef.current);
      pointerFrameRef.current = null;
    }
    pendingPointerMoveRef.current = null;
    pendingPointerWheelRef.current = null;
    recognizer.cancel();
  }, [recognizer]);

  useLayoutEffect(() => {
    sendRef.current = send;
    stateRef.current = state;
    if (state !== "paired" || sessionKeyRef.current !== sessionKey) {
      cancel();
    }
    sessionKeyRef.current = sessionKey;
  }, [cancel, send, sessionKey, state]);

  useLayoutEffect(() => cancel, [cancel]);

  useEffect(() => {
    const cancelWhenHidden = () => {
      if (document.visibilityState === "hidden") {
        cancel();
      }
    };
    document.addEventListener("visibilitychange", cancelWhenHidden);
    window.addEventListener("blur", cancel);
    window.addEventListener("pagehide", cancel);
    return () => {
      document.removeEventListener("visibilitychange", cancelWhenHidden);
      window.removeEventListener("blur", cancel);
      window.removeEventListener("pagehide", cancel);
    };
  }, [cancel]);

  const isCurrentSession = () =>
    state === "paired" && stateRef.current === "paired" && sessionKeyRef.current === sessionKey;

  const sendPendingPointerDeltas = () => {
    pointerFrameRef.current = null;
    const move = pendingPointerMoveRef.current;
    const wheel = pendingPointerWheelRef.current;
    pendingPointerMoveRef.current = null;
    pendingPointerWheelRef.current = null;

    if (stateRef.current !== "paired") {
      return;
    }

    if (move && (move.dx !== 0 || move.dy !== 0)) {
      sendRef.current({
        type: "pointer.move",
        ...(move.inputContext === null ? {} : { inputContext: move.inputContext }),
        dx: roundDelta(move.dx),
        dy: roundDelta(move.dy),
      });
    }

    if (wheel && (wheel.dx !== 0 || wheel.dy !== 0)) {
      sendRef.current({
        type: "pointer.wheel",
        ...(wheel.inputContext === null ? {} : { inputContext: wheel.inputContext }),
        dx: roundDelta(wheel.dx),
        dy: roundDelta(wheel.dy),
      });
    }
  };

  const schedulePointerDeltaFlush = () => {
    pointerFrameRef.current ??= window.requestAnimationFrame(sendPendingPointerDeltas);
  };

  const flushPendingPointerDeltas = () => {
    if (pointerFrameRef.current !== null) {
      window.cancelAnimationFrame(pointerFrameRef.current);
    }

    if (pendingPointerMoveRef.current || pendingPointerWheelRef.current) {
      sendPendingPointerDeltas();
      return;
    }

    pointerFrameRef.current = null;
  };

  const emit = (payload: PointerEmission) => {
    if (!isCurrentSession()) {
      return false;
    }

    if (payload.type === "pointer.move" || payload.type === "pointer.wheel") {
      const pendingRef =
        payload.type === "pointer.move" ? pendingPointerMoveRef : pendingPointerWheelRef;
      const contextualInput = payload.inputContext ?? inputContext;
      let pending = pendingRef.current;
      if (pending && pending.inputContext !== contextualInput) {
        flushPendingPointerDeltas();
        pending = null;
      }
      pendingRef.current = pending
        ? {
            dx: pending.dx + payload.dx,
            dy: pending.dy + payload.dy,
            inputContext: pending.inputContext,
          }
        : { dx: payload.dx, dy: payload.dy, inputContext: contextualInput };
      schedulePointerDeltaFlush();
      return true;
    }

    flushPendingPointerDeltas();
    if (payload.type === "system.sleep") {
      return sendRef.current(payload) !== false;
    }
    const contextualInput = payload.inputContext ?? inputContext;
    return (
      sendRef.current(
        contextualInput === null ? payload : { ...payload, inputContext: contextualInput },
      ) !== false
    );
  };

  const onTouchStart = (event: TouchEvent<HTMLDivElement>) => {
    event.preventDefault();
    if (isCurrentSession()) {
      recognizer.start(touchesFromList(event.targetTouches), event.timeStamp);
    }
  };

  const onTouchMove = (
    event: TouchEvent<HTMLDivElement>,
    twoFingerModeOverride?: TwoFingerMode,
  ) => {
    event.preventDefault();
    if (!isCurrentSession()) {
      return;
    }
    recognizer
      .move(
        touchesFromList(event.targetTouches),
        event.timeStamp,
        trackpadSettings,
        twoFingerModeOverride ?? twoFingerMode,
      )
      .forEach(emit);
  };

  const onTouchEnd = (event: TouchEvent<HTMLDivElement>, emitEndActions = true) => {
    event.preventDefault();
    if (!isCurrentSession()) {
      return;
    }
    if (!emitEndActions) {
      recognizer.cancel();
      return;
    }
    const outputs = recognizer.end(
      event.timeStamp,
      trackpadSettings,
      touchesFromList(event.changedTouches),
    );
    if (outputs.some((output) => output.type === "pointer.button" && output.action === "click")) {
      triggerHapticFeedback(trackpadSettings);
    }
    outputs.forEach(emit);
  };

  const onTouchCancel = (event: TouchEvent<HTMLDivElement>) => {
    event.preventDefault();
    cancel();
  };

  const sendSpecial = (key: string, modifiers?: string[], context?: InputContext) => {
    return emit({
      type: "keyboard.special",
      key,
      modifiers,
      ...(context ? { inputContext: context } : {}),
    } satisfies KeyboardSpecialMessage);
  };

  const sendText = (text: string, context?: InputContext) =>
    text.length > 0 &&
    emit({ type: "keyboard.text", text, ...(context ? { inputContext: context } : {}) });

  const sleepPc = () => {
    emit({ type: "system.sleep" });
  };

  return {
    cancel,
    emit,
    onTouchCancel,
    onTouchEnd,
    onTouchMove,
    onTouchStart,
    sendSpecial,
    sendText,
    sleepPc,
  };
}

function roundDelta(value: number): number {
  value = Math.max(-maxPointerDelta, Math.min(maxPointerDelta, value));
  const rounded = Math.round(value * 100) / 100;
  return Object.is(rounded, -0) ? 0 : rounded;
}
