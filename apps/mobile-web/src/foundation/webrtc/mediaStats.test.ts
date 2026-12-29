import { afterEach, expect, it, vi } from "vitest";
import { createMediaStatsReader } from "./mediaStats";

afterEach(() => {
  vi.useRealTimers();
});

it("abandons pending stats on teardown and never starts another request", async () => {
  vi.useFakeTimers();
  const owner = new AbortController();
  const read = createMediaStatsReader(owner.signal);
  const query = vi.fn(() => new Promise<RTCStatsReport>(() => undefined));
  const pending = read(query);
  expect(vi.getTimerCount()).toBe(1);
  owner.abort();
  await expect(pending).resolves.toBeNull();
  await expect(read(query)).resolves.toBeNull();
  expect(query).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

it("preserves timeout and success handling without the ES2024 promise factory", async () => {
  vi.useFakeTimers();
  const read = createMediaStatsReader(new AbortController().signal);
  vi.stubGlobal(
    "Promise",
    Object.defineProperty(class extends Promise<unknown> {}, "withResolvers", { value: undefined }),
  );
  try {
    const report = new Map() as unknown as RTCStatsReport;
    await expect(read(() => Promise.resolve(report))).resolves.toBe(report);
    const pending = read(() => new Promise(() => undefined), 50);
    await vi.advanceTimersByTimeAsync(50);
    await expect(pending).resolves.toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("reclaims native slots on synchronous errors, rejection and late completion", async () => {
  vi.useFakeTimers();
  const read = createMediaStatsReader(new AbortController().signal);
  const report = new Map() as unknown as RTCStatsReport;
  await expect(
    read(() => {
      throw new Error("sync");
    }),
  ).rejects.toThrow("sync");
  await expect(read(() => Promise.reject(new Error("async")))).rejects.toThrow("async");
  const late = Promise.withResolvers<RTCStatsReport>();
  const first = read(() => late.promise, 100);
  await vi.advanceTimersByTimeAsync(100);
  await expect(first).resolves.toBeNull();
  const second = read(() => new Promise(() => undefined), 100);
  await vi.advanceTimersByTimeAsync(100);
  await expect(second).resolves.toBeNull();
  const healthy = vi.fn().mockResolvedValue(report);
  await expect(read(healthy)).resolves.toBeNull();
  expect(healthy).not.toHaveBeenCalled();
  late.reject(new Error("retired"));
  await Promise.resolve();
  await expect(read(healthy)).resolves.toBe(report);
  expect(vi.getTimerCount()).toBe(0);
});
