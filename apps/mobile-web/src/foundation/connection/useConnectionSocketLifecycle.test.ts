import { decodeServerFrame, lazyServerFrameHandler, type ServerFrame } from "./serverFrame";
import { describe, expect, it, vi } from "vitest";
import { getConnectionTimeoutMs } from "./useConnectionSocketLifecycle";

describe("getConnectionTimeoutMs", () => {
  it("keeps direct connections at three seconds", () => {
    expect(getConnectionTimeoutMs(undefined)).toBe(3000);
  });

  it("allows relay connections ten seconds", () => {
    expect(getConnectionTimeoutMs("relay")).toBe(10000);
  });
});

describe("decodeServerFrame", () => {
  it("routes by the top-level type instead of protocol names inside message text", () => {
    expect(
      decodeServerFrame(
        JSON.stringify({
          type: "ai.assistant.message",
          text: 'Use "terminal.start" or "file.transfer.open" only when requested.',
        }),
      )?.type,
    ).toBe("ai.assistant.message");
  });

  it("rejects malformed and non-object frames", () => {
    expect(decodeServerFrame("not json")).toBeNull();
    expect(decodeServerFrame(JSON.stringify(["ai.assistant.message"]))).toBeNull();
  });
});

describe("lazyServerFrameHandler", () => {
  const frame = (sequence: number) => ({
    type: "ai.assistant.message",
    value: { sequence },
    length: 60,
  });

  it("uses one import and preserves order across queued and later frames", async () => {
    const load = vi.fn(() =>
      Promise.resolve(({ value }: ServerFrame) =>
        Number(value.sequence) > 0 ? Number(value.sequence) : null,
      ),
    );
    const received: number[] = [];
    const fail = vi.fn();
    const handle = lazyServerFrameHandler(
      load,
      () => true,
      (n) => received.push(n),
      fail,
    );
    const burst = [handle(frame(1)), handle(frame(-1)), handle(frame(2))];
    expect(received).toEqual([]);
    await Promise.all(burst);
    await handle(frame(3));
    expect(received).toEqual([1, 2, 3]);
    expect(load).toHaveBeenCalledOnce();
    expect(fail).not.toHaveBeenCalled();
  });

  it("drops work from a retired socket and reports a load failure only while active", async () => {
    let active = true;
    const validate = vi.fn(() => 1);
    const receive = vi.fn();
    const fail = vi.fn();
    const handle = lazyServerFrameHandler(
      () => Promise.resolve(validate),
      () => active,
      receive,
      fail,
    );
    const broken = lazyServerFrameHandler(
      () => Promise.reject(new Error("Unavailable chunk")),
      () => active,
      receive,
      fail,
    );
    const pending = [handle(frame(1)), broken(frame(2))];
    active = false;
    await Promise.all(pending);
    expect(validate).not.toHaveBeenCalled();
    expect(receive).not.toHaveBeenCalled();
    expect(fail).not.toHaveBeenCalled();

    active = true;
    await broken(frame(3));
    expect(fail).toHaveBeenCalledOnce();
  });
});
