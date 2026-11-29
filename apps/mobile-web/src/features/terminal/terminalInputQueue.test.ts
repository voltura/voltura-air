import { describe, expect, it, vi } from "vitest";
import {
  limitTerminalPaste,
  maximumQueuedTerminalInputBytes,
  maximumTerminalBufferedAmountBytes,
  TerminalInputQueue,
} from "./terminalInputQueue";

class FakeChannel {
  readonly addEventListener = vi.fn();
  bufferedAmount = 0;
  bufferedAmountLowThreshold = 0;
  readonly removeEventListener = vi.fn();
  readyState = "open";
  readonly send = vi.fn();
}

describe("TerminalInputQueue", () => {
  it("keeps WebRTC buffering bounded and flushes after bufferedamountlow", () => {
    const queue = new TerminalInputQueue();
    const channel = new FakeChannel();
    channel.bufferedAmount = maximumTerminalBufferedAmountBytes;
    queue.connect(channel as unknown as RTCDataChannel);

    expect(queue.enqueue(new Uint8Array(64 * 1024))).toBe(true);
    expect(channel.send).not.toHaveBeenCalled();

    channel.bufferedAmount = 0;
    const listener = channel.addEventListener.mock.calls.find(
      ([type]) => type === "bufferedamountlow",
    )?.[1] as (() => void) | undefined;
    listener?.();
    expect(channel.send).toHaveBeenCalledTimes(4);
  });

  it("rejects input beyond the explicit 256 KiB queue instead of growing", () => {
    const queue = new TerminalInputQueue();
    expect(queue.enqueue(new Uint8Array(maximumQueuedTerminalInputBytes))).toBe(true);
    expect(queue.enqueue(Uint8Array.of(1))).toBe(false);
  });

  it("reports a transport failure when DataChannel send throws", () => {
    const failed = vi.fn();
    const queue = new TerminalInputQueue(failed);
    const channel = new FakeChannel();
    channel.send.mockImplementation(() => {
      throw new DOMException("closed", "OperationError");
    });
    queue.connect(channel as unknown as RTCDataChannel);

    expect(queue.enqueue(Uint8Array.of(1))).toBe(true);
    expect(failed).toHaveBeenCalledOnce();
    expect(channel.removeEventListener).toHaveBeenCalledWith(
      "bufferedamountlow",
      expect.any(Function),
    );
  });

  it("drains a backlog in order and retries only the unsent suffix after failure", () => {
    const sent: number[] = [];
    const queue = new TerminalInputQueue();
    const first = new FakeChannel();
    first.send.mockImplementation((record: ArrayBuffer) => {
      if (sent.length === 1000) {
        throw new DOMException("closed", "OperationError");
      }
      sent.push(new Uint8Array(record).at(-1)!);
    });
    const values = Array.from({ length: 4000 }, (_, index) => index % 256);
    values.forEach((value) => {
      queue.enqueue(Uint8Array.of(value));
    });
    queue.connect(first as unknown as RTCDataChannel);
    expect(sent).toEqual(values.slice(0, 1000));

    const replacement = new FakeChannel();
    replacement.send.mockImplementation((record: ArrayBuffer) => {
      sent.push(new Uint8Array(record).at(-1)!);
    });
    queue.connect(replacement as unknown as RTCDataChannel);
    expect(sent).toEqual(values);
  });

  it("coalesces resize records behind the same WebRTC buffer cap", () => {
    const queue = new TerminalInputQueue();
    const channel = new FakeChannel();
    channel.bufferedAmount = maximumTerminalBufferedAmountBytes;
    queue.connect(channel as unknown as RTCDataChannel);
    const first = new ArrayBuffer(5);
    const latest = new ArrayBuffer(5);

    queue.enqueueResize(first);
    queue.enqueueResize(latest);
    expect(channel.send).not.toHaveBeenCalled();

    channel.bufferedAmount = 0;
    const listener = channel.addEventListener.mock.calls.find(
      ([type]) => type === "bufferedamountlow",
    )?.[1] as (() => void) | undefined;
    listener?.();
    expect(channel.send).toHaveBeenCalledOnce();
    expect(channel.send).toHaveBeenCalledWith(latest);
  });

  it("limits paste without splitting a UTF-8 code point", () => {
    const limited = limitTerminalPaste(`${"a".repeat(65_535)}å`, 65_536);
    expect(limited.truncated).toBe(true);
    expect(new TextEncoder().encode(limited.text)).toHaveLength(65_535);
  });
});
