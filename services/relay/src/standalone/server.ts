import { createServer } from "node:http";
import { WebSocket as NodeWebSocket, WebSocketServer, type RawData, type WebSocket } from "ws";
import {
  decodeEnvelope,
  encodeEnvelope,
  consumeRelayRate,
  canClaimHostCandidate,
  deriveRelaySourceKey,
  hostAuthenticationTimeoutMs,
  maximumDevicesPerRoom,
  maximumBufferedBytes,
  maximumControlMessageBytes,
  maximumPendingDevicesPerRoom,
  maximumPendingDevicesPerSource,
  maximumPendingHostCandidates,
  maximumPendingHostCandidatesPerSource,
  maximumRelayPayloadBytes,
  processHostAuthentication,
  relayClose,
  relayEnvelopeKind,
  routeIdPattern,
  type RelayRateState,
} from "../core/index";
import { parsePort, validateOptionalTurnPublicIp } from "./configuration";
import { createStandaloneRequestListener } from "./http";

interface HostState {
  socket: WebSocket;
  source: string;
  authenticated: boolean;
  authenticationExpiresAt: number;
  authenticationTimer?: NodeJS.Timeout;
  publicKey?: string;
  challenge?: string;
  rate?: RelayRateState;
}
interface DeviceState {
  socket: WebSocket;
  sessionId: Uint8Array;
  sourceKey: Uint8Array;
  authenticated: boolean;
  rate?: RelayRateState;
}
interface RoomState {
  host?: HostState;
  pendingHosts: Set<HostState>;
  devices: Map<string, DeviceState>;
}

const rooms = new Map<string, RoomState>();
const port = parsePort(process.env.RELAY_PORT);
const allowedOrigin = process.env.RELAY_ALLOWED_ORIGIN ?? "https://voltura.se";
const frameTextDecoder = new TextDecoder("utf-8", { fatal: true });
validateOptionalTurnPublicIp(process.env.TURN_PUBLIC_IP);
const server = createServer(
  createStandaloneRequestListener(
    (routeId) => activeHost(rooms.get(routeId)),
    process.env.TURN_SHARED_SECRET,
    process.env.TURN_URLS,
  ),
);
const sockets = new WebSocketServer({ noServer: true, maxPayload: maximumRelayPayloadBytes + 18 });
const awaitingPong = new WeakSet<WebSocket>();
const heartbeat = setInterval(() => {
  for (const socket of sockets.clients) {
    if (socket.readyState !== NodeWebSocket.OPEN) continue;
    if (awaitingPong.has(socket)) {
      socket.terminate();
      continue;
    }
    awaitingPong.add(socket);
    try {
      socket.ping();
    } catch {
      socket.terminate();
    }
  }
}, 30_000).unref();

server.on("upgrade", (request, socket, head) => {
  void handleUpgrade(request, socket, head).catch(() => socket.destroy());
});
server.on("close", () => clearInterval(heartbeat));

async function handleUpgrade(
  request: import("node:http").IncomingMessage,
  socket: import("node:stream").Duplex,
  head: Buffer,
): Promise<void> {
  const url = new URL(request.url ?? "/", "http://relay.local");
  const match = /^\/v1\/(host|device)\/([A-Za-z0-9_-]{22})$/u.exec(url.pathname);
  if (!match) {
    socket.destroy();
    return;
  }
  const role = match[1] as "host" | "device";
  const routeId = match[2]!;
  if (
    !routeIdPattern.test(routeId) ||
    (role === "device" && request.headers.origin !== allowedOrigin)
  ) {
    socket.destroy();
    return;
  }
  const source = request.socket.remoteAddress ?? "unknown";
  const room = rooms.get(routeId) ?? {
    pendingHosts: new Set<HostState>(),
    devices: new Map<string, DeviceState>(),
  };
  if (
    role === "host" &&
    (room.pendingHosts.size >= maximumPendingHostCandidates ||
      pendingHostCount(room, source) >= maximumPendingHostCandidatesPerSource)
  ) {
    socket.destroy();
    return;
  }
  if (role === "device" && !activeHost(room)) {
    socket.destroy();
    return;
  }
  const sourceKey = role === "device" ? await deriveRelaySourceKey(routeId, source) : undefined;
  const pendingDevices = role === "device" ? pendingDeviceCount(room) : 0;
  if (
    role === "device" &&
    (rooms.get(routeId) !== room ||
      !activeHost(room) ||
      room.devices.size - pendingDevices >= maximumDevicesPerRoom ||
      room.devices.size >= maximumDevicesPerRoom + maximumPendingDevicesPerRoom ||
      pendingDevices >= maximumPendingDevicesPerRoom ||
      pendingDeviceCount(room, sourceKey) >= maximumPendingDevicesPerSource)
  ) {
    socket.destroy();
    return;
  }
  sockets.handleUpgrade(request, socket, head, (webSocket) => {
    if (role === "host") rooms.set(routeId, room);
    attach(webSocket, role, routeId, room, source, sourceKey);
  });
}

server.listen(port, "0.0.0.0", () =>
  process.stdout.write(`Voltura Air relay listening on ${port}\n`),
);

function attach(
  socket: WebSocket,
  role: "host" | "device",
  routeId: string,
  room: RoomState,
  source: string,
  sourceKey?: Uint8Array,
): void {
  socket.on("error", () => socket.terminate());
  socket.on("pong", () => awaitingPong.delete(socket));
  if (role === "host") {
    const host: HostState = {
      socket,
      source,
      authenticated: false,
      authenticationExpiresAt: Date.now() + hostAuthenticationTimeoutMs,
    };
    room.pendingHosts.add(host);
    host.authenticationTimer = setTimeout(() => {
      if (room.pendingHosts.has(host) && !host.authenticated)
        socket.close(relayClose.unauthorized, "Host authentication timed out");
    }, hostAuthenticationTimeoutMs);
    host.authenticationTimer.unref();
    socket.on("message", (data, binary) => {
      if (socket.readyState !== NodeWebSocket.OPEN) return;
      if (!host.authenticated) {
        void authenticateHost(data, binary, routeId, host, room).catch(() =>
          socket.close(relayClose.unauthorized, "Host authentication failed"),
        );
        return;
      }
      if (room.host !== host) return;
      const bytes = toBytes(data);
      const rate = consumeRelayRate(host.rate, "host", bytes.length);
      host.rate = rate.state;
      if (!rate.allowed) return socket.close(relayClose.overloaded, "Relay rate limit exceeded");
      const envelope = decodeEnvelope(bytes);
      if (
        !envelope ||
        (envelope.kind !== relayEnvelopeKind.text &&
          envelope.kind !== relayEnvelopeKind.binary &&
          envelope.kind !== relayEnvelopeKind.closeDevice &&
          envelope.kind !== relayEnvelopeKind.authenticated)
      )
        return socket.close(relayClose.invalid, "Invalid relay envelope");
      if (
        (envelope.kind === relayEnvelopeKind.closeDevice ||
          envelope.kind === relayEnvelopeKind.authenticated) &&
        envelope.payload.length !== 0
      )
        return socket.close(relayClose.invalid, "Invalid relay control envelope");
      if (envelope.kind === relayEnvelopeKind.authenticated) {
        const device = room.devices.get(key(envelope.sessionId));
        if (device) device.authenticated = true;
        return;
      }
      const device = room.devices.get(key(envelope.sessionId));
      if (device && device.socket.readyState === NodeWebSocket.OPEN) {
        if (envelope.kind === relayEnvelopeKind.closeDevice) {
          device.socket.close(1000, "Host closed session");
        } else if (envelope.kind === relayEnvelopeKind.text) {
          try {
            sendBounded(device.socket, frameTextDecoder.decode(envelope.payload));
          } catch {
            socket.close(relayClose.invalid, "Invalid relay text");
          }
        } else sendBounded(device.socket, envelope.payload);
      }
    });
    socket.on("close", () => {
      if (host.authenticationTimer) clearTimeout(host.authenticationTimer);
      room.pendingHosts.delete(host);
      if (room.host === host) {
        delete room.host;
        for (const device of room.devices.values())
          device.socket.close(relayClose.unavailable, "Host disconnected");
        room.devices.clear();
      }
      removeEmptyRoom(routeId, room);
    });
    return;
  }

  if (!sourceKey || sourceKey.length !== 16)
    return socket.close(relayClose.invalid, "Relay source identity unavailable");
  const sessionId = crypto.getRandomValues(new Uint8Array(16));
  const sessionKey = key(sessionId);
  const device: DeviceState = { socket, sessionId, sourceKey, authenticated: false };
  room.devices.set(sessionKey, device);
  socket.on("message", (data, binary) => {
    if (socket.readyState !== NodeWebSocket.OPEN || room.devices.get(sessionKey) !== device) return;
    const payload = toBytes(data);
    if (payload.length > maximumRelayPayloadBytes)
      return socket.close(relayClose.tooLarge, "Message is too large");
    const rate = consumeRelayRate(device.rate, "device", payload.length);
    device.rate = rate.state;
    if (!rate.allowed) return socket.close(relayClose.overloaded, "Relay rate limit exceeded");
    const host = activeHost(room);
    if (!host) return socket.close(relayClose.unavailable, "Host unavailable");
    sendBounded(
      host.socket,
      encodeEnvelope(
        sessionId,
        payload,
        binary ? relayEnvelopeKind.binary : relayEnvelopeKind.text,
      ),
    );
  });
  socket.on("close", () => {
    if (room.devices.get(sessionKey) !== device) return;
    room.devices.delete(sessionKey);
    const host = activeHost(room);
    if (host)
      sendBounded(
        host.socket,
        encodeEnvelope(sessionId, new Uint8Array(), relayEnvelopeKind.disconnected),
      );
  });
  const host = activeHost(room);
  if (
    !host ||
    !sendBounded(host.socket, encodeEnvelope(sessionId, sourceKey, relayEnvelopeKind.connected))
  )
    socket.close(relayClose.unavailable, "Host unavailable");
}

async function authenticateHost(
  data: RawData,
  binary: boolean,
  routeId: string,
  host: HostState,
  room: RoomState,
): Promise<void> {
  if (!canUseHostCandidate(room, host))
    return host.socket.close(relayClose.conflict, "Host authentication superseded or expired");
  if (binary) return host.socket.close(relayClose.invalid, "Host authentication requires text");
  if (toBytes(data).length > maximumControlMessageBytes) {
    return host.socket.close(relayClose.tooLarge, "Host authentication message is too large");
  }
  const result = await processHostAuthentication(
    routeId,
    data.toString(),
    host.publicKey && host.challenge
      ? { publicKey: host.publicKey, challenge: host.challenge }
      : undefined,
  );
  if (result.kind === "rejected")
    return host.socket.close(relayClose.unauthorized, "Host authentication failed");
  if (!canUseHostCandidate(room, host))
    return host.socket.close(relayClose.conflict, "Host authentication superseded or expired");
  if (result.kind === "challenge") {
    host.publicKey = result.hello.publicKey;
    host.challenge = result.challenge;
  } else {
    const supersededHost = room.host;
    for (const device of room.devices.values())
      device.socket.close(relayClose.unavailable, "Host replaced");
    room.devices.clear();
    host.authenticated = true;
    room.host = host;
    room.pendingHosts.delete(host);
    if (supersededHost && supersededHost !== host)
      supersededHost.socket.close(relayClose.conflict, "Host authentication superseded");
    for (const pending of room.pendingHosts)
      pending.socket.close(relayClose.conflict, "Host authentication superseded");
    room.pendingHosts.clear();
    delete host.challenge;
    if (host.authenticationTimer) clearTimeout(host.authenticationTimer);
    delete host.authenticationTimer;
  }
  host.socket.send(result.response);
}

function activeHost(room: RoomState | undefined): HostState | undefined {
  const host = room?.host;
  return host?.authenticated && host.socket.readyState === NodeWebSocket.OPEN ? host : undefined;
}

function canUseHostCandidate(room: RoomState, host: HostState): boolean {
  return canClaimHostCandidate(
    room.pendingHosts.has(host),
    host.socket.readyState === NodeWebSocket.OPEN,
    host.authenticationExpiresAt,
  );
}

function pendingDeviceCount(room: RoomState, sourceKey?: Uint8Array): number {
  let count = 0;
  for (const device of room.devices.values()) {
    if (
      !device.authenticated &&
      (!sourceKey ||
        (device.sourceKey.length === sourceKey.length &&
          device.sourceKey.every((value, index) => value === sourceKey[index])))
    )
      count++;
  }
  return count;
}

function pendingHostCount(room: RoomState, source: string): number {
  let count = 0;
  for (const host of room.pendingHosts) if (host.source === source) count++;
  return count;
}

function removeEmptyRoom(routeId: string, room: RoomState): void {
  if (
    rooms.get(routeId) === room &&
    !room.host &&
    room.pendingHosts.size === 0 &&
    room.devices.size === 0
  )
    rooms.delete(routeId);
}

function toBytes(data: RawData): Uint8Array {
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  const buffer = Array.isArray(data) ? Buffer.concat(data) : data;
  return new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
}
function key(value: Uint8Array): string {
  return Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString("hex");
}
function sendBounded(socket: WebSocket, value: Uint8Array | string): boolean {
  if (socket.readyState !== NodeWebSocket.OPEN) return false;
  const binary = typeof value !== "string";
  const byteLength = binary ? value.byteLength : Buffer.byteLength(value, "utf8");
  if (socket.bufferedAmount + byteLength > maximumBufferedBytes) {
    socket.close(relayClose.overloaded, "Relay backpressure limit exceeded");
    return false;
  }
  try {
    socket.send(value, { binary });
  } catch {
    socket.terminate();
    return false;
  }
  return true;
}
