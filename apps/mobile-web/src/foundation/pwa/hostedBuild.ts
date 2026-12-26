export function hostedBuildUrl(base: string, location: Pick<Location, "href">) {
  const current = new URL(location.href);
  if (
    current.protocol !== "https:" ||
    !["/air/app/", "/air/dev-app/"].includes(base) ||
    !current.pathname.startsWith(base)
  ) {
    return null;
  }
  return new URL(base + "web-build-id.txt", current.origin);
}

// A hosted app follows its own publication channel, never a PC's local build.
export async function readHostedBuild(url: URL, signal: AbortSignal) {
  const response = await fetch(url, {
    cache: "no-store",
    credentials: "omit",
    mode: "same-origin",
    redirect: "error",
    referrerPolicy: "no-referrer",
    signal,
  });
  if (
    !response.ok ||
    response.redirected ||
    !response.body ||
    Number(response.headers.get("content-length")) > 130
  ) {
    return null;
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) {
        break;
      }
      if (signal.aborted || value.length + text.length > 130) {
        return null;
      }
      text += decoder.decode(value);
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  const id = text.trim();
  return /^[A-Za-z0-9._-]{1,128}$/u.test(id) ? id : null;
}

export function watchHostedBuild(url: URL, update: (build: string) => void) {
  let timer: number | undefined;
  let request: AbortController | undefined;
  let lastCheck = -Infinity;
  let stopped = false;
  const pointers = new Set<number>();
  const idle = () => {
    window.clearTimeout(timer);
    if (stopped || pointers.size || document.visibilityState !== "visible") {
      return;
    }
    timer = window.setTimeout(
      () => {
        void check();
      },
      Math.max(2_000, lastCheck + 60_000 - performance.now()),
    );
  };
  const check = async () => {
    if (request || stopped || pointers.size || document.visibilityState !== "visible") {
      return;
    }
    lastCheck = performance.now();
    const active = new AbortController();
    request = active;
    const timeout = window.setTimeout(() => active.abort(), 4_000);
    try {
      const id = await readHostedBuild(url, active.signal);
      if (id && !active.signal.aborted && !stopped && document.visibilityState === "visible") {
        update(id);
      }
    } catch {
      // Offline or an older deployment: the existing app remains usable.
    } finally {
      window.clearTimeout(timeout);
      request = undefined;
      if (!stopped && !pointers.size && document.visibilityState === "visible") {
        window.clearTimeout(timer);
        timer = window.setTimeout(idle, 15 * 60_000);
      }
    }
  };
  const activity = (event: Event) => {
    if ("pointerId" in event && typeof event.pointerId === "number") {
      if (event.type === "pointerdown") {
        pointers.add(event.pointerId);
      } else {
        pointers.delete(event.pointerId);
      }
    }
    if (document.visibilityState !== "visible") {
      pointers.clear();
    }
    request?.abort();
    idle();
  };
  const events = [
    "visibilitychange",
    "pointerdown",
    "pointerup",
    "pointercancel",
    "keydown",
    "input",
  ];
  events.forEach((name) => document.addEventListener(name, activity, true));
  idle();
  return () => {
    stopped = true;
    events.forEach((name) => document.removeEventListener(name, activity, true));
    window.clearTimeout(timer);
    request?.abort();
  };
}
