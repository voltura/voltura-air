import { useEffect, useEffectEvent, type PointerEvent as ReactPointerEvent } from "react";

export function captureCustomPointer(event: ReactPointerEvent<HTMLElement>) {
  try {
    event.currentTarget.setPointerCapture?.(event.pointerId);
  } catch {
    // The window release listener remains active even when the browser refuses capture.
  }
}

export function useCustomPointerRelease(release: (pointerId: number) => void) {
  const end = useEffectEvent(release);
  useEffect(() => {
    const finish = (event: PointerEvent) => end(event.pointerId);
    window.addEventListener("pointerup", finish, true);
    window.addEventListener("pointercancel", finish, true);
    return () => {
      window.removeEventListener("pointerup", finish, true);
      window.removeEventListener("pointercancel", finish, true);
    };
  }, []);
}
