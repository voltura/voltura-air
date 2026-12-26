import { useLayoutEffect, useSyncExternalStore } from "react";

// Keep ownership with the feature that knows whether leaving it loses work.
// In particular, Terminal and editor drafts outlive their visible tab.
const listeners = new Set<() => void>();
let holds = 0;

export function appRefreshBlocked() {
  return holds > 0;
}

function subscribe(notify: () => void) {
  listeners.add(notify);
  return () => {
    listeners.delete(notify);
  };
}

export function useRefreshBlocked() {
  return useSyncExternalStore(subscribe, appRefreshBlocked);
}

export function acquireRefreshHold() {
  if (++holds === 1) {
    listeners.forEach((notify) => notify());
  }
  let released = false;
  return () => {
    if (released) {
      return;
    }
    released = true;
    if (--holds === 0) {
      listeners.forEach((notify) => notify());
    }
  };
}

export function useRefreshHold(active: boolean) {
  useLayoutEffect(() => (active ? acquireRefreshHold() : undefined), [active]);
}
