import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ClientMessage } from "../protocol/messages";
import { useConnectionSender, type PendingMovementAck } from "./useConnectionSender";

function createSender(bufferedAmount = 0) {
  const socket = {
    bufferedAmount,
    readyState: WebSocket.OPEN,
    send: vi.fn(),
  } as unknown as WebSocket;
  const reconnect = vi.fn();
  const rescheduleHealthCheck = vi.fn();
  const options = {
    authenticatedSocketRef: { current: socket as WebSocket | null },
    lastMovementAckAtRef: { current: 0 },
    lastUserActivityAtRef: { current: 0 },
    nextInputSequenceRef: { current: 1 },
    pendingInputAcksRef: { current: new Map<number, number>() },
    pendingMovementAckRef: { current: null as PendingMovementAck | null },
    reconnectRef: { current: reconnect },
    rescheduleHealthCheckRef: { current: rescheduleHealthCheck },
    socketRef: { current: socket },
    supportsInputAckRef: { current: true },
    supportsInputContextV1Ref: { current: true },
    supportsVolumeControlRef: { current: false },
  };
  const hook = renderHook(() => useConnectionSender(options));
  return { hook, options, reconnect, rescheduleHealthCheck, socket };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("connection sender movement flow control", () => {
  it("withholds input and audio requests while an open replacement socket is authenticating", () => {
    const { hook, options, socket } = createSender();
    options.authenticatedSocketRef.current = null;
    options.supportsVolumeControlRef.current = true;

    act(() => {
      expect(hook.result.current.send({ type: "keyboard.special", key: "Enter" })).toBe(false);
      hook.result.current.requestAudioState();
    });

    expect(socket.send).not.toHaveBeenCalled();
    expect(options.pendingInputAcksRef.current.size).toBe(0);
  });

  it("reports a send failure after retiring the unsent acknowledgement", () => {
    const { hook, options, reconnect, socket } = createSender();
    vi.mocked(socket.send).mockImplementationOnce(() => {
      throw new Error("socket closed");
    });
    const message = { type: "keyboard.special", key: "Enter" } satisfies ClientMessage;
    expect(hook.result.current.send(message)).toBe(false);
    expect(options.pendingInputAcksRef.current.size).toBe(0);
    expect(reconnect).toHaveBeenCalledOnce();
    expect(hook.result.current.send(message)).toBe(true);
    expect(options.pendingInputAcksRef.current.size).toBe(1);
  });

  it("keeps every existing acknowledgement when a saturated tracker cannot send a new input", () => {
    const { hook, options, socket } = createSender();
    const message = { type: "keyboard.special", key: "Enter" } satisfies ClientMessage;
    const { send } = hook.result.current;
    for (let index = 0; index < 64; index += 1) {
      expect(send(message)).toBe(true);
    }
    const pendingBefore = new Map(options.pendingInputAcksRef.current);
    vi.mocked(socket.send).mockImplementationOnce(() => {
      throw new Error("socket closed");
    });

    expect(send(message)).toBe(false);
    expect(options.pendingInputAcksRef.current).toEqual(pendingBefore);
    expect(options.nextInputSequenceRef.current).toBe(65);
  });

  it("tracks the next movement immediately after a previous movement failed to send", () => {
    vi.spyOn(Date, "now").mockReturnValue(1_000);
    const { hook, options, socket } = createSender();
    vi.mocked(socket.send).mockImplementationOnce(() => {
      throw new Error("socket closed");
    });
    const move = { type: "pointer.move", dx: 1, dy: 2 } satisfies ClientMessage;

    expect(hook.result.current.send(move)).toBe(false);
    expect(hook.result.current.send(move)).toBe(true);
    expect(options.pendingMovementAckRef.current?.sequence).toBe(1);
    expect(options.pendingInputAcksRef.current.get(1)).toBe(1_000);
  });

  it("includes input context only when the host advertises v1 support", () => {
    const supported = createSender();
    act(() => {
      supported.hook.result.current.send({
        type: "keyboard.text",
        text: "hello",
        inputContext: "dictation",
      });
    });
    expect(JSON.parse(vi.mocked(supported.socket.send).mock.calls[0]![0] as string)).toMatchObject({
      type: "keyboard.text",
      inputContext: "dictation",
    });

    const legacy = createSender();
    legacy.options.supportsInputContextV1Ref.current = false;
    act(() => {
      legacy.hook.result.current.send({
        type: "keyboard.text",
        text: "hello",
        inputContext: "dictation",
      });
    });
    expect(JSON.parse(vi.mocked(legacy.socket.send).mock.calls[0]![0] as string)).toEqual({
      type: "keyboard.text",
      seq: 1,
      text: "hello",
    });
  });

  it("stays bounded through 500 stalled movement bursts and resumes without replay", () => {
    let now = 1000;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    const { hook, options, socket } = createSender();
    const move = { type: "pointer.move", dx: 1, dy: 1 } satisfies ClientMessage;
    const timings: number[] = [];
    let accepted = 0;
    for (let cycle = 0; cycle < 500; cycle++) {
      now += 250;
      const start = performance.now();
      for (let index = 0; index < 100; index++) {
        if (hook.result.current.send(move)) {
          accepted++;
        }
      }
      timings.push(performance.now() - start);
      expect(options.pendingInputAcksRef.current.size).toBe(1);
      expect(options.pendingMovementAckRef.current?.followingMovementCount).toBe(4);
      options.pendingInputAcksRef.current.clear();
      options.pendingMovementAckRef.current = null;
    }
    expect(accepted).toBe(2500);
    expect(socket.send).toHaveBeenCalledTimes(accepted);
    if (import.meta.env.VITE_AIR_BENCHMARK === "1") {
      timings.sort((a, b) => a - b);
      console.warn("Mock sender, ms per 100 attempts", { median: timings[249], p95: timings[474] });
    }
  });

  it("bounds movement queued behind an acknowledgement barrier", () => {
    vi.spyOn(Date, "now").mockReturnValue(1_000);
    const { hook, options, socket } = createSender();
    const move = { type: "pointer.move", dx: 1, dy: 2 } satisfies ClientMessage;

    act(() => {
      for (let index = 0; index < 7; index += 1) {
        hook.result.current.send(move);
      }
    });

    expect(socket.send).toHaveBeenCalledTimes(5);
    expect(JSON.parse(vi.mocked(socket.send).mock.calls[0]![0] as string)).toMatchObject({
      type: "pointer.move",
      seq: 1,
    });
    expect(options.pendingMovementAckRef.current).toEqual({
      sequence: 1,
      followingMovementCount: 4,
    });
  });

  it("keeps the movement barrier's deadline through a burst of discrete input", () => {
    vi.spyOn(Date, "now").mockReturnValue(1_000);
    const { hook, options } = createSender();
    const { send } = hook.result.current;
    send({ type: "screen.pointer.move", displayId: "display-1", x: 0.3, y: 0.7 });
    for (let index = 0; index < 70; index += 1) {
      send({ type: "keyboard.special", key: "Enter" });
    }

    expect(options.pendingInputAcksRef.current.size).toBe(64);
    expect(options.pendingInputAcksRef.current.get(1)).toBe(1_000);
    expect(options.pendingInputAcksRef.current.has(71)).toBe(true);
    expect(options.pendingMovementAckRef.current?.sequence).toBe(1);
  });

  it("drops movement while the WebSocket send buffer is congested but preserves discrete input", () => {
    vi.spyOn(Date, "now").mockReturnValue(1_000);
    const { hook, rescheduleHealthCheck, socket } = createSender(1024);

    act(() => {
      hook.result.current.send({ type: "pointer.move", dx: 3, dy: 4 });
      hook.result.current.send({ type: "keyboard.special", key: "Enter" });
    });

    expect(socket.send).toHaveBeenCalledTimes(1);
    expect(JSON.parse(vi.mocked(socket.send).mock.calls[0]![0] as string)).toMatchObject({
      type: "keyboard.special",
      key: "Enter",
    });
    expect(rescheduleHealthCheck).toHaveBeenCalledTimes(2);
  });

  it("lets the health scheduler see the first pending acknowledgement", () => {
    vi.spyOn(Date, "now").mockReturnValue(1_000);
    const { hook, options, rescheduleHealthCheck } = createSender();
    rescheduleHealthCheck.mockImplementation(() => {
      expect(options.lastUserActivityAtRef.current).toBe(1_000);
      expect(options.pendingInputAcksRef.current.get(1)).toBe(1_000);
    });

    act(() => {
      hook.result.current.send({ type: "pointer.move", dx: 1, dy: 1 });
    });

    expect(rescheduleHealthCheck).toHaveBeenCalledOnce();
  });
});
