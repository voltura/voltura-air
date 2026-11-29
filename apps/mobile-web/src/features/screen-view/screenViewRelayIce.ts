const bundleMid = "0";
const maximumCandidates = 24;
const candidateWindowMs = 10_000;

export function hasScreenViewRelayIceBundle(sdp: string): boolean {
  return /^a=group:BUNDLE 0(?:\s|$)/m.test(sdp);
}

export function canTrickleScreenViewRelayAnswer(sdp: string): boolean {
  const description = readRelayIceDescription(sdp);
  return (
    description !== null &&
    description.bundled.length > 0 &&
    new Set(description.candidates).size <= maximumCandidates &&
    description.candidates.every((candidate) => isRelayRoute(candidate, description.ufrag))
  );
}

function readRelayIceDescription(sdp: string) {
  const sections = sdp.split(/^m=/m);
  const bundle = sections.find(
    (section) => section.startsWith("video ") && /^a=mid:0\r?$/m.test(section),
  );
  const lines = sdp.split(/\r?\n/).map((line) => line.trim());
  const ufragPrefix = "a=ice-ufrag:";
  const ufrags = new Set(
    lines
      .filter((line) => line.startsWith(ufragPrefix))
      .map((line) => line.slice(ufragPrefix.length)),
  );
  const [ufrag] = ufrags;
  if (!bundle || !hasScreenViewRelayIceBundle(sections[0] ?? "") || ufrags.size !== 1 || !ufrag) {
    return null;
  }
  return {
    ufrag,
    candidates: candidateValues(lines),
    bundled: candidateValues(bundle.split(/\r?\n/).map((line) => line.trim())),
  };
}

function candidateValues(lines: string[]): string[] {
  return lines.filter((line) => /^a=candidate:/i.test(line)).map((line) => line.slice(2));
}

function isRelayRoute(candidate: string, ufrag: string): boolean {
  if (candidate.length > 1024 || !/^[ -~]+$/u.test(candidate)) {
    return false;
  }
  const fields = candidate.split(/ +/);
  const [foundation, component, protocol, priority, address, port, type, relay] = fields;
  if (
    !foundation?.startsWith("candidate:") ||
    foundation.length === "candidate:".length ||
    component !== "1" ||
    protocol?.toLowerCase() !== "udp" ||
    type !== "typ" ||
    relay !== "relay" ||
    fields.length % 2 !== 0 ||
    !/^\d+$/u.test(priority ?? "") ||
    Number(priority) > 0xffffffff ||
    !/^\d+$/u.test(port ?? "") ||
    Number(port) === 0 ||
    Number(port) > 65_535 ||
    !isLiteralIceAddress(address ?? "")
  ) {
    return false;
  }
  for (let index = 8; index < fields.length; index += 2) {
    if (fields[index] === "ufrag" && fields[index + 1] !== ufrag) {
      return false;
    }
  }
  return true;
}

function isLiteralIceAddress(address: string): boolean {
  if (address.includes(":")) {
    if (!/^[\da-f:.]+$/iu.test(address)) {
      return false;
    }
    try {
      return new URL(`http://[${address}]`).hostname.startsWith("[");
    } catch {
      return false;
    }
  }
  const octets = address.split(".");
  return (
    octets.length === 4 &&
    octets.every((octet) => /^(?:0|[1-9]\d{0,2})$/u.test(octet) && Number(octet) <= 255)
  );
}

export function sendScreenViewRelayCandidates(
  peer: RTCPeerConnection,
  answerSdp: string,
  signal: AbortSignal,
  sendCandidate: (sdpMid: string, candidate: string) => boolean,
): void {
  const initial = readRelayIceDescription(answerSdp);
  const seen = new Set(initial?.candidates);
  if (signal.aborted || !initial || seen.size >= maximumCandidates) {
    return;
  }
  const deadline = performance.now() + candidateWindowMs;
  const stop = () => {
    window.clearTimeout(timer);
    peer.removeEventListener("icecandidate", publish);
    peer.removeEventListener("icegatheringstatechange", publish);
    signal.removeEventListener("abort", stop);
  };
  const publish = () => {
    if (signal.aborted || performance.now() >= deadline) {
      stop();
      return;
    }
    // Read the bundled SDP so candidates already signed with the answer and
    // candidates repeated across media sections are never sent again.
    const current = readRelayIceDescription(peer.localDescription?.sdp ?? "");
    const candidates = current?.ufrag === initial.ufrag ? current.bundled : [];
    for (const candidate of candidates) {
      if (seen.has(candidate) || !isRelayRoute(candidate, initial.ufrag)) {
        continue;
      }
      seen.add(candidate);
      if (!sendCandidate(bundleMid, candidate) || seen.size >= maximumCandidates) {
        stop();
        return;
      }
    }
    if (peer.iceGatheringState === "complete") {
      stop();
    }
  };
  const timer = window.setTimeout(stop, candidateWindowMs);
  peer.addEventListener("icecandidate", publish);
  peer.addEventListener("icegatheringstatechange", publish);
  signal.addEventListener("abort", stop, { once: true });
  publish();
}
