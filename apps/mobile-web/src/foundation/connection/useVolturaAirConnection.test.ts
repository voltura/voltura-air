import { act, renderHook, waitFor } from "@testing-library/react";
import { hmac } from "@noble/hashes/hmac.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPairingKeyMaterial } from "./pairingCredentials";
import { createPcProfile } from "./pcProfiles";
import { connectSecureDirect } from "./secureDirect";
import { getConnectionDiagnostics } from "./connectionDiagnostics";
import {
  shouldClearStoredReconnectKeyForRejection,
  useVolturaAirConnection,
} from "./useVolturaAirConnection";

vi.mock("./secureDirect", () => ({ connectSecureDirect: vi.fn() }));

class MockWebSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  static instances: MockWebSocket[] = [];

  readyState = MockWebSocket.CONNECTING;
  listeners = new Map<
    string,
    ((event: { code?: number; data?: string; reason?: string }) => void)[]
  >();

  constructor(public url: string) {
    MockWebSocket.instances.push(this);
  }

  addEventListener = vi.fn(
    (
      type: string,
      listener: (event: { code?: number; data?: string; reason?: string }) => void,
    ) => {
      this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
    },
  );
  removeEventListener = vi.fn(
    (
      type: string,
      listener: (event: { code?: number; data?: string; reason?: string }) => void,
    ) => {
      this.listeners.set(
        type,
        (this.listeners.get(type) ?? []).filter((candidate) => candidate !== listener),
      );
    },
  );
  close = vi.fn(() => {
    this.readyState = MockWebSocket.CLOSED;
  });
  send = vi.fn();

  dispatch(type: string, event: { code?: number; data?: string; reason?: string } = {}) {
    for (const listener of this.listeners.get(type) ?? []) {
      listener(event);
    }
  }
}

class MockControllerDataChannel extends EventTarget {
  bufferedAmount = 0;
  readyState: RTCDataChannelState = "open";
  send = vi.fn();
  close = vi.fn(() => {
    this.readyState = "closed";
  });

  message(data: string) {
    this.dispatchEvent(new MessageEvent("message", { data }));
  }
}

function dispatchSocketEvent(
  socket: MockWebSocket,
  type: string,
  event: { code?: number; data?: string; reason?: string } = {},
) {
  if (type === "message" && event.data) {
    const frame = JSON.parse(event.data) as Record<string, unknown>;
    if (frame.type === "pair.accepted" && frame.hostIdentity === undefined) {
      event = { ...event, data: JSON.stringify({ ...frame, hostIdentity: testHostIdentity }) };
    }
  }
  act(() => {
    socket.dispatch(type, event);
  });
}

function getSocket(index: number): MockWebSocket {
  const socket = MockWebSocket.instances[index];
  if (!socket) {
    throw new Error(`Expected WebSocket instance ${index}.`);
  }

  return socket;
}

function createStorage(): Storage {
  const items = new Map<string, string>();
  return {
    get length() {
      return items.size;
    },
    clear: () => {
      items.clear();
    },
    getItem: (key: string) => items.get(key) ?? null,
    key: (index: number) => Array.from(items.keys())[index] ?? null,
    removeItem: (key: string) => {
      items.delete(key);
    },
    setItem: (key: string, value: string) => {
      items.set(key, String(value));
    },
  };
}

const testHostIdentity = {
  publicKey:
    "BGsX0fLhLEJH-Lzm5WOkQPJ3A32BLeszoPShOUXYmMKWT-NC4v4af5uO5-tKfA-eFivOM1drMV7Oy7ZAaDe_UfU",
  fingerprint: "aYvqY9xEo0RmP_FCmuoQhA",
};

function pairedPc<T extends { id: string; url: string }>(profile: T) {
  return {
    ...profile,
    hostIdentityFingerprint: testHostIdentity.fingerprint,
    hostIdentityPublicKey: testHostIdentity.publicKey,
  };
}

function authenticateSavedDirectSocket(socket: MockWebSocket) {
  socket.readyState = MockWebSocket.OPEN;
  dispatchSocketEvent(socket, "open");
  dispatchSocketEvent(socket, "message", {
    data: JSON.stringify({ type: "pair.challenge", clientId: "client-a", challenge: "test" }),
  });
  dispatchSocketEvent(socket, "message", {
    data: JSON.stringify({
      type: "pair.accepted",
      clientId: "client-a",
      pcName: "PC A",
      paired: true,
      hostIdentity: testHostIdentity,
    }),
  });
}

function base64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function createTestHostProof(
  token: string,
  hello: { clientId: string; clientNonce: string; reconnectPublicKey: string },
  serverNonce: string,
): string {
  const encoder = new TextEncoder();
  const transcript = [
    "VolturaAir pairing host:v1",
    base64Url(encoder.encode(hello.clientId)),
    hello.clientNonce,
    serverNonce,
    hello.reconnectPublicKey,
    testHostIdentity.publicKey,
    testHostIdentity.fingerprint,
  ].join("\n");
  return base64Url(hmac(sha256, encoder.encode(token), encoder.encode(transcript)));
}

function storeReconnectKey(clientId: string, pcId: string): string {
  const key = createPairingKeyMaterial();
  if (!key) {
    throw new Error("Expected test browser to create reconnect key material.");
  }

  localStorage.setItem(`voltura-air.reconnect-key.${clientId}.${pcId}`, key.privateKey);
  return key.privateKey;
}

beforeEach(() => {
  vi.stubGlobal("localStorage", createStorage());
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({ matches: false })),
  );
  MockWebSocket.instances = [];
  vi.stubGlobal("WebSocket", MockWebSocket);
  vi.mocked(connectSecureDirect).mockReset();
  window.history.pushState(null, "", "/");
});
describe("shouldClearStoredReconnectKeyForRejection", () => {
  it("keeps reconnect keys for token and protocol-shape pairing failures", () => {
    expect(shouldClearStoredReconnectKeyForRejection("stale-token")).toBe(false);
    expect(shouldClearStoredReconnectKeyForRejection("expired-token")).toBe(false);
    expect(shouldClearStoredReconnectKeyForRejection("invalid-token")).toBe(false);
    expect(shouldClearStoredReconnectKeyForRejection("rate-limited")).toBe(false);
    expect(shouldClearStoredReconnectKeyForRejection("invalid-message")).toBe(false);
  });

  it("clears reconnect keys only when the host rejects the registered key", () => {
    expect(shouldClearStoredReconnectKeyForRejection("device-revoked")).toBe(true);
    expect(shouldClearStoredReconnectKeyForRejection("invalid-proof")).toBe(true);
  });
});
describe("useVolturaAirConnection", () => {
  it("does not replace a saved Relay profile merely by opening a Secure Direct pairing link", () => {
    const route = "r".repeat(22);
    const saved = pairedPc(createPcProfile(`https://voltura.se/a/${route}`));
    localStorage.setItem("voltura-air.clientId", "client-a");
    localStorage.setItem("voltura-air.pcProfiles", JSON.stringify([saved]));
    localStorage.setItem("voltura-air.activePcId", saved.id);
    window.history.pushState(null, "", `/air/app/?m=s&r=${route}&v=0.9.2#${"a".repeat(32)}`);

    const first = renderHook(() => useVolturaAirConnection());

    expect(first.result.current.pairedPcs).toEqual([saved]);
    expect(JSON.parse(localStorage.getItem("voltura-air.pcProfiles") ?? "[]")).toEqual([saved]);
    expect(localStorage.getItem("voltura-air.activePcId")).toBe(saved.id);
    first.unmount();

    const refreshed = renderHook(() => useVolturaAirConnection());
    expect(refreshed.result.current.pairedPcs).toEqual([saved]);
    expect(refreshed.result.current.activePc).toEqual(saved);
  });

  it("does not save a fresh hosted candidate when refreshed before acceptance", () => {
    const route = "r".repeat(22);
    window.history.pushState(null, "", `/air/app/?m=s&r=${route}&v=0.9.2#${"a".repeat(32)}`);

    const first = renderHook(() => useVolturaAirConnection());
    expect(first.result.current.pairedPcs).toEqual([]);
    first.unmount();

    const refreshed = renderHook(() => useVolturaAirConnection());
    expect(refreshed.result.current.pairedPcs).toEqual([]);
    expect(refreshed.result.current.activePc).toBeNull();
  });

  it.each(["", "&h=51395"])(
    "does not activate or save an unconfirmed Direct QR host after refreshing %s",
    (hostHint) => {
      window.history.pushState(null, "", `/pair?t=${"a".repeat(32)}&v=1.5.7${hostHint}`);
      const first = renderHook(() => useVolturaAirConnection());
      expect(first.result.current.pairedPcs).toEqual([]);
      expect(new URL(window.location.href).searchParams.has("t")).toBe(false);
      first.unmount();

      const refreshed = renderHook(() => useVolturaAirConnection());
      expect(refreshed.result.current.pairedPcs).toEqual([]);
      expect(refreshed.result.current.activePc).toBeNull();
      expect(MockWebSocket.instances).toHaveLength(0);
    },
  );

  it("restores the last accepted PC when a different Direct QR is refreshed before confirmation", () => {
    const pc = pairedPc(createPcProfile("http://pc.local:51395"));
    localStorage.setItem("voltura-air.clientId", "client-a");
    localStorage.setItem("voltura-air.pcProfiles", JSON.stringify([pc]));
    localStorage.setItem("voltura-air.activePcId", pc.id);
    storeReconnectKey("client-a", pc.id);
    window.history.pushState(null, "", `/pair?t=${"a".repeat(32)}&v=1.5.7&h=51395`);

    const first = renderHook(() => useVolturaAirConnection());
    expect(first.result.current.activePc).toBeNull();
    first.unmount();

    const refreshed = renderHook(() => useVolturaAirConnection());
    expect(refreshed.result.current.pairedPcs).toEqual([pc]);
    expect(refreshed.result.current.activePc).toEqual(pc);
    expect(getSocket(0).url).toBe("ws://pc.local:51395/ws");
  });

  it("keeps Direct device-name confirmation after a fresh app reload with the original token", () => {
    const pairToken = "a".repeat(32);
    window.history.pushState(null, "", `/pair?t=${pairToken}&v=1.5.7&h=51395&refresh=123`);

    const { result } = renderHook(() => useVolturaAirConnection());

    expect(result.current.initialPairing).toEqual({
      pairToken,
      pcUrl: "http://localhost:51395",
    });
    expect(new URL(window.location.href).searchParams.has("t")).toBe(false);
    expect(MockWebSocket.instances).toHaveLength(0);
  });

  it("clears a failed candidate token before reconnecting the saved PC", async () => {
    const pcUrl = "http://pc.local:51395";
    const pc = pairedPc({ customName: false, id: pcUrl, name: "PC", url: pcUrl });
    localStorage.setItem("voltura-air.clientId", "client-a");
    localStorage.setItem("voltura-air.pcProfiles", JSON.stringify([pc]));
    localStorage.setItem("voltura-air.activePcId", pc.id);
    storeReconnectKey("client-a", pc.id);
    const { result } = renderHook(() => useVolturaAirConnection());
    await waitFor(() => {
      expect(MockWebSocket.instances).toHaveLength(1);
    });

    act(() => {
      result.current.pairWithToken("a".repeat(32), "http://candidate.local:51395");
    });
    await waitFor(() => {
      expect(MockWebSocket.instances).toHaveLength(2);
    });
    dispatchSocketEvent(getSocket(1), "error");
    await waitFor(() => {
      expect(MockWebSocket.instances).toHaveLength(3);
    });

    const fallback = getSocket(2);
    fallback.readyState = MockWebSocket.OPEN;
    dispatchSocketEvent(fallback, "open");
    const hello = JSON.parse(fallback.send.mock.calls.at(-1)?.[0] as string) as Record<
      string,
      unknown
    >;
    expect(hello.type).toBe("pair.hello");
    expect(hello).not.toHaveProperty("reconnectPublicKey");
    expect(hello).not.toHaveProperty("clientNonce");
  });

  it("does not restart an in-flight Secure Direct setup for foreground event bursts", async () => {
    const route = "r".repeat(22);
    vi.mocked(connectSecureDirect).mockReturnValue(new Promise(() => undefined));
    const { result } = renderHook(() => useVolturaAirConnection());

    act(() => {
      result.current.pairWithToken("a".repeat(32), `https://voltura.se/s/${route}`);
    });
    await waitFor(() => {
      expect(connectSecureDirect).toHaveBeenCalledTimes(1);
    });
    act(() => {
      window.dispatchEvent(new Event("focus"));
      window.dispatchEvent(new PageTransitionEvent("pageshow"));
      document.dispatchEvent(new Event("visibilitychange"));
    });

    expect(connectSecureDirect).toHaveBeenCalledTimes(1);
  });

  it("does not restart or discard a pending Secure Direct pairing when input is attempted", async () => {
    vi.useFakeTimers();
    try {
      const route = "r".repeat(22);
      vi.mocked(connectSecureDirect).mockReturnValue(new Promise(() => undefined));
      const { result, unmount } = renderHook(() => useVolturaAirConnection());
      act(() => result.current.pairWithToken("a".repeat(32), `https://voltura.se/s/${route}`));

      act(() => {
        expect(result.current.send({ type: "pointer.move", dx: 1, dy: 1 })).toBe(false);
      });
      await act(() => vi.advanceTimersByTimeAsync(1200));

      expect(connectSecureDirect).toHaveBeenCalledTimes(1);
      expect(result.current.state).toBe("connecting");
      expect(result.current.lastConnectionError).toBeNull();
      unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not discard a pairing while its WebSocket is still opening", () => {
    const { result } = renderHook(() => useVolturaAirConnection());
    act(() => result.current.pairWithToken("a".repeat(32), "http://pc.local:51395"));
    const socket = getSocket(0);
    expect(socket.readyState).toBe(MockWebSocket.CONNECTING);

    act(() => {
      expect(result.current.send({ type: "pointer.move", dx: 1, dy: 1 })).toBe(false);
    });

    expect(socket.close).not.toHaveBeenCalled();
    expect(result.current.state).toBe("connecting");
    expect(result.current.lastConnectionError).toBeNull();
  });

  it("cancels superseded Secure Direct setup and cleans up a late channel", async () => {
    const route = "r".repeat(22);
    const nextUrl = "http://next.local:51395";
    let finishSetup!: (result: Awaited<ReturnType<typeof connectSecureDirect>>) => void;
    vi.mocked(connectSecureDirect).mockReturnValue(
      new Promise((resolve) => {
        finishSetup = resolve;
      }),
    );
    const { result } = renderHook(() => useVolturaAirConnection());
    act(() => result.current.pairWithToken("a".repeat(32), `https://voltura.se/s/${route}`));

    const setupSignal = vi.mocked(connectSecureDirect).mock.calls[0]?.[1];
    expect(setupSignal?.aborted).toBe(false);
    act(() => {
      result.current.addManualPc(nextUrl);
      expect(setupSignal?.aborted).toBe(true);
    });

    const lateChannel = new MockControllerDataChannel();
    const cleanup = vi.fn();
    await act(async () => {
      finishSetup({ channel: lateChannel as unknown as RTCDataChannel, cleanup });
      await Promise.resolve();
    });
    expect(cleanup).toHaveBeenCalledOnce();
    expect(lateChannel.send).not.toHaveBeenCalled();
    expect(getSocket(0).url).toBe("ws://next.local:51395/ws");
  });

  it("preserves the last connection failure while the next automatic retry is in flight", async () => {
    vi.useFakeTimers();
    try {
      const pc = pairedPc(createPcProfile(`https://voltura.se/s/${"r".repeat(22)}`));
      localStorage.setItem("voltura-air.clientId", "client-a");
      localStorage.setItem("voltura-air.pcProfiles", JSON.stringify([pc]));
      localStorage.setItem("voltura-air.activePcId", pc.id);
      storeReconnectKey("client-a", pc.id);
      vi.mocked(connectSecureDirect)
        .mockRejectedValueOnce(new Error("Connection setup failed"))
        .mockReturnValue(new Promise(() => undefined));

      const { result, unmount } = renderHook(() => useVolturaAirConnection());
      await act(() => vi.advanceTimersByTimeAsync(0));
      expect(result.current.state).toBe("unavailable");
      const error = result.current.lastConnectionError;
      expect(error?.code).toBe("VAIR-PAIR-SECURE-DIRECT");

      await act(() => vi.advanceTimersByTimeAsync(1200));

      expect(connectSecureDirect).toHaveBeenCalledTimes(2);
      expect(result.current.state).toBe("unavailable");
      expect(result.current.lastConnectionError).toEqual(error);
      expect(result.current.message).toBe(error?.message);
      unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it("starts the Secure Direct pairing handshake once when an already-open channel emits a late open event", async () => {
    const route = "r".repeat(22);
    const token = "a".repeat(32);
    const channel = new MockControllerDataChannel();
    const cleanup = vi.fn();
    vi.mocked(connectSecureDirect).mockResolvedValue({
      channel: channel as unknown as RTCDataChannel,
      cleanup,
    });
    const { result } = renderHook(() => useVolturaAirConnection());

    act(() => {
      result.current.pairWithToken(token, `https://voltura.se/s/${route}`);
    });
    await waitFor(() => {
      expect(channel.send).toHaveBeenCalledTimes(1);
    });
    const hello = JSON.parse(channel.send.mock.calls[0]![0] as string) as {
      clientId: string;
      clientNonce: string;
      reconnectPublicKey: string;
    };

    act(() => {
      channel.dispatchEvent(new Event("open"));
    });
    expect(channel.send).toHaveBeenCalledTimes(1);

    const serverNonce = "B".repeat(43);
    act(() => {
      channel.message(
        JSON.stringify({
          type: "pair.bootstrap.challenge",
          clientId: hello.clientId,
          clientNonce: hello.clientNonce,
          serverNonce,
          hostIdentity: testHostIdentity,
          proof: createTestHostProof(token, hello, serverNonce),
        }),
      );
    });
    await waitFor(() => {
      expect(channel.send).toHaveBeenCalledTimes(2);
    });
    expect(channel.send.mock.calls[1]![0]).toContain('"type":"pair.bootstrap.proof"');
    expect(result.current.lastConnectionError).toBeNull();

    act(() => {
      channel.message(
        JSON.stringify({
          type: "pair.accepted",
          clientId: hello.clientId,
          pcName: "Secure Direct PC",
          paired: true,
          hostIdentity: testHostIdentity,
        }),
      );
    });
    await waitFor(() => {
      expect(result.current.state).toBe("paired");
    });
    expect(connectSecureDirect).toHaveBeenCalledTimes(1);
    expect(channel.close).not.toHaveBeenCalled();
    expect(cleanup).not.toHaveBeenCalled();
  });

  it("keeps the passive health interval while allowing movement to bring the check forward", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const route = "r".repeat(22);
      const token = "a".repeat(32);
      const channel = new MockControllerDataChannel();
      vi.mocked(connectSecureDirect).mockResolvedValue({
        channel: channel as unknown as RTCDataChannel,
        cleanup: vi.fn(),
      });
      const { result } = renderHook(() => useVolturaAirConnection());

      act(() => {
        result.current.pairWithToken(token, `https://voltura.se/s/${route}`);
      });
      await waitFor(() => {
        expect(channel.send).toHaveBeenCalledTimes(1);
      });
      const hello = JSON.parse(channel.send.mock.calls[0]![0] as string) as {
        clientId: string;
        clientNonce: string;
        reconnectPublicKey: string;
      };
      const serverNonce = "B".repeat(43);
      act(() => {
        channel.message(
          JSON.stringify({
            type: "pair.bootstrap.challenge",
            clientId: hello.clientId,
            clientNonce: hello.clientNonce,
            serverNonce,
            hostIdentity: testHostIdentity,
            proof: createTestHostProof(token, hello, serverNonce),
          }),
        );
      });
      await waitFor(() => {
        expect(channel.send).toHaveBeenCalledTimes(2);
      });
      act(() => {
        channel.message(
          JSON.stringify({
            type: "pair.accepted",
            clientId: hello.clientId,
            pcName: "Secure Direct PC",
            paired: true,
            capabilities: { inputAck: true },
            hostIdentity: testHostIdentity,
          }),
        );
      });
      await waitFor(() => {
        expect(result.current.state).toBe("paired");
      });

      await act(() => vi.advanceTimersByTime(10_000));
      expect(
        channel.send.mock.calls.filter(
          ([payload]) => payload === JSON.stringify({ type: "health.ping" }),
        ),
      ).toHaveLength(1);
      act(() => {
        channel.message(JSON.stringify({ type: "health.pong" }));
      });
      await act(() => vi.advanceTimersByTime(10_000));
      expect(
        channel.send.mock.calls.filter(
          ([payload]) => payload === JSON.stringify({ type: "health.ping" }),
        ),
      ).toHaveLength(2);
      act(() => {
        channel.message(JSON.stringify({ type: "health.pong" }));
      });

      await act(() => vi.advanceTimersByTime(20_000));
      expect(
        channel.send.mock.calls.filter(
          ([payload]) => payload === JSON.stringify({ type: "health.ping" }),
        ),
      ).toHaveLength(2);

      act(() => {
        for (let index = 0; index < 5; index += 1) {
          result.current.send({ type: "pointer.move", dx: 1, dy: 1 });
        }
      });
      await act(() => vi.advanceTimersByTime(1000));
      expect(
        channel.send.mock.calls.filter(
          ([payload]) => payload === JSON.stringify({ type: "health.ping" }),
        ),
      ).toHaveLength(2);
      const movement = channel.send.mock.calls
        .map(([payload]) => JSON.parse(payload as string) as { type?: string; seq?: number })
        .find((payload) => payload.type === "pointer.move" && payload.seq !== undefined);
      expect(movement?.seq).toBeTypeOf("number");
      act(() => {
        channel.message(JSON.stringify({ type: "input.ack", seq: movement!.seq }));
      });
      await act(() => vi.advanceTimersByTime(6500));
      expect(result.current.state).toBe("paired");

      channel.bufferedAmount = 128;
      await act(() => vi.advanceTimersByTime(3500));
      expect(
        channel.send.mock.calls.filter(
          ([payload]) => payload === JSON.stringify({ type: "health.ping" }),
        ),
      ).toHaveLength(2);
      channel.bufferedAmount = 0;
      await act(() => vi.advanceTimersByTime(5000));
      expect(
        channel.send.mock.calls.filter(
          ([payload]) => payload === JSON.stringify({ type: "health.ping" }),
        ),
      ).toHaveLength(3);
      await act(() => vi.advanceTimersByTime(6500));

      expect(result.current.state).toBe("unavailable");
      expect(result.current.lastConnectionError?.code).toBe("VAIR-PAIR-HOST-UNREACHABLE");
    } finally {
      vi.useRealTimers();
    }
  });

  it("recovers from an unsafe address host hint without persisting or opening it", async () => {
    window.history.pushState(null, "", "/?h=javascript:alert(1)");

    let unmount: (() => void) | undefined;
    expect(() => {
      unmount = renderHook(() => useVolturaAirConnection()).unmount;
    }).not.toThrow();

    await waitFor(() => {
      expect(MockWebSocket.instances).toHaveLength(1);
    });
    expect(getSocket(0).url).toMatch(/^wss?:\/\//);
    expect(getSocket(0).url).not.toContain("javascript");
    expect(getSocket(0).url).not.toContain("null");
    expect(localStorage.getItem("voltura-air.pcProfiles")).not.toContain("javascript");
    expect(localStorage.getItem("voltura-air.pcProfiles")).not.toContain('"null"');
    unmount?.();
  });

  it("ignores malformed server messages without exceptions or partial state changes", async () => {
    const pcUrl = "http://pc.local:51395";
    const pc = pairedPc({ customName: false, id: pcUrl, name: "PC", url: pcUrl });
    localStorage.setItem("voltura-air.clientId", "client-a");
    localStorage.setItem("voltura-air.pcProfiles", JSON.stringify([pc]));
    localStorage.setItem("voltura-air.activePcId", pc.id);
    storeReconnectKey("client-a", pc.id);
    const errors: Event[] = [];
    const rejections: Event[] = [];
    const onError = (event: Event) => {
      errors.push(event);
    };
    const onRejection = (event: Event) => {
      rejections.push(event);
    };
    window.addEventListener("error", onError);
    window.addEventListener("unhandledrejection", onRejection);

    const { result, unmount } = renderHook(() => useVolturaAirConnection());
    await waitFor(() => {
      expect(MockWebSocket.instances).toHaveLength(1);
    });
    const socket = getSocket(0);
    socket.readyState = MockWebSocket.OPEN;
    dispatchSocketEvent(socket, "open");
    dispatchSocketEvent(socket, "message", {
      data: JSON.stringify({
        type: "pair.accepted",
        clientId: "client-a",
        pcName: "Office PC",
        paired: true,
        capabilities: {
          volume: true,
          power: {
            lock: true,
            blackoutDisplay: true,
            displayOff: true,
            screenSaver: true,
            screenSaverAvailable: true,
            signOut: true,
            restart: true,
            shutdown: true,
          },
        },
        host: { hostVersion: "0.6.4", pointerSpeed: 55 },
      }),
    });
    dispatchSocketEvent(socket, "message", {
      data: JSON.stringify({ type: "audio.state", volume: 44, muted: false }),
    });
    await waitFor(() => {
      expect(result.current.audioState?.volume).toBe(44);
    });
    const snapshot = {
      state: result.current.state,
      message: result.current.message,
      audioState: result.current.audioState,
      hostStatus: result.current.hostStatus,
      powerCapabilities: result.current.powerCapabilities,
      lastConnectionError: result.current.lastConnectionError,
    };

    for (const malformed of [
      { type: "status", connected: true, pcName: {} },
      { type: "pair.accepted", clientId: "client-a", pcName: [], paired: true },
      {
        type: "system.power.result",
        action: "lock",
        succeeded: "yes",
        message: "Done",
      },
      { type: "audio.state", volume: {}, muted: false },
    ]) {
      expect(() => {
        dispatchSocketEvent(socket, "message", {
          data: JSON.stringify(malformed),
        });
      }).not.toThrow();
      expect({
        state: result.current.state,
        message: result.current.message,
        audioState: result.current.audioState,
        hostStatus: result.current.hostStatus,
        powerCapabilities: result.current.powerCapabilities,
        lastConnectionError: result.current.lastConnectionError,
      }).toEqual(snapshot);
    }

    expect(errors).toHaveLength(0);
    expect(rejections).toHaveLength(0);
    expect(socket.close).not.toHaveBeenCalled();
    window.removeEventListener("error", onError);
    window.removeEventListener("unhandledrejection", onRejection);
    unmount();
  });

  it("waits for confirmation before opening a WebSocket from a QR pairing link", async () => {
    window.history.pushState(
      null,
      "",
      `/pair?t=${"a".repeat(32)}&v=0.6.1&h=http%3A%2F%2F192.168.1.50%3A51395`,
    );

    const { result } = renderHook(() => useVolturaAirConnection());

    await waitFor(() => {
      expect(result.current.state).toBe("needs-pairing");
    });
    expect(MockWebSocket.instances).toHaveLength(0);
  });

  it("does not replace a saved active PC from an invalid pairing URL host hint", async () => {
    const pcUrl = "http://pc.local:51395";
    const pc = pairedPc({ customName: false, id: pcUrl, name: "Current PC", url: pcUrl });
    localStorage.setItem("voltura-air.clientId", "client-a");
    localStorage.setItem("voltura-air.pcProfiles", JSON.stringify([pc]));
    localStorage.setItem("voltura-air.activePcId", pc.id);
    storeReconnectKey("client-a", pc.id);
    window.history.pushState(null, "", "/pair?t=short&v=0.6.1&h=http%3A%2F%2Fpc-two.local%3A51395");

    const { result } = renderHook(() => useVolturaAirConnection());

    await waitFor(() => {
      expect(MockWebSocket.instances).toHaveLength(1);
    });
    expect(getSocket(0).url).toBe("ws://pc.local:51395/ws");
    expect(result.current.activePc).toEqual(pc);
    expect(result.current.pairedPcs).toEqual([pc]);
    expect(JSON.parse(localStorage.getItem("voltura-air.pcProfiles") ?? "[]")).toEqual([pc]);
    expect(localStorage.getItem("voltura-air.activePcId")).toBe(pc.id);
  });

  it("releases every WebSocket listener when the connection owner unmounts", async () => {
    const pcUrl = "http://pc.local:51395";
    const pc = pairedPc({ customName: false, id: pcUrl, name: "PC", url: pcUrl });
    localStorage.setItem("voltura-air.pcProfiles", JSON.stringify([pc]));
    localStorage.setItem("voltura-air.activePcId", pc.id);

    const { unmount } = renderHook(() => useVolturaAirConnection());

    await waitFor(() => {
      expect(MockWebSocket.instances).toHaveLength(1);
    });
    const socket = getSocket(0);
    unmount();

    expect(socket.removeEventListener).toHaveBeenCalledTimes(4);
    expect([...socket.listeners.values()].every((listeners) => listeners.length === 0)).toBe(true);
    expect(socket.close).toHaveBeenCalledOnce();
  });

  it("keeps the active WebSocket when PC display metadata changes", async () => {
    const pcUrl = "http://pc.local:51395";
    const pc = pairedPc({ customName: false, id: pcUrl, name: "PC", url: pcUrl });
    localStorage.setItem("voltura-air.clientId", "client-a");
    localStorage.setItem("voltura-air.pcProfiles", JSON.stringify([pc]));
    localStorage.setItem("voltura-air.activePcId", pc.id);
    storeReconnectKey("client-a", pc.id);

    const { result } = renderHook(() => useVolturaAirConnection());

    await waitFor(() => {
      expect(MockWebSocket.instances).toHaveLength(1);
    });
    const socket = getSocket(0);
    socket.readyState = MockWebSocket.OPEN;
    dispatchSocketEvent(socket, "open");
    dispatchSocketEvent(socket, "message", {
      data: JSON.stringify({
        type: "pair.accepted",
        clientId: "client-a",
        pcName: "Office PC",
        paired: true,
      }),
    });

    await waitFor(() => {
      expect(result.current.state).toBe("paired");
      expect(result.current.activePc?.name).toBe("Office PC");
    });
    expect(MockWebSocket.instances).toHaveLength(1);
    expect(socket.close).not.toHaveBeenCalled();

    act(() => {
      result.current.renamePc(pc.id, "My Desk");
    });

    await waitFor(() => {
      expect(result.current.activePc?.name).toBe("My Desk");
      expect(result.current.message).toBe("Connected to My Desk");
      expect(MockWebSocket.instances).toHaveLength(1);
      expect(socket.close).not.toHaveBeenCalled();
    });
  });

  it("keeps the active connection when a stale saved-PC choice no longer exists", () => {
    const pc = pairedPc(createPcProfile("http://pc.local:51395"));
    localStorage.setItem("voltura-air.clientId", "client-a");
    localStorage.setItem("voltura-air.pcProfiles", JSON.stringify([pc]));
    localStorage.setItem("voltura-air.activePcId", pc.id);
    storeReconnectKey("client-a", pc.id);
    const { result } = renderHook(() => useVolturaAirConnection());
    const socket = getSocket(0);

    act(() => result.current.selectPc("http://forgotten.local:51395"));

    expect(result.current.activePc).toEqual(pc);
    expect(socket.close).not.toHaveBeenCalled();
    expect(localStorage.getItem("voltura-air.activePcId")).toBe(pc.id);
  });

  it("clears a rejected reconnect key and returns to pairing instead of staying rejected", async () => {
    const pcUrl = "http://pc.local:51395";
    const pc = pairedPc({ customName: false, id: pcUrl, name: "PC", url: pcUrl });
    localStorage.setItem("voltura-air.clientId", "client-a");
    localStorage.setItem("voltura-air.pcProfiles", JSON.stringify([pc]));
    localStorage.setItem("voltura-air.activePcId", pc.id);
    storeReconnectKey("client-a", pc.id);

    const { result } = renderHook(() => useVolturaAirConnection());

    await waitFor(() => {
      expect(MockWebSocket.instances).toHaveLength(1);
    });
    const socket = getSocket(0);
    socket.readyState = MockWebSocket.OPEN;
    dispatchSocketEvent(socket, "open");
    await waitFor(() => {
      expect(socket.send).toHaveBeenCalledWith(expect.stringContaining('"type":"pair.hello"'));
    });
    expect(socket.send).toHaveBeenCalledWith(expect.not.stringContaining("reconnect-key"));

    dispatchSocketEvent(socket, "message", {
      data: JSON.stringify({ type: "pair.rejected", reason: "invalid-proof" }),
    });

    await waitFor(() => {
      expect(result.current.state).toBe("needs-pairing");
    });
    expect(result.current.message).toBe(
      "Saved pairing was removed on the PC. Scan a fresh QR code to pair again.",
    );
    expect(localStorage.getItem(`voltura-air.reconnect-key.client-a.${pc.id}`)).toBeNull();
    expect(result.current.reconnectablePcs).toHaveLength(0);
  });

  it("keeps an intentionally disconnected PC available for saved reconnect", async () => {
    const pcUrl = "http://pc.local:51395";
    const pc = pairedPc({ customName: true, id: pcUrl, name: "Office PC", url: pcUrl });
    localStorage.setItem("voltura-air.clientId", "client-a");
    localStorage.setItem("voltura-air.pcProfiles", JSON.stringify([pc]));
    localStorage.setItem("voltura-air.activePcId", pc.id);
    storeReconnectKey("client-a", pc.id);

    const { result } = renderHook(() => useVolturaAirConnection());

    await waitFor(() => {
      expect(MockWebSocket.instances).toHaveLength(1);
    });
    expect(result.current.reconnectablePcs).toEqual([pc]);

    act(() => {
      result.current.disconnectActivePc();
    });

    await waitFor(() => {
      expect(result.current.activePc).toBeNull();
      expect(result.current.state).toBe("disconnected");
    });
    expect(result.current.pairedPcs).toEqual([pc]);
    expect(result.current.reconnectablePcs).toEqual([pc]);
  });

  it("stores host pointer settings from metadata and sends device overrides", async () => {
    const pcUrl = "http://pc.local:51395";
    const pc = pairedPc({ customName: false, id: pcUrl, name: "PC", url: pcUrl });
    localStorage.setItem("voltura-air.clientId", "client-a");
    localStorage.setItem("voltura-air.pcProfiles", JSON.stringify([pc]));
    localStorage.setItem("voltura-air.activePcId", pc.id);
    storeReconnectKey("client-a", pc.id);

    const { result } = renderHook(() => useVolturaAirConnection());

    await waitFor(() => {
      expect(MockWebSocket.instances).toHaveLength(1);
    });
    const socket = getSocket(0);
    socket.readyState = MockWebSocket.OPEN;
    dispatchSocketEvent(socket, "open");
    dispatchSocketEvent(socket, "message", {
      data: JSON.stringify({
        type: "pair.accepted",
        clientId: "client-a",
        pcName: "PC",
        paired: true,
        host: {
          pointerSpeed: 65,
          screenSoundQuality: "high",
          screenSoundQualityOverridden: false,
        },
      }),
    });

    await waitFor(() => {
      expect(result.current.hostStatus?.pointerSpeed).toBe(65);
    });
    expect(socket.send).toHaveBeenCalledWith(expect.stringContaining('"type":"status.get"'));
    expect(socket.send).not.toHaveBeenCalledWith(expect.stringContaining("pointerSpeed"));

    act(() => {
      result.current.setHostPointerSpeed(45);
    });

    await waitFor(() => {
      expect(result.current.hostStatus?.pointerSpeed).toBe(45);
    });
    expect(socket.send).toHaveBeenCalledWith(
      JSON.stringify({ type: "pointer.speed.set", pointerSpeed: 45 }),
    );

    act(() => {
      result.current.setHostCustomPointer(true);
    });

    await waitFor(() => {
      expect(result.current.hostStatus?.customPointerEnabled).toBe(true);
    });
    expect(socket.send).toHaveBeenCalledWith(
      JSON.stringify({ type: "custom.pointer.set", enabled: true }),
    );

    act(() => {
      result.current.setHostAccentColor("#5FC8B4");
    });

    await waitFor(() => {
      expect(result.current.hostStatus?.accentColor).toBe("#5FC8B4");
      expect(result.current.hostStatus?.accentColorOverridden).toBe(true);
    });
    expect(socket.send).toHaveBeenCalledWith(
      JSON.stringify({ type: "appearance.accent-color.set", accentColor: "#5FC8B4" }),
    );

    act(() => {
      result.current.setHostScreenSoundQuality("low");
    });

    expect(socket.send).toHaveBeenCalledWith(
      JSON.stringify({ type: "screen.view.sound-quality.set", soundQuality: "low" }),
    );

    act(() => {
      result.current.setHostScreenSoundQuality(null);
    });
    expect(socket.send).toHaveBeenCalledWith(
      JSON.stringify({ type: "screen.view.sound-quality.set", soundQuality: null }),
    );
  });

  it("ignores state-changing messages from obsolete sockets", async () => {
    const pcUrl = "http://pc.local:51395";
    const pc = pairedPc({ customName: false, id: pcUrl, name: "PC", url: pcUrl });
    localStorage.setItem("voltura-air.clientId", "client-a");
    localStorage.setItem("voltura-air.pcProfiles", JSON.stringify([pc]));
    localStorage.setItem("voltura-air.activePcId", pc.id);
    storeReconnectKey("client-a", pc.id);

    const { result } = renderHook(() => useVolturaAirConnection());

    await waitFor(() => {
      expect(MockWebSocket.instances).toHaveLength(1);
    });
    const staleSocket = getSocket(0);

    act(() => {
      result.current.addManualPc("http://pc-two.local:51395");
    });

    await waitFor(() => {
      expect(MockWebSocket.instances).toHaveLength(2);
    });
    dispatchSocketEvent(staleSocket, "open");
    dispatchSocketEvent(staleSocket, "message", {
      data: JSON.stringify({
        type: "pair.accepted",
        clientId: "client-a",
        pcName: "Stale PC",
        paired: true,
      }),
    });

    expect(result.current.state).toBe("connecting");
    expect(result.current.message).not.toContain("Stale PC");
    expect(localStorage.getItem(`voltura-air.reconnect-key.client-a.${pc.id}`)).not.toBeNull();
  });

  it("does not save a pending pairing whose acceptance arrives after a new target is chosen", () => {
    const oldUrl = "http://old.local:51395";
    const nextUrl = "http://next.local:51395";
    const token = "a".repeat(32);
    const { result } = renderHook(() => useVolturaAirConnection());
    act(() => result.current.pairWithToken(token, oldUrl));
    const oldSocket = getSocket(0);
    oldSocket.readyState = MockWebSocket.OPEN;
    dispatchSocketEvent(oldSocket, "open");
    const hello = JSON.parse(String(oldSocket.send.mock.calls[0]?.[0])) as {
      clientId: string;
      clientNonce: string;
      reconnectPublicKey: string;
    };
    const serverNonce = "B".repeat(43);
    dispatchSocketEvent(oldSocket, "message", {
      data: JSON.stringify({
        type: "pair.bootstrap.challenge",
        clientId: hello.clientId,
        clientNonce: hello.clientNonce,
        serverNonce,
        hostIdentity: testHostIdentity,
        proof: createTestHostProof(token, hello, serverNonce),
      }),
    });

    act(() => {
      result.current.addManualPc(nextUrl);
      oldSocket.dispatch("message", {
        data: JSON.stringify({
          type: "pair.accepted",
          clientId: hello.clientId,
          pcName: "Old PC",
          paired: true,
          hostIdentity: testHostIdentity,
        }),
      });
    });

    expect(result.current.pairedPcs).toEqual([]);
    expect(result.current.activePc).toBeNull();
    expect(
      localStorage.getItem(`voltura-air.reconnect-key.${hello.clientId}.${oldUrl}`),
    ).toBeNull();
    expect(getSocket(1).url).toBe("ws://next.local:51395/ws");
  });

  it("discards an unreachable manual address without changing the saved PC", async () => {
    const pcUrl = "http://pc.local:51395";
    const pc = pairedPc({ customName: false, id: pcUrl, name: "PC", url: pcUrl });
    localStorage.setItem("voltura-air.clientId", "client-a");
    localStorage.setItem("voltura-air.pcProfiles", JSON.stringify([pc]));
    localStorage.setItem("voltura-air.activePcId", pc.id);
    storeReconnectKey("client-a", pc.id);

    const { result } = renderHook(() => useVolturaAirConnection());

    await waitFor(() => {
      expect(MockWebSocket.instances).toHaveLength(1);
    });
    act(() => {
      result.current.addManualPc("http://jjjjjjjj");
    });

    await waitFor(() => {
      expect(MockWebSocket.instances).toHaveLength(2);
    });
    const candidateSocket = getSocket(1);
    expect(candidateSocket.url).toBe("ws://jjjjjjjj/ws");
    expect(result.current.activePc).toEqual(pc);
    expect(result.current.pairedPcs).toEqual([pc]);
    expect(JSON.parse(localStorage.getItem("voltura-air.pcProfiles") ?? "[]")).toEqual([pc]);
    expect(localStorage.getItem("voltura-air.activePcId")).toBe(pc.id);

    dispatchSocketEvent(candidateSocket, "error");

    await waitFor(() => {
      expect(MockWebSocket.instances).toHaveLength(3);
    });
    expect(getSocket(2).url).toBe("ws://pc.local:51395/ws");
    expect(result.current.activePc).toEqual(pc);
    expect(result.current.pairedPcs).toEqual([pc]);
    expect(JSON.parse(localStorage.getItem("voltura-air.pcProfiles") ?? "[]")).toEqual([pc]);
    expect(localStorage.getItem("voltura-air.activePcId")).toBe(pc.id);
    expect(localStorage.getItem(`voltura-air.reconnect-key.client-a.${pc.id}`)).not.toBeNull();
    expect(localStorage.getItem("voltura-air.reconnect-key.client-a.http://jjjjjjjj")).toBeNull();
  });

  it("uses the saved identity and key when entering a saved PC address manually", () => {
    const activePc = pairedPc(createPcProfile("http://pc.local:51395"));
    const savedPc = pairedPc({
      ...createPcProfile("http://other.local:51395"),
      customName: true,
      name: "Saved editing PC",
    });
    localStorage.setItem("voltura-air.clientId", "client-a");
    localStorage.setItem("voltura-air.pcProfiles", JSON.stringify([activePc, savedPc]));
    localStorage.setItem("voltura-air.activePcId", activePc.id);
    const reconnectKey = storeReconnectKey("client-a", savedPc.id);
    const { result } = renderHook(() => useVolturaAirConnection());

    act(() => result.current.addManualPc(savedPc.url));
    const socket = getSocket(1);
    expect(socket.url).toBe("ws://other.local:51395/ws");
    expect(result.current.activePc).toEqual(activePc);
    expect(localStorage.getItem("voltura-air.activePcId")).toBe(activePc.id);

    socket.readyState = MockWebSocket.OPEN;
    dispatchSocketEvent(socket, "open");
    expect(socket.send).toHaveBeenCalledWith(expect.stringContaining('"type":"pair.hello"'));
    dispatchSocketEvent(socket, "message", {
      data: JSON.stringify({ type: "pair.challenge", clientId: "client-a", challenge: "test" }),
    });
    expect(socket.send).toHaveBeenCalledWith(expect.stringContaining('"type":"pair.proof"'));
    dispatchSocketEvent(socket, "message", {
      data: JSON.stringify({
        type: "pair.accepted",
        clientId: "client-a",
        pcName: "Host name",
        paired: true,
        hostIdentity: testHostIdentity,
      }),
    });

    expect(result.current.state).toBe("paired");
    expect(result.current.activePc).toEqual(savedPc);
    expect(localStorage.getItem("voltura-air.activePcId")).toBe(savedPc.id);
    expect(localStorage.getItem(`voltura-air.reconnect-key.client-a.${savedPc.id}`)).toBe(
      reconnectKey,
    );
  });

  it("keeps reconnecting when the active PC address is entered manually and the host is offline", async () => {
    const pc = pairedPc(createPcProfile("http://pc.local:51395"));
    localStorage.setItem("voltura-air.clientId", "client-a");
    localStorage.setItem("voltura-air.pcProfiles", JSON.stringify([pc]));
    localStorage.setItem("voltura-air.activePcId", pc.id);
    storeReconnectKey("client-a", pc.id);
    vi.useFakeTimers();
    try {
      const { result, unmount } = renderHook(() => useVolturaAirConnection());
      act(() => result.current.addManualPc(pc.url));
      dispatchSocketEvent(getSocket(1), "error");
      expect(result.current.state).toBe("unavailable");

      await act(() => vi.advanceTimersByTimeAsync(1200));
      expect(getSocket(2).url).toBe("ws://pc.local:51395/ws");
      expect(result.current.activePc).toEqual(pc);
      unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it("stores a token pairing reconnect key only after the host accepts it", async () => {
    const pcUrl = "http://pc.local:51395";
    const pc = pairedPc({ customName: false, id: pcUrl, name: "PC", url: pcUrl });
    const candidateUrl = "http://pc-two.local:51395";
    localStorage.setItem("voltura-air.clientId", "client-a");
    localStorage.setItem("voltura-air.pcProfiles", JSON.stringify([pc]));
    localStorage.setItem("voltura-air.activePcId", pc.id);
    storeReconnectKey("client-a", pc.id);

    const { result } = renderHook(() => useVolturaAirConnection());

    await waitFor(() => {
      expect(MockWebSocket.instances).toHaveLength(1);
    });
    act(() => {
      result.current.pairWithToken("pair-token", candidateUrl);
    });

    await waitFor(() => {
      expect(MockWebSocket.instances).toHaveLength(2);
    });
    const candidateSocket = getSocket(1);
    expect(result.current.activePc).toEqual(pc);
    expect(result.current.pairedPcs).toEqual([pc]);
    expect(localStorage.getItem("voltura-air.activePcId")).toBe(pc.id);
    expect(localStorage.getItem(`voltura-air.reconnect-key.client-a.${candidateUrl}`)).toBeNull();

    candidateSocket.readyState = MockWebSocket.OPEN;
    dispatchSocketEvent(candidateSocket, "open");
    const hello = JSON.parse(candidateSocket.send.mock.calls.at(-1)?.[0] as string) as {
      clientId: string;
      clientNonce: string;
      reconnectPublicKey: string;
    };
    const serverNonce = "B".repeat(43);
    dispatchSocketEvent(candidateSocket, "message", {
      data: JSON.stringify({
        type: "pair.bootstrap.challenge",
        clientId: hello.clientId,
        clientNonce: hello.clientNonce,
        serverNonce,
        hostIdentity: testHostIdentity,
        proof: createTestHostProof("pair-token", hello, serverNonce),
      }),
    });
    expect(candidateSocket.send).toHaveBeenCalledWith(
      expect.stringContaining('"type":"pair.bootstrap.proof"'),
    );
    dispatchSocketEvent(candidateSocket, "message", {
      data: JSON.stringify({
        type: "pair.accepted",
        clientId: "client-a",
        pcName: "Second PC",
        paired: true,
      }),
    });

    await waitFor(() => {
      expect(result.current.activePc?.id).toBe(candidateUrl);
    });
    expect(result.current.pairedPcs.map((profile) => profile.id)).toEqual([pc.id, candidateUrl]);
    const storedProfiles: unknown = JSON.parse(
      localStorage.getItem("voltura-air.pcProfiles") ?? "[]",
    );
    expect(
      Array.isArray(storedProfiles)
        ? (storedProfiles as unknown[]).flatMap((profile) =>
            typeof profile === "object" &&
            profile !== null &&
            typeof (profile as { id?: unknown }).id === "string"
              ? [(profile as { id: string }).id]
              : [],
          )
        : [],
    ).toEqual([pc.id, candidateUrl]);
    expect(localStorage.getItem("voltura-air.activePcId")).toBe(candidateUrl);
    expect(
      localStorage.getItem(`voltura-air.reconnect-key.client-a.${candidateUrl}`),
    ).not.toBeNull();
  });

  it("marks the connection unavailable when an input action is attempted on a closed socket", async () => {
    const pcUrl = "http://pc.local:51395";
    const pc = pairedPc({ customName: false, id: pcUrl, name: "PC", url: pcUrl });
    localStorage.setItem("voltura-air.clientId", "client-a");
    localStorage.setItem("voltura-air.pcProfiles", JSON.stringify([pc]));
    localStorage.setItem("voltura-air.activePcId", pc.id);
    storeReconnectKey("client-a", pc.id);

    const { result } = renderHook(() => useVolturaAirConnection());

    await waitFor(() => {
      expect(MockWebSocket.instances).toHaveLength(1);
    });
    const socket = getSocket(0);
    socket.readyState = MockWebSocket.OPEN;
    dispatchSocketEvent(socket, "open");
    dispatchSocketEvent(socket, "message", {
      data: JSON.stringify({
        type: "pair.accepted",
        clientId: "client-a",
        pcName: "PC",
        paired: true,
        capabilities: { inputAck: true },
      }),
    });

    await waitFor(() => {
      expect(result.current.state).toBe("paired");
    });
    socket.readyState = MockWebSocket.CLOSED;

    act(() => {
      result.current.send({ type: "pointer.move", dx: 4, dy: 2 });
    });

    expect(result.current.state).toBe("unavailable");
    expect(result.current.lastConnectionError?.code).toBe("VAIR-PAIR-CLIENT-SEND-FAILED");
    expect(socket.send).not.toHaveBeenCalledWith(expect.stringContaining('"type":"pointer.move"'));
  });

  it("surfaces current input errors without disconnecting the socket", async () => {
    const pcUrl = "http://pc.local:51395";
    const pc = pairedPc({ customName: false, id: pcUrl, name: "PC", url: pcUrl });
    localStorage.setItem("voltura-air.clientId", "client-a");
    localStorage.setItem("voltura-air.pcProfiles", JSON.stringify([pc]));
    localStorage.setItem("voltura-air.activePcId", pc.id);
    storeReconnectKey("client-a", pc.id);

    const { result } = renderHook(() => useVolturaAirConnection());

    await waitFor(() => {
      expect(MockWebSocket.instances).toHaveLength(1);
    });
    const socket = getSocket(0);
    socket.readyState = MockWebSocket.OPEN;
    dispatchSocketEvent(socket, "open");
    dispatchSocketEvent(socket, "message", {
      data: JSON.stringify({
        type: "pair.accepted",
        clientId: "client-a",
        pcName: "PC",
        paired: true,
        capabilities: { inputAck: true },
      }),
    });

    dispatchSocketEvent(socket, "message", {
      data: JSON.stringify({
        type: "input.error",
        seq: 1,
        code: "VAIR-INPUT-NATIVE-SEND-FAILED",
        message: "Windows did not accept this input action. Try again.",
      }),
    });

    expect(result.current.state).toBe("paired");
    expect(result.current.message).toBe("Windows did not accept this input action. Try again.");
    expect(result.current.lastConnectionError?.code).toBe("VAIR-INPUT-NATIVE-SEND-FAILED");
    expect(socket.close).not.toHaveBeenCalled();
  });

  it("prevents duplicate power requests and surfaces failures without disconnecting the socket", async () => {
    const pcUrl = "http://pc.local:51395";
    const pc = pairedPc({ customName: false, id: pcUrl, name: "PC", url: pcUrl });
    localStorage.setItem("voltura-air.clientId", "client-a");
    localStorage.setItem("voltura-air.pcProfiles", JSON.stringify([pc]));
    localStorage.setItem("voltura-air.activePcId", pc.id);
    storeReconnectKey("client-a", pc.id);

    const { result } = renderHook(() => useVolturaAirConnection());

    await waitFor(() => {
      expect(MockWebSocket.instances).toHaveLength(1);
    });
    const socket = getSocket(0);
    socket.readyState = MockWebSocket.OPEN;
    dispatchSocketEvent(socket, "open");
    dispatchSocketEvent(socket, "message", {
      data: JSON.stringify({
        type: "pair.accepted",
        clientId: "client-a",
        pcName: "PC",
        paired: true,
      }),
    });

    act(() => {
      result.current.requestPowerAction("lock");
      result.current.requestPowerAction("lock");
    });

    const lockRequests = socket.send.mock.calls
      .map(
        ([payload]) =>
          JSON.parse(payload as string) as {
            type?: string;
            operationId?: string;
          },
      )
      .filter((payload) => payload.type === "system.power");
    expect(lockRequests).toHaveLength(1);
    expect(result.current.pendingPowerAction).toBe("lock");

    dispatchSocketEvent(socket, "message", {
      data: JSON.stringify({
        type: "system.power.result",
        operationId: "stale-power-result",
        action: "lock",
        succeeded: true,
        message: "Stale result",
      }),
    });
    expect(result.current.pendingPowerAction).toBe("lock");
    expect(result.current.message).toBe("Connected to PC");
    expect(result.current.powerActionResult).toBeNull();

    dispatchSocketEvent(socket, "message", {
      data: JSON.stringify({
        type: "system.power.result",
        operationId: lockRequests[0]!.operationId,
        action: "lock",
        succeeded: false,
        code: "VAIR-POWER-LOCK-DISABLED",
        message: "Windows locking is disabled. Enable it in the Voltura Air host settings.",
      }),
    });

    expect(result.current.state).toBe("paired");
    expect(result.current.message).toContain("Windows locking is disabled");
    expect(result.current.lastConnectionError?.code).toBe("VAIR-POWER-LOCK-DISABLED");
    expect(result.current.pendingPowerAction).toBeNull();
    expect(result.current.powerActionResult?.succeeded).toBe(false);
    expect(socket.close).not.toHaveBeenCalled();
  });

  it("reports the host unavailable promptly when display off suspends the connection", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const pcUrl = "http://pc.local:51395";
      const pc = pairedPc({ customName: false, id: pcUrl, name: "PC", url: pcUrl });
      localStorage.setItem("voltura-air.clientId", "client-a");
      localStorage.setItem("voltura-air.pcProfiles", JSON.stringify([pc]));
      localStorage.setItem("voltura-air.activePcId", pc.id);
      storeReconnectKey("client-a", pc.id);

      const { result } = renderHook(() => useVolturaAirConnection());

      await waitFor(() => {
        expect(MockWebSocket.instances).toHaveLength(1);
      });
      const socket = getSocket(0);
      socket.readyState = MockWebSocket.OPEN;
      dispatchSocketEvent(socket, "open");
      dispatchSocketEvent(socket, "message", {
        data: JSON.stringify({
          type: "pair.accepted",
          clientId: "client-a",
          pcName: "PC",
          paired: true,
        }),
      });

      act(() => {
        result.current.requestPowerAction("displayOff");
      });
      const displayOffRequest = socket.send.mock.calls
        .map(
          ([payload]) =>
            JSON.parse(payload as string) as {
              type?: string;
              operationId?: string;
            },
        )
        .find((payload) => payload.type === "system.power");
      dispatchSocketEvent(socket, "message", {
        data: JSON.stringify({
          type: "system.power.result",
          operationId: displayOffRequest?.operationId,
          action: "displayOff",
          succeeded: true,
          message:
            "Windows accepted the display-off request. Physical input may be required to wake.",
        }),
      });

      await act(() => vi.advanceTimersByTime(7500));
      expect(result.current.state).toBe("unavailable");
      const failure = getConnectionDiagnostics().failures.at(-1);
      expect(failure).toMatchObject({ trigger: "health-timeout", readyState: MockWebSocket.OPEN });
      expect(socket.close).toHaveBeenCalledTimes(1);
      expect(socket.send).toHaveBeenCalledWith(JSON.stringify({ type: "health.ping" }));
      await act(() => vi.advanceTimersByTime(1200));
      const replacement = getSocket(1);
      replacement.readyState = MockWebSocket.OPEN;
      dispatchSocketEvent(replacement, "open");
      dispatchSocketEvent(replacement, "message", {
        data: JSON.stringify({
          type: "pair.accepted",
          clientId: "client-a",
          pcName: "PC",
          paired: true,
        }),
      });
      expect(result.current.state).toBe("paired");
      expect(getConnectionDiagnostics().failures.at(-1)).toEqual(failure);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the connection healthy after a correlated incompatible custom-screen response", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const pcUrl = "http://pc.local:51395";
      const pc = pairedPc({ customName: false, id: pcUrl, name: "PC", url: pcUrl });
      localStorage.setItem("voltura-air.clientId", "client-a");
      localStorage.setItem("voltura-air.pcProfiles", JSON.stringify([pc]));
      localStorage.setItem("voltura-air.activePcId", pc.id);
      storeReconnectKey("client-a", pc.id);

      const { result } = renderHook(() => useVolturaAirConnection());
      await waitFor(() => {
        expect(MockWebSocket.instances).toHaveLength(1);
      });
      const socket = getSocket(0);
      socket.readyState = MockWebSocket.OPEN;
      dispatchSocketEvent(socket, "open");
      dispatchSocketEvent(socket, "message", {
        data: JSON.stringify({
          type: "pair.accepted",
          clientId: "client-a",
          pcName: "PC",
          paired: true,
        }),
      });

      act(() => {
        result.current.requestCustomScreen("screen.future");
      });
      const request = socket.send.mock.calls
        .map(
          ([payload]) => JSON.parse(payload as string) as { type?: string; operationId?: string },
        )
        .find((payload) => payload.type === "custom.screen.get");

      await act(() => vi.advanceTimersByTime(10_000));
      expect(socket.send).toHaveBeenCalledWith(JSON.stringify({ type: "health.ping" }));
      dispatchSocketEvent(socket, "message", {
        data: JSON.stringify({
          type: "custom.screen.get.result",
          operationId: request?.operationId,
          succeeded: true,
          screen: {
            id: "screen.future",
            name: "A custom screen name over 24 characters",
            revision: "revision.future",
            orientationLayoutsEnabled: false,
            showNavigationHeader: true,
            sections: [],
          },
        }),
      });

      expect(result.current.customScreenGetResult?.code).toBe("VAIR-CUSTOM-SCREEN-INCOMPATIBLE");
      await act(() => vi.advanceTimersByTime(6500));
      expect(result.current.state).toBe("paired");
      expect(socket.close).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    { type: "status", connected: true, pcName: "PC" },
    { type: "file.jobs.status", jobs: [] },
    {
      type: "file.transfer.status",
      transferId: "transfer-a",
      direction: "download",
      state: "transferring",
      bytesCompleted: 6,
      bytesTotal: 12,
    },
  ])("keeps sending health pings while the host repeatedly pushes $type", async (push) => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const pcUrl = "http://pc.local:51395";
      const pc = pairedPc({ customName: false, id: pcUrl, name: "PC", url: pcUrl });
      localStorage.setItem("voltura-air.clientId", "client-a");
      localStorage.setItem("voltura-air.pcProfiles", JSON.stringify([pc]));
      localStorage.setItem("voltura-air.activePcId", pc.id);
      storeReconnectKey("client-a", pc.id);

      const { result } = renderHook(() => useVolturaAirConnection());
      await waitFor(() => {
        expect(MockWebSocket.instances).toHaveLength(1);
      });
      const socket = getSocket(0);
      socket.readyState = MockWebSocket.OPEN;
      dispatchSocketEvent(socket, "open");
      dispatchSocketEvent(socket, "message", {
        data: JSON.stringify({
          type: "pair.accepted",
          clientId: "client-a",
          pcName: "PC",
          paired: true,
        }),
      });

      for (let second = 0; second < 310; second += 1) {
        dispatchSocketEvent(socket, "message", { data: JSON.stringify(push) });
        if (second === 0) {
          await vi.dynamicImportSettled();
        }
        await act(() => vi.advanceTimersByTime(1000));
      }

      const healthPings = socket.send.mock.calls
        .map(([payload]) => JSON.parse(payload as string) as { type?: string })
        .filter((payload) => payload.type === "health.ping");
      expect(healthPings.length).toBeGreaterThanOrEqual(5);
      expect(result.current.state).toBe("paired");
      expect(socket.close).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps stopped hosts on the stable unavailable screen after a socket close", async () => {
    const pcUrl = "http://pc.local:51395";
    const pc = pairedPc({ customName: false, id: pcUrl, name: "PC", url: pcUrl });
    localStorage.setItem("voltura-air.clientId", "client-a");
    localStorage.setItem("voltura-air.pcProfiles", JSON.stringify([pc]));
    localStorage.setItem("voltura-air.activePcId", pc.id);
    storeReconnectKey("client-a", pc.id);

    const { result } = renderHook(() => useVolturaAirConnection());

    await waitFor(() => {
      expect(MockWebSocket.instances).toHaveLength(1);
    });
    const socket = getSocket(0);
    socket.readyState = MockWebSocket.OPEN;
    dispatchSocketEvent(socket, "open");
    dispatchSocketEvent(socket, "message", {
      data: JSON.stringify({
        type: "pair.accepted",
        clientId: "client-a",
        pcName: "PC",
        paired: true,
      }),
    });

    socket.readyState = MockWebSocket.CLOSED;
    dispatchSocketEvent(socket, "close", {
      code: 1008,
      reason: "Invalid message",
    });

    expect(result.current.state).toBe("unavailable");
    expect(socket.removeEventListener).toHaveBeenCalledTimes(4);
    expect([...socket.listeners.values()].every((listeners) => listeners.length === 0)).toBe(true);
    expect(result.current.lastConnectionError?.code).toBe("VAIR-PAIR-SOCKET-CLOSED");
    expect(result.current.message).toBe(
      "PC is currently not available. Check that Voltura Air is running on the PC. Retrying...",
    );
  });

  it("ignores a feature protocol load failure from a socket that already closed", async () => {
    const pc = pairedPc(createPcProfile("http://pc.local:51395"));
    localStorage.setItem("voltura-air.clientId", "client-a");
    localStorage.setItem("voltura-air.pcProfiles", JSON.stringify([pc]));
    localStorage.setItem("voltura-air.activePcId", pc.id);
    storeReconnectKey("client-a", pc.id);
    const loadProtocol = vi.fn(() => {
      throw new Error("Test protocol import failed");
    });
    vi.doMock("./terminalServerProtocol", loadProtocol);
    try {
      const { result } = renderHook(() => useVolturaAirConnection());
      const socket = getSocket(0);
      socket.readyState = MockWebSocket.OPEN;
      dispatchSocketEvent(socket, "open");
      dispatchSocketEvent(socket, "message", {
        data: JSON.stringify({
          type: "pair.accepted",
          clientId: "client-a",
          pcName: "PC",
          paired: true,
          hostIdentity: testHostIdentity,
        }),
      });

      act(() => {
        socket.dispatch("message", {
          data: JSON.stringify({
            type: "terminal.status",
            terminalId: "0123456789abcdef0123456789abcdef",
            state: "detached",
            acknowledgedOffset: 42,
          }),
        });
        socket.readyState = MockWebSocket.CLOSED;
        socket.dispatch("close");
      });
      await act(async () => {
        await vi.dynamicImportSettled();
      });

      expect(loadProtocol).toHaveBeenCalledOnce();
      expect(result.current.lastConnectionError?.code).toBe("VAIR-PAIR-SOCKET-CLOSED");
    } finally {
      vi.doUnmock("./terminalServerProtocol");
    }
  });

  it("releases the startup timer as soon as a saved-PC reconnect is rejected", () => {
    const pc = pairedPc(createPcProfile("http://pc.local:51395"));
    localStorage.setItem("voltura-air.clientId", "client-a");
    localStorage.setItem("voltura-air.pcProfiles", JSON.stringify([pc]));
    localStorage.setItem("voltura-air.activePcId", pc.id);
    storeReconnectKey("client-a", pc.id);
    vi.useFakeTimers();
    try {
      const { result, unmount } = renderHook(() => useVolturaAirConnection());
      const socket = getSocket(0);
      socket.readyState = MockWebSocket.OPEN;
      dispatchSocketEvent(socket, "open");
      expect(vi.getTimerCount()).toBe(1);

      dispatchSocketEvent(socket, "message", {
        data: JSON.stringify({ type: "pair.rejected", reason: "rate-limited" }),
      });

      expect(result.current.state).toBe("rejected");
      expect(vi.getTimerCount()).toBe(0);
      unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps relay retries behind the stable unavailable state", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const route = "r".repeat(22);
      const pc = pairedPc({
        customName: false,
        id: `relay:voltura-cloud-v1:${route}`,
        name: "Office PC",
        url: `https://voltura.se/a/${route}`,
        transportMode: "relay" as const,
        relayRouteId: route,
        relayServiceId: "voltura-cloud-v1",
      });
      localStorage.setItem("voltura-air.clientId", "client-a");
      localStorage.setItem("voltura-air.pcProfiles", JSON.stringify([pc]));
      localStorage.setItem("voltura-air.activePcId", pc.id);
      storeReconnectKey("client-a", pc.id);

      const { result } = renderHook(() => useVolturaAirConnection());
      await waitFor(() => {
        expect(MockWebSocket.instances).toHaveLength(1);
      });

      dispatchSocketEvent(getSocket(0), "error");
      expect(result.current.state).toBe("unavailable");
      expect(result.current.lastConnectionError?.code).toBe("VAIR-PAIR-HOST-UNREACHABLE");

      await act(() => vi.advanceTimersByTime(1200));
      expect(MockWebSocket.instances).toHaveLength(2);
      expect(result.current.state).toBe("unavailable");

      dispatchSocketEvent(getSocket(1), "open");
      expect(result.current.state).toBe("unavailable");
      expect(result.current.message).toContain("Retrying");

      dispatchSocketEvent(getSocket(1), "error");
      await act(() => vi.advanceTimersByTime(1200));
      expect(MockWebSocket.instances).toHaveLength(3);
      expect(result.current.state).toBe("unavailable");
      expect(result.current.message).toContain("Retrying");
    } finally {
      vi.useRealTimers();
    }
  });

  it("forgets only an inactive saved PC and ignores unknown or repeated requests", async () => {
    const active = pairedPc({
      customName: false,
      id: "http://pc-a.local:51395",
      name: "PC A",
      url: "http://pc-a.local:51395",
    });
    const inactive = {
      customName: false,
      id: "http://pc-b.local:51395",
      name: "PC B",
      url: "http://pc-b.local:51395",
    };
    localStorage.setItem("voltura-air.clientId", "client-a");
    localStorage.setItem("voltura-air.pcProfiles", JSON.stringify([active, inactive]));
    localStorage.setItem("voltura-air.activePcId", active.id);
    storeReconnectKey("client-a", active.id);
    storeReconnectKey("client-a", inactive.id);

    const { result } = renderHook(() => useVolturaAirConnection());
    await waitFor(() => {
      expect(MockWebSocket.instances).toHaveLength(1);
    });
    const socket = getSocket(0);
    socket.readyState = MockWebSocket.OPEN;
    dispatchSocketEvent(socket, "open");
    dispatchSocketEvent(socket, "message", {
      data: JSON.stringify({
        type: "pair.accepted",
        clientId: "client-a",
        pcName: "PC A",
        paired: true,
        capabilities: {
          awake: { canControl: true, active: true, mode: "indefinite" },
          clipboardRead: true,
          power: {
            lock: true,
            blackoutDisplay: true,
            displayOff: true,
            screenSaver: true,
            screenSaverAvailable: true,
            signOut: true,
            restart: true,
            shutdown: true,
          },
          presentation: { canControl: true, canSaveReports: true, laserPointerActive: false },
          remoteLaunch: true,
          textTransfer: true,
          urlOpen: { canOpen: true },
          volume: true,
        },
        host: { hostVersion: "0.6.4", pointerSpeed: 60, pcName: "PC A" },
      }),
    });
    dispatchSocketEvent(socket, "message", {
      data: JSON.stringify({ type: "audio.state", volume: 38, muted: true }),
    });
    await waitFor(() => {
      expect(result.current.audioState?.volume).toBe(38);
    });
    const runtimeSnapshot = () => ({
      activePc: result.current.activePc,
      state: result.current.state,
      message: result.current.message,
      audioState: result.current.audioState,
      awakeCapability: result.current.awakeCapability,
      clipboardReadPermission: result.current.clipboardReadPermission,
      hostStatus: result.current.hostStatus,
      powerCapabilities: result.current.powerCapabilities,
      presentationCapability: result.current.presentationCapability,
      supportsRemoteLaunch: result.current.supportsRemoteLaunch,
      supportsTextTransfer: result.current.supportsTextTransfer,
      supportsVolumeControl: result.current.supportsVolumeControl,
      urlOpenCapability: result.current.urlOpenCapability,
    });
    const expectedRuntime = runtimeSnapshot();

    act(() => {
      result.current.forgetPc("http://missing.local:51395");
    });
    expect(runtimeSnapshot()).toEqual(expectedRuntime);
    expect(result.current.pairedPcs).toEqual([active, inactive]);

    act(() => {
      result.current.forgetPc(inactive.id);
    });
    await waitFor(() => {
      expect(result.current.pairedPcs).toEqual([active, inactive]);
    });
    expect(runtimeSnapshot()).toEqual(expectedRuntime);
    expect(
      localStorage.getItem(`voltura-air.reconnect-key.client-a.${inactive.id}`),
    ).not.toBeNull();
    expect(socket.close).not.toHaveBeenCalled();
    expect(getSocket(1).url).toBe("ws://pc-b.local:51395/ws");
    dispatchSocketEvent(getSocket(1), "error");
    await waitFor(() => {
      expect(result.current.pairedPcs).toEqual([active, inactive]);
      expect(
        localStorage.getItem(`voltura-air.reconnect-key.client-a.${inactive.id}`),
      ).not.toBeNull();
    });

    act(() => {
      result.current.forgetPc(inactive.id);
    });
    await waitFor(() => {
      expect(MockWebSocket.instances).toHaveLength(3);
    });
    dispatchSocketEvent(getSocket(2), "error");
    await waitFor(() => {
      expect(result.current.pairedPcs).toEqual([active, inactive]);
    });
    expect(runtimeSnapshot()).toEqual(expectedRuntime);
    expect(
      localStorage.getItem(`voltura-air.reconnect-key.client-a.${inactive.id}`),
    ).not.toBeNull();
    expect(socket.close).not.toHaveBeenCalled();
    expect(MockWebSocket.instances).toHaveLength(3);
  });

  it("forgets the active PC while retaining another saved profile", async () => {
    const active = pairedPc({
      customName: false,
      id: "http://pc-a.local:51395",
      name: "PC A",
      url: "http://pc-a.local:51395",
    });
    const inactive = {
      customName: false,
      id: "http://pc-b.local:51395",
      name: "PC B",
      url: "http://pc-b.local:51395",
    };
    localStorage.setItem("voltura-air.clientId", "client-a");
    localStorage.setItem("voltura-air.pcProfiles", JSON.stringify([active, inactive]));
    localStorage.setItem("voltura-air.activePcId", active.id);
    storeReconnectKey("client-a", active.id);
    storeReconnectKey("client-a", inactive.id);
    const { result } = renderHook(() => useVolturaAirConnection());
    await waitFor(() => {
      expect(MockWebSocket.instances).toHaveLength(1);
    });
    const socket = getSocket(0);
    authenticateSavedDirectSocket(socket);
    expect(result.current.state).toBe("paired");

    act(() => {
      result.current.forgetPc(active.id);
    });
    expect(socket.send).toHaveBeenCalledWith(JSON.stringify({ type: "pair.disconnect" }));
    dispatchSocketEvent(socket, "close", { code: 1000, reason: "Host closed session" });

    await waitFor(() => {
      expect(result.current.state).toBe("needs-pairing");
    });
    expect(result.current.activePc).toBeNull();
    expect(result.current.pairedPcs).toEqual([inactive]);
    expect(result.current.hostStatus).toBeNull();
    expect(result.current.powerCapabilities).toBeNull();
    expect(localStorage.getItem(`voltura-air.reconnect-key.client-a.${active.id}`)).toBeNull();
    expect(
      localStorage.getItem(`voltura-air.reconnect-key.client-a.${inactive.id}`),
    ).not.toBeNull();
    expect(socket.close).toHaveBeenCalled();
  });

  it("forgets the only active PC and leaves a clean pairing state", async () => {
    const active = pairedPc({
      customName: false,
      id: "http://pc-a.local:51395",
      name: "PC A",
      url: "http://pc-a.local:51395",
    });
    localStorage.setItem("voltura-air.clientId", "client-a");
    localStorage.setItem("voltura-air.pcProfiles", JSON.stringify([active]));
    localStorage.setItem("voltura-air.activePcId", active.id);
    storeReconnectKey("client-a", active.id);
    const { result } = renderHook(() => useVolturaAirConnection());
    await waitFor(() => {
      expect(MockWebSocket.instances).toHaveLength(1);
    });
    const socket = getSocket(0);
    authenticateSavedDirectSocket(socket);
    expect(result.current.state).toBe("paired");

    act(() => {
      result.current.forgetPc(active.id);
    });
    expect(socket.send).toHaveBeenCalledWith(JSON.stringify({ type: "pair.disconnect" }));
    dispatchSocketEvent(socket, "close", { code: 1000, reason: "Host closed session" });

    await waitFor(() => {
      expect(result.current.state).toBe("needs-pairing");
    });
    expect(result.current.activePc).toBeNull();
    expect(result.current.pairedPcs).toEqual([]);
    expect(result.current.audioState).toBeNull();
    expect(result.current.hostStatus).toBeNull();
    expect(localStorage.getItem("voltura-air.activePcId")).toBeNull();
    expect(socket.close).toHaveBeenCalled();
  });

  it("forgets a saved PC using its own reconnect while a different pairing is in flight", async () => {
    const active = pairedPc(createPcProfile("http://pc-a.local:51395"));
    const pendingUrl = "http://pc-b.local:51395";
    localStorage.setItem("voltura-air.clientId", "client-a");
    localStorage.setItem("voltura-air.pcProfiles", JSON.stringify([active]));
    localStorage.setItem("voltura-air.activePcId", active.id);
    storeReconnectKey("client-a", active.id);
    const { result } = renderHook(() => useVolturaAirConnection());

    act(() => result.current.pairWithToken("a".repeat(32), pendingUrl));
    const candidateSocket = getSocket(1);
    candidateSocket.readyState = MockWebSocket.OPEN;
    dispatchSocketEvent(candidateSocket, "open");
    expect(result.current.activePc).toEqual(active);

    act(() => result.current.forgetPc(active.id));

    const disconnect = JSON.stringify({ type: "pair.disconnect" });
    expect(candidateSocket.send).not.toHaveBeenCalledWith(disconnect);
    const revocationSocket = getSocket(2);
    expect(revocationSocket.url).toBe("ws://pc-a.local:51395/ws");
    authenticateSavedDirectSocket(revocationSocket);
    expect(revocationSocket.send).toHaveBeenCalledWith(disconnect);
    dispatchSocketEvent(revocationSocket, "close", { code: 1000, reason: "Host closed session" });

    await waitFor(() => expect(result.current.pairedPcs).toEqual([]));
    expect(result.current.state).toBe("connecting");
    expect(candidateSocket.close).not.toHaveBeenCalled();
    expect(candidateSocket.send).not.toHaveBeenCalledWith(disconnect);
    expect(localStorage.getItem("voltura-air.activePcId")).toBeNull();
    expect(localStorage.getItem(`voltura-air.reconnect-key.client-a.${active.id}`)).toBeNull();
  });

  it("ignores the old socket closing after a new QR pairing begins", async () => {
    const pcUrl = "http://pc.local:51395";
    const pc = pairedPc({ customName: false, id: pcUrl, name: "PC", url: pcUrl });
    localStorage.setItem("voltura-air.clientId", "client-a");
    localStorage.setItem("voltura-air.pcProfiles", JSON.stringify([pc]));
    localStorage.setItem("voltura-air.activePcId", pc.id);
    storeReconnectKey("client-a", pc.id);

    const { result } = renderHook(() => useVolturaAirConnection());

    await waitFor(() => {
      expect(MockWebSocket.instances).toHaveLength(1);
    });
    const oldSocket = getSocket(0);
    oldSocket.readyState = MockWebSocket.OPEN;
    dispatchSocketEvent(oldSocket, "open");
    oldSocket.readyState = MockWebSocket.CLOSED;
    dispatchSocketEvent(oldSocket, "close");
    await waitFor(() => {
      expect(result.current.state).toBe("unavailable");
    });

    act(() => {
      result.current.beginNewPairing();
    });
    dispatchSocketEvent(oldSocket, "close");

    await waitFor(() => {
      expect(result.current.state).toBe("needs-pairing");
    });
    expect(result.current.activePc).toBeNull();
    expect(result.current.pairedPcs).toContainEqual(pc);
    expect(result.current.message).toBe("Choose a PC or scan a pairing QR.");
  });
});
