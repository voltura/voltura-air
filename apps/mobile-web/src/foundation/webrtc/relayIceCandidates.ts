type RelayMedia = "video" | "application";
const maximumCandidates = 24;
const candidateWindowMs = 10_000;

export function getRelayDataChannelMid(sdp: string): string | null {
  return dataChannelMid(sdp.split(/^m=/m));
}

function dataChannelMid(sections: string[]): string | null {
  const [session, application] = sections;
  if (sections.length !== 2 || !application || session === undefined) {
    return null;
  }
  const [media, ...attributes] = application.split(/\r?\n/).map((line) => line.trim());
  const port = /^application +(\d+) +UDP\/DTLS\/SCTP +webrtc-datachannel$/.exec(media ?? "")?.[1];
  if (!port || Number(port) < 1 || Number(port) > 65535) {
    return null;
  }
  const sessionAttributes = session.split(/\r?\n/).map((line) => line.trim());
  if (sessionAttributes.some((line) => line.startsWith("a=mid:") || /^a=candidate:/i.test(line))) {
    return null;
  }
  const mids = attributes.filter((line) => line.startsWith("a=mid:"));
  const mid = mids[0]?.slice("a=mid:".length);
  if (mids.length !== 1 || !mid || !/^[A-Za-z0-9_.-]{1,16}$/.test(mid)) {
    return null;
  }
  const bundleGroup = /^a=group:BUNDLE(?:\s|$)/;
  if (attributes.some((line) => line.startsWith("m=") || bundleGroup.test(line))) {
    return null;
  }
  const bundles = sessionAttributes.filter((line) => bundleGroup.test(line));
  return bundles.length === 0 || (bundles.length === 1 && bundles[0] === `a=group:BUNDLE ${mid}`)
    ? mid
    : null;
}

export function hasScreenRelayIceBundle(sdp: string): boolean {
  return /^a=group:BUNDLE 0(?:\s|$)/m.test(sdp);
}

export function canTrickleRelayAnswer(sdp: string, media: RelayMedia, mid: string): boolean {
  const description = readRelayIceDescription(sdp, media, mid);
  return (
    description !== null &&
    description.bundled.length > 0 &&
    new Set(description.candidates).size <= maximumCandidates &&
    description.candidates.every((candidate) => isRelayRoute(candidate, description.ufrag))
  );
}

function readRelayIceDescription(sdp: string, media: RelayMedia, mid: string) {
  const sections = sdp.split(/^m=/m);
  const validTransport =
    media === "application"
      ? dataChannelMid(sections) === mid
      : mid === "0" && hasScreenRelayIceBundle(sections[0] ?? "");
  if (!validTransport) {
    return null;
  }
  const bundle = sections.find(
    (section) => section.startsWith(`${media} `) && section.split(/\r?\n/).includes(`a=mid:${mid}`),
  );
  const lines = sdp.split(/\r?\n/).map((line) => line.trim());
  const ufragPrefix = "a=ice-ufrag:";
  const ufrags = new Set(
    lines
      .filter((line) => line.startsWith(ufragPrefix))
      .map((line) => line.slice(ufragPrefix.length)),
  );
  const [ufrag] = ufrags;
  if (!bundle || ufrags.size !== 1 || !ufrag) {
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

export function sendRelayCandidates(
  peer: RTCPeerConnection,
  answerSdp: string,
  media: RelayMedia,
  mid: string,
  signal: AbortSignal,
  sendCandidate: (sdpMid: string, candidate: string) => boolean,
): void {
  const initial = readRelayIceDescription(answerSdp, media, mid);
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
    const current = readRelayIceDescription(peer.localDescription?.sdp ?? "", media, mid);
    const candidates = current?.ufrag === initial.ufrag ? current.bundled : [];
    for (const candidate of candidates) {
      if (seen.has(candidate) || !isRelayRoute(candidate, initial.ufrag)) {
        continue;
      }
      seen.add(candidate);
      if (!sendCandidate(mid, candidate) || seen.size >= maximumCandidates) {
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
