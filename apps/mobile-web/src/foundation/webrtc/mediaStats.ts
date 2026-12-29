export const statsResponseTimeoutMs = 4_000;

function statsDeadline() {
  if (typeof Promise.withResolvers === "function") {
    return Promise.withResolvers<null>();
  }
  // WebRTC also runs on older phones without the ES2024 promise factory.
  let resolve!: (value: null) => void;
  const promise = new Promise<null>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

// getStats cannot be cancelled. Callers await one reading at a time, but may
// replace one expired native request. Two unresolved calls stop further work
// on this reader until one settles. A late result only frees its slot.
export function createMediaStatsReader(signal: AbortSignal) {
  let pending = 0;
  const settled = () => {
    pending--;
  };
  return async (query: () => Promise<RTCStatsReport>, timeout = statsResponseTimeoutMs) => {
    if (signal.aborted || pending >= 2) {
      return null;
    }
    const expires = performance.now() + timeout;
    const reading = query();
    pending++;
    void reading.then(settled, settled);
    const deadline = statsDeadline();
    const cancel = () => deadline.resolve(null);
    const timer = window.setTimeout(cancel, timeout);
    signal.addEventListener("abort", cancel, { once: true });
    try {
      const report = await Promise.race([reading, deadline.promise]);
      return signal.aborted || performance.now() >= expires ? null : report;
    } finally {
      window.clearTimeout(timer);
      signal.removeEventListener("abort", cancel);
    }
  };
}
