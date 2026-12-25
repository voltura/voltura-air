import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { useScreenWakeLock } from "../platform/useScreenWakeLock";
import {
  getGyroInitialAvailability,
  GyroMotionProcessor,
  requestGyroPermission,
  type GyroActivationRequest,
  type GyroAvailability,
} from "./gyroMouse";

interface UseGyroMouseOptions {
  activationRequest?: GyroActivationRequest | null;
  onActivationConsumed?: (requestId: number) => void;
  connected: boolean;
  enabledSurface: boolean;
  onMove: (dx: number, dy: number) => void;
  onSelectedChange: (selected: boolean) => void;
  onStop: () => void;
  sessionKey: number;
  sensitivity: number;
}

const motionSilenceTimeoutMs = 1800;

export function useGyroMouse({
  activationRequest,
  onActivationConsumed,
  connected,
  enabledSurface,
  onMove,
  onSelectedChange,
  onStop,
  sensitivity,
  sessionKey,
}: UseGyroMouseOptions) {
  const [selected, setSelectedState] = useState(false);
  const [availability, setAvailability] = useState<GyroAvailability>(getGyroInitialAvailability);
  const [engaged, setEngagedState] = useState(false);
  const [listenerGeneration, setListenerGeneration] = useState(0);
  const [motionAllowed, setMotionAllowed] = useState(false);
  const [processor] = useState(() => new GyroMotionProcessor());
  const engagedRef = useRef(false);
  const dataTimerRef = useRef<number | null>(null);
  const lastActivationIdRef = useRef(0);
  const permissionAttemptRef = useRef(0);
  const sensorOwnerRef = useRef(0);
  const onSelectedChangeRef = useRef(onSelectedChange);
  const onStopRef = useRef(onStop);
  const emitMove = useEffectEvent(onMove);
  const getSensitivity = useEffectEvent(() => sensitivity / 100);

  useEffect(() => {
    onSelectedChangeRef.current = onSelectedChange;
    onStopRef.current = onStop;
  }, [onSelectedChange, onStop]);

  const setSelected = useCallback(
    (next: boolean) => {
      setSelectedState(next);
      onSelectedChangeRef.current(next);
      if (!next) {
        permissionAttemptRef.current += 1;
        sensorOwnerRef.current += 1;
        engagedRef.current = false;
        setEngagedState(false);
        processor.resetMapping();
        onStopRef.current();
      }
    },
    [processor],
  );

  const finishPermission = useCallback(
    (permission: Promise<boolean>) => {
      const attempt = ++permissionAttemptRef.current;
      return permission
        .catch(() => false)
        .then((granted) => {
          if (attempt !== permissionAttemptRef.current) {
            return;
          }
          if (!granted) {
            setMotionAllowed(false);
            const initial = getGyroInitialAvailability();
            setAvailability(initial === "ready" ? "denied" : initial);
            setSelected(true);
            return;
          }
          processor.resetAll();
          setMotionAllowed(true);
          setAvailability("ready");
          setListenerGeneration((current) => current + 1);
          setSelected(true);
        });
    },
    [processor, setSelected],
  );

  const enableFromUserGesture = useCallback(() => {
    if (connected && enabledSurface && document.visibilityState !== "hidden") {
      void finishPermission(requestGyroPermission());
    }
  }, [connected, enabledSurface, finishPermission]);

  useEffect(() => {
    if (!activationRequest || activationRequest.id === lastActivationIdRef.current) {
      return;
    }
    lastActivationIdRef.current = activationRequest.id;
    onActivationConsumed?.(activationRequest.id);
    if (connected && enabledSurface && document.visibilityState !== "hidden") {
      void finishPermission(activationRequest.permission);
    }
  }, [activationRequest, connected, enabledSurface, finishPermission, onActivationConsumed]);

  useEffect(() => {
    if (!selected || !motionAllowed || !connected || !enabledSurface) {
      return;
    }
    const owner = sensorOwnerRef.current;
    const stillOwnsSensors = () => sensorOwnerRef.current === owner;
    let lastValidMotionAt = Number.NEGATIVE_INFINITY;
    processor.resetMapping();
    let lastSampleAt = performance.now();
    let hasReadySample = false;
    const checkForNoData = () => {
      if (!stillOwnsSensors()) {
        return;
      }
      const remaining = motionSilenceTimeoutMs - (performance.now() - lastSampleAt);
      if (remaining > 0) {
        dataTimerRef.current = window.setTimeout(checkForNoData, remaining);
        return;
      }
      dataTimerRef.current = null;
      setAvailability("no-data");
    };
    const markValid = () => {
      lastSampleAt = performance.now();
      if (!hasReadySample || dataTimerRef.current === null) {
        hasReadySample = true;
        setAvailability("ready");
      }
      dataTimerRef.current ??= window.setTimeout(checkForNoData, motionSilenceTimeoutMs);
    };
    dataTimerRef.current = window.setTimeout(checkForNoData, motionSilenceTimeoutMs);
    const onMotion = (event: DeviceMotionEvent) => {
      if (!stillOwnsSensors()) {
        return;
      }
      const delta = processor.motion(event, 0, getSensitivity(), engagedRef.current);
      if (!delta) {
        return;
      }
      lastValidMotionAt = performance.now();
      markValid();
      if (engagedRef.current && (delta.dx !== 0 || delta.dy !== 0)) {
        emitMove(delta.dx, delta.dy);
      }
    };
    const onOrientation = (event: DeviceOrientationEvent) => {
      if (!stillOwnsSensors()) {
        return;
      }
      const motionIsRecent = performance.now() - lastValidMotionAt < 250;
      const delta = processor.orientation(
        event,
        0,
        getSensitivity(),
        engagedRef.current,
        !motionIsRecent,
      );
      if (!delta) {
        return;
      }
      if (motionIsRecent) {
        return;
      }
      markValid();
      if (engagedRef.current && (delta.dx !== 0 || delta.dy !== 0)) {
        emitMove(delta.dx, delta.dy);
      }
    };
    const reset = () => {
      if (stillOwnsSensors()) {
        processor.resetMapping();
      }
    };
    window.addEventListener("devicemotion", onMotion);
    window.addEventListener("deviceorientation", onOrientation);
    window.addEventListener("orientationchange", reset);
    screen.orientation?.addEventListener("change", reset);
    return () => {
      window.removeEventListener("devicemotion", onMotion);
      window.removeEventListener("deviceorientation", onOrientation);
      window.removeEventListener("orientationchange", reset);
      screen.orientation?.removeEventListener("change", reset);
      if (dataTimerRef.current !== null) {
        window.clearTimeout(dataTimerRef.current);
      }
      dataTimerRef.current = null;
      processor.resetMapping();
    };
  }, [connected, enabledSurface, listenerGeneration, motionAllowed, processor, selected]);

  useScreenWakeLock(selected && motionAllowed && connected && enabledSurface);

  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === "hidden") {
        stop();
      }
    };
    const stop = () => {
      setSelected(false);
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", stop);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", stop);
    };
  }, [setSelected]);

  useLayoutEffect(() => {
    if (!connected || !enabledSurface) {
      return;
    }
    return () => {
      setSelected(false);
    };
  }, [connected, enabledSurface, sessionKey, setSelected]);

  const setEngaged = useCallback(
    (next: boolean) => {
      if (engagedRef.current === next) {
        return;
      }
      engagedRef.current = next;
      setEngagedState(next);
      processor.reset();
    },
    [processor],
  );

  return { availability, enableFromUserGesture, engaged, selected, setEngaged, setSelected };
}
