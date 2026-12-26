import { readConnectedPath, type MediaPath } from "../webrtc/cloudMedia";

type Surface = "Screen View" | "Phone webcam" | "Apps previews" | "Files" | "Terminal";
type Failure = "authorization" | "provider" | "setup" | "transport";

// Volatile counters for this page only. No operation, device, address,
// SDP, frame or per-session history belongs in a diagnostics report.
export class MediaDiagnostics {
  private starts = 0;
  private retries = 0;
  private renewals = 0;
  private changes = 0;
  private received = 0;
  private lastPictureMs: number | null = null;
  private waitingForPicture: number | null = null;
  private firstProgressMs: number | null = null;
  private path: MediaPath = "unknown";
  private sampledAt: number | null = null;
  private elapsed = { direct: 0, relay: 0, unknown: 0 };
  private failures = { authorization: 0, provider: 0, setup: 0, transport: 0 };

  begin(kind: "start" | "retry" | "renewal") {
    this.waitingForPicture = performance.now();
    if (kind === "retry") {
      this.retries++;
    } else if (kind === "renewal") {
      this.renewals++;
    } else {
      this.starts++;
    }
  }

  failed(reason: Failure) {
    this.failures[reason]++;
  }

  picture(elapsedMs: number) {
    this.waitingForPicture = null;
    this.received++;
    this.lastPictureMs = Math.max(0, Math.round(elapsedMs));
    this.firstProgressMs = null;
  }

  firstPicture() {
    if (this.waitingForPicture !== null) {
      this.picture(performance.now() - this.waitingForPicture);
    }
  }

  progressing(elapsedMs: number) {
    this.firstProgressMs ??= Math.max(0, Math.round(elapsedMs));
  }

  sample(path: MediaPath, now: number) {
    if (this.sampledAt !== null) {
      const interval = Math.max(0, now - this.sampledAt);
      this.elapsed[this.path] += Math.min(interval, 5000);
      this.elapsed.unknown += Math.max(0, interval - 5000);
      if (path !== this.path && this.path !== "unknown" && path !== "unknown") {
        this.changes++;
      }
    }
    this.path = path;
    this.sampledAt = now;
  }

  stop(now: number) {
    this.waitingForPicture = null;
    if (this.sampledAt !== null) {
      this.sample("unknown", now);
    }
    this.sampledAt = null;
  }

  summary() {
    if (!(this.starts + this.retries + this.renewals)) {
      return "";
    }
    const time = (ms: number) => (ms / 1000).toFixed(1);
    const detail = [
      this.starts + " starts",
      this.retries + " retries",
      this.renewals + " renewals",
      this.changes + " route changes",
      time(this.elapsed.direct) + " s direct",
      time(this.elapsed.relay) + " s TURN",
      time(this.elapsed.unknown) + " s unknown",
    ];
    if (this.lastPictureMs !== null) {
      detail.push(this.received + " first pictures", "last in " + this.lastPictureMs + " ms");
    }
    if (this.firstProgressMs !== null) {
      detail.push("advancing in " + this.firstProgressMs + " ms");
    }
    for (const [reason, count] of Object.entries(this.failures)) {
      if (count) {
        detail.push(count + " " + reason + " failures");
      }
    }
    return detail.join(" · ");
  }
}

// Data channels have no video statistics poll. Read only the chosen route
// while the connection is live, with at most one outstanding read per peer.
export function observeDataRoute(
  surface: "Files" | "Terminal" | "Apps previews",
  peer: RTCPeerConnection,
  signal: AbortSignal,
  kind: "start" | "retry" | "renewal" = "start",
) {
  const diagnostics = mediaDiagnostics(surface);
  diagnostics.begin(kind);
  let timer: number | undefined;
  let busy = false;
  const observe = async () => {
    if (signal.aborted || busy) {
      return;
    }
    window.clearTimeout(timer);
    if (peer.connectionState !== "connected") {
      if (peer.connectionState === "failed") {
        diagnostics.failed("transport");
      }
      diagnostics.sample("unknown", performance.now());
      return;
    }
    busy = true;
    const path = await readConnectedPath(peer, signal);
    busy = false;
    if (signal.aborted) {
      return;
    }
    diagnostics.sample(path, performance.now());
    timer = window.setTimeout(() => void observe(), 4000);
  };
  const changed = () => void observe();
  peer.addEventListener("connectionstatechange", changed, { signal });
  signal.addEventListener(
    "abort",
    () => {
      window.clearTimeout(timer);
      diagnostics.stop(performance.now());
    },
    { once: true },
  );
  changed();
}

const local = new Map<Surface, MediaDiagnostics>();
export function mediaDiagnostics(surface: Surface) {
  let diagnostics = local.get(surface);
  if (!diagnostics) {
    diagnostics = new MediaDiagnostics();
    local.set(surface, diagnostics);
  }
  return diagnostics;
}

export function localMediaRows() {
  return [...local]
    .map(([label, item]) => ({ label, value: item.summary() }))
    .filter((row) => row.value);
}
