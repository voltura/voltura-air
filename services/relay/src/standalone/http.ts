import { createHmac } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  isTurnRequestTimestampFresh,
  maximumControlMessageBytes,
  turnRequestNonceRetentionMs,
} from "../core/index";
import { verifySignature } from "../core/routing";

export function createStandaloneRequestListener(
  getHost: (routeId: string) => { publicKey?: string } | undefined,
  turnSharedSecret: string | undefined,
  configuredTurnUrls: string | undefined,
) {
  const turnUrls = [
    ...new Set(
      (configuredTurnUrls ?? "")
        .split(",")
        .map((value) => value.trim())
        .filter(isTurnUrl),
    ),
  ];
  const usedTurnNonces = new Map<string, number>();
  async function issueTurn(
    request: IncomingMessage,
    response: ServerResponse,
    routeId: string,
  ): Promise<void> {
    const host = getHost(routeId);
    if (!host?.publicKey || !turnSharedSecret || turnUrls.length === 0)
      return json(response, 503, { code: "turn-unavailable" });
    let payload: unknown;
    try {
      const body = await readBody(request);
      if (body === null)
        return json(response, 400, { code: "invalid-request" }, { Connection: "close" });
      payload = JSON.parse(body);
    } catch {
      return json(response, 400, { code: "invalid-request" });
    }
    if (
      !isRecord(payload) ||
      typeof payload.timestamp !== "string" ||
      typeof payload.nonce !== "string" ||
      typeof payload.signature !== "string" ||
      !(
        (Object.keys(payload).length === 3 && payload.purpose === undefined) ||
        (Object.keys(payload).length === 4 &&
          (payload.purpose === "file-transfer" || payload.purpose === "terminal"))
      ) ||
      !isTurnRequestTimestampFresh(payload.timestamp) ||
      !/^[A-Za-z0-9_-]{43}$/u.test(payload.nonce) ||
      !/^[A-Za-z0-9_-]{86}$/u.test(payload.signature)
    )
      return json(response, 401, { code: "unauthorized" });
    const replayKey = `${routeId}:${payload.nonce}`;
    const now = Date.now();
    for (const [nonce, createdAt] of usedTurnNonces)
      if (createdAt < now - turnRequestNonceRetentionMs) usedTurnNonces.delete(nonce);
    if (usedTurnNonces.has(replayKey)) return json(response, 401, { code: "unauthorized" });
    const purpose =
      payload.purpose === "file-transfer" || payload.purpose === "terminal"
        ? payload.purpose
        : undefined;
    const transcript = new TextEncoder().encode(
      purpose
        ? `voltura-air-relay-turn-v2\n${routeId}\n${payload.timestamp}\n${payload.nonce}\n${purpose}`
        : `voltura-air-relay-turn-v1\n${routeId}\n${payload.timestamp}\n${payload.nonce}`,
    );
    if (
      !(await verifySignature(host.publicKey, transcript, payload.signature, routeId)) ||
      usedTurnNonces.has(replayKey)
    )
      return json(response, 401, { code: "unauthorized" });
    if (getHost(routeId) !== host) return json(response, 503, { code: "turn-unavailable" });
    usedTurnNonces.set(replayKey, now);
    const credentialTtlSeconds =
      (purpose === "file-transfer" || purpose === "terminal" ? 60 : 15) * 60;
    const expirySeconds = Math.floor(now / 1000) + credentialTtlSeconds;
    const expiresAt = new Date(expirySeconds * 1000);
    const username = `${expirySeconds}:${routeId}`;
    // Coturn's shared-secret TURN REST credentials require this exact HMAC-SHA1 derivation.
    // This is protocol interoperability, not a general-purpose hash or signature choice.
    // codeql[js/weak-cryptographic-algorithm]
    const credential = createHmac("sha1", turnSharedSecret).update(username).digest("base64");
    json(response, 200, {
      allowed: true,
      forcedQuality: null,
      usageBytes: 0,
      checkedAt: new Date(now).toISOString(),
      usageWarningBytes: null,
      usageCutoffBytes: null,
      expiresAt: expiresAt.toISOString(),
      iceServers: [{ urls: turnUrls, username, credential }],
    });
  }

  return async (request: IncomingMessage, response: ServerResponse) => {
    const url = URL.parse(request.url ?? "/", "http://relay.local");
    if (!url) {
      response.writeHead(400).end();
      return;
    }
    if (request.method === "GET" && url.pathname === "/v1/health") {
      json(response, 200, { service: "standalone", protocol: 1, status: "ok" });
      return;
    }
    const turnMatch = /^\/v1\/turn\/([A-Za-z0-9_-]{22})$/u.exec(url.pathname);
    if (request.method === "POST" && turnMatch) {
      try {
        await issueTurn(request, response, turnMatch[1]!);
      } catch {
        if (response.destroyed) return;
        if (response.headersSent) response.destroy();
        else json(response, 503, { code: "turn-unavailable" });
      }
      return;
    }
    response.writeHead(404).end();
  };
}

async function readBody(request: IncomingMessage): Promise<string | null> {
  const chunks: Buffer[] = [];
  let length = 0;
  // Stop retaining bytes without destroying the socket needed for the rejection response.
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    length += bytes.length;
    if (length > maximumControlMessageBytes) return null;
    chunks.push(bytes);
  }
  return Buffer.concat(chunks, length).toString("utf8");
}

function json(response: ServerResponse, status: number, payload: object, headers = {}): void {
  response.writeHead(status, {
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
    ...headers,
  });
  response.end(JSON.stringify(payload));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function isTurnUrl(value: string): boolean {
  return /^turns?:[^\s,]{1,500}$/u.test(value);
}
