export type CloudPolicy = "relay" | "parallel" | "direct";
export type MediaPath = "direct" | "relay" | "unknown";

// This attribute is inside the signed description. Reject unsolicited
// upgrades at the encrypted socket, before lazy feature dispatch.
export function offerPolicy(sdp: string): CloudPolicy | null {
  const markers = sdp.match(/^\s*a=x-air-media:[^\r\n]*/gimu);
  if (!markers) {
    return "relay";
  }
  if (markers.length !== 1) {
    return null;
  }
  const marker = markers[0]?.trim();
  if (!marker || sdp.indexOf(marker) > sdp.indexOf("\nm=")) {
    return null;
  }
  if (marker === "a=x-air-media:parallel-v1") {
    return "parallel";
  }
  if (marker === "a=x-air-media:direct-v1") {
    return "direct";
  }
  return null;
}

export function acceptsMediaOffer(sdp: unknown, negotiated: boolean): boolean {
  if (typeof sdp !== "string") {
    return true;
  }
  const policy = offerPolicy(sdp);
  return policy === "relay" || (negotiated && policy !== null);
}

export function iceConfiguration(
  relay: boolean,
  policy: CloudPolicy | null,
  servers: RTCIceServer[] | null | undefined,
): RTCConfiguration {
  if (!policy || (!relay && policy !== "relay")) {
    throw new Error("Invalid media policy.");
  }
  if (relay && (policy === "direct" ? Boolean(servers?.length) : !servers?.length)) {
    throw new Error("The media route is unavailable.");
  }
  return {
    iceServers:
      policy === "relay"
        ? (servers ?? [])
        : [...(servers ?? []), { urls: "stun:stun.cloudflare.com:3478" }],
    iceTransportPolicy: relay && policy === "relay" ? "relay" : "all",
  };
}

function candidatePath(type: unknown): MediaPath {
  if (type === "relay") {
    return "relay";
  }
  return type === "host" || type === "srflx" || type === "prflx" ? "direct" : "unknown";
}

export function selectedMediaPath(report: RTCStatsReport): MediaPath {
  const paths = new Set<MediaPath>();
  const record = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null;
  const get = (id: unknown): unknown => (typeof id === "string" ? report.get(id) : undefined);
  report.forEach((row: unknown) => {
    if (!record(row) || row.type !== "transport" || !row.selectedCandidatePairId) {
      return;
    }
    const pair = get(row.selectedCandidatePairId);
    if (!record(pair) || pair.type !== "candidate-pair" || pair.state !== "succeeded") {
      paths.add("unknown");
      return;
    }
    const local = get(pair.localCandidateId);
    const remote = get(pair.remoteCandidateId);
    const a = candidatePath(
      record(local) && local.type === "local-candidate" ? local.candidateType : null,
    );
    const b = candidatePath(
      record(remote) && remote.type === "remote-candidate" ? remote.candidateType : null,
    );
    paths.add(
      a === "relay" || b === "relay"
        ? "relay"
        : a === "direct" && b === "direct"
          ? "direct"
          : "unknown",
    );
  });
  return paths.size === 1 ? ([...paths][0] ?? "unknown") : "unknown";
}

export async function readConnectedPath(
  peer: RTCPeerConnection,
  signal: AbortSignal,
): Promise<MediaPath> {
  if (signal.aborted || peer.connectionState !== "connected") {
    return "unknown";
  }
  let timer: number | undefined;
  let cancel: () => void = () => undefined;
  try {
    const timeout = new Promise<MediaPath>((resolve) => {
      cancel = () => resolve("unknown");
      timer = window.setTimeout(cancel, 1_000);
      signal.addEventListener("abort", cancel, { once: true });
    });
    const path = await Promise.race([peer.getStats().then(selectedMediaPath), timeout]);
    return signal.aborted || peer.connectionState !== "connected" ? "unknown" : path;
  } catch {
    return "unknown";
  } finally {
    window.clearTimeout(timer);
    signal.removeEventListener("abort", cancel);
  }
}

// After the grant, a fresh encrypted negotiation is required before using
// TURN. Check both ends of a selected pair and fail closed on missing evidence.
// The PC independently retires its allocation even while the PWA is suspended.
export function guardTurnExpiry(
  peer: RTCPeerConnection,
  deadline: number,
  signal: AbortSignal,
  retire: () => void,
) {
  if (signal.aborted) {
    return;
  }
  const transports = new Set<RTCIceTransport>();
  let stopped = false;
  let timer: number | undefined;
  const stop = () => {
    stopped = true;
    window.clearTimeout(timer);
    signal.removeEventListener("abort", stop);
    for (const transport of transports) {
      transport.removeEventListener("selectedcandidatepairchange", changed);
    }
    transports.clear();
  };
  const expire = () => {
    if (stopped) {
      return;
    }
    stop();
    retire();
  };
  function changed() {
    for (const transport of transports) {
      const pair = transport.getSelectedCandidatePair?.();
      if (
        candidatePath(pair?.local?.type) !== "direct" ||
        candidatePath(pair?.remote?.type) !== "direct"
      ) {
        expire();
        return;
      }
    }
  }
  const inspect = async () => {
    const path = await readConnectedPath(peer, signal);
    if (stopped) {
      return;
    }
    if (path !== "direct") {
      expire();
      return;
    }
    timer = window.setTimeout(() => void inspect(), 1000);
  };
  signal.addEventListener("abort", stop, { once: true });
  timer = window.setTimeout(
    () => {
      const transport = peer.sctp?.transport?.iceTransport;
      if (transport) {
        transports.add(transport);
      }
      for (const item of peer.getTransceivers?.() ?? []) {
        const ice = item.receiver?.transport?.iceTransport ?? item.sender?.transport?.iceTransport;
        if (ice) {
          transports.add(ice);
        }
      }
      for (const ice of transports) {
        ice.addEventListener("selectedcandidatepairchange", changed);
      }
      void inspect();
    },
    Math.max(0, deadline - performance.now()),
  );
}

// Setup may consume a substantial part of a grant. Avoid wall-clock skew
// whenever the provider supplied both timestamps. Old hosts send expiry only.
export function credentialDeadline(
  requestedAt: number,
  expiresAt?: string | null,
  checkedAt?: string | null,
): number | null {
  const expiry = Date.parse(expiresAt ?? "");
  if (!Number.isFinite(expiry)) {
    return null;
  }
  const lifetime = expiry - Date.parse(checkedAt ?? "");
  return lifetime > 0 && lifetime <= 24 * 60 * 60_000
    ? requestedAt + lifetime
    : performance.now() + expiry - Date.now();
}
