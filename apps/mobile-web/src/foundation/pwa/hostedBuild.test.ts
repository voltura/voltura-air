import { afterEach, describe, expect, it, vi } from "vitest";
import { hostedBuildUrl, readHostedBuild, watchHostedBuild } from "./hostedBuild";
import { acquireRefreshHold } from "./refreshActivity";
import { refreshWithFreshAppUrl } from "./freshAppRefresh";

const url = new URL("https://example.test/air/app/web-build-id.txt");
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("hosted app checks", () => {
  it("isolates build channels and never sends the launch query or fragment", () => {
    const location = { href: "https://example.test/air/app/?sample=one#two" };
    expect(hostedBuildUrl("/air/app/", location)).toEqual(url);
    expect(hostedBuildUrl("/air/dev-app/", location)).toBeNull();
    expect(hostedBuildUrl("//example.test/", location)).toBeNull();
    expect(hostedBuildUrl("/", location)).toBeNull();
    expect(hostedBuildUrl("/air/app/", { href: "http://example.test/air/app/" })).toBeNull();
  });

  it.each(["<html>not a marker</html>", "x".repeat(131), "two\nlines", ""])(
    "rejects malformed or oversized responses",
    async (content) => {
      vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(content)));
      await expect(readHostedBuild(url, new AbortController().signal)).resolves.toBeNull();
    },
  );

  it("checks only when idle and cancels all observation on cleanup", async () => {
    vi.useFakeTimers();
    const fetch = vi.fn().mockResolvedValue(new Response("build-b\n"));
    vi.stubGlobal("fetch", fetch);
    const update = vi.fn();
    const stop = watchHostedBuild(url, update);
    try {
      document.dispatchEvent(Object.assign(new Event("pointerdown"), { pointerId: 1 }));
      await vi.advanceTimersByTimeAsync(5000);
      expect(fetch).not.toHaveBeenCalled();
      document.dispatchEvent(Object.assign(new Event("pointerup"), { pointerId: 1 }));
      await vi.advanceTimersByTimeAsync(2000);
      expect(fetch).toHaveBeenCalledWith(
        url,
        expect.objectContaining({
          cache: "no-store",
          credentials: "omit",
          redirect: "error",
          mode: "same-origin",
        }),
      );
      expect(update).toHaveBeenCalledExactlyOnceWith("build-b");
    } finally {
      stop();
    }
    expect(vi.getTimerCount()).toBe(0);
  });

  it("uses network-first navigation without clearing the installed shell for hosted updates", async () => {
    const replace = vi.fn(),
      getCacheNames = vi.fn(),
      getRegistration = vi.fn();
    const result = await refreshWithFreshAppUrl(
      {
        appScope: url.href,
        createFreshUrl: () => url.href,
        getRegistration,
        getCacheNames,
        deleteCache: vi.fn(),
        replace,
        reload: vi.fn(),
      },
      undefined,
      "hosted:new",
    );
    expect(result.navigationStarted).toBe(true);
    expect(getCacheNames).not.toHaveBeenCalled();
    expect(getRegistration).not.toHaveBeenCalled();
  });

  it.each(["registration", "cache"])("rechecks for work during %s lookup", async (step) => {
    let release: (() => void) | undefined;
    const unregister = vi.fn(),
      deleteCache = vi.fn();
    const replace = vi.fn(),
      reload = vi.fn();
    try {
      const result = await refreshWithFreshAppUrl({
        appScope: url.href,
        createFreshUrl: () => url.href,
        getRegistration: () => {
          if (step === "cache") {
            return Promise.resolve(undefined);
          }
          release = acquireRefreshHold();
          return Promise.resolve({ scope: url.href, unregister });
        },
        getCacheNames: () => {
          release = acquireRefreshHold();
          return Promise.resolve([
            "voltura-air:scope:" + encodeURIComponent(url.pathname) + ":test",
          ]);
        },
        deleteCache,
        replace,
        reload,
      });
      expect(result.navigationStarted).toBe(false);
      expect(unregister).not.toHaveBeenCalled();
      expect(deleteCache).not.toHaveBeenCalled();
      expect(replace).not.toHaveBeenCalled();
      expect(reload).not.toHaveBeenCalled();
    } finally {
      release?.();
    }
  });
});

describe("build marker lifecycle", () => {
  it("releases a refused response body immediately", async () => {
    const cancel = vi.fn();
    const response = new Response(new ReadableStream({ cancel }), {
      headers: { "content-length": "400" },
    });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response));
    expect(await readHostedBuild(url, new AbortController().signal)).toBeNull();
    expect(cancel).toHaveBeenCalledOnce();
  });

  it("does not splice separate build IDs through a byte order mark at a chunk boundary", async () => {
    const response = new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode("first"));
          controller.enqueue(new TextEncoder().encode("\ufeffsecond"));
          controller.close();
        },
      }),
    );
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response));
    expect(await readHostedBuild(url, new AbortController().signal)).toBeNull();
  });

  it("resumes checks after a held pointer is lost on blur", async () => {
    vi.useFakeTimers();
    const update = vi.fn();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("new-build")));
    const stop = watchHostedBuild(url, update);
    try {
      document.dispatchEvent(Object.assign(new Event("pointerdown"), { pointerId: 1 }));
      window.dispatchEvent(new Event("blur"));
      window.dispatchEvent(new Event("focus"));
      await vi.advanceTimersByTimeAsync(2100);
      expect(update).toHaveBeenCalledOnce();
    } finally {
      stop();
    }
  });

  it("suspends checks on pagehide and rechecks on pageshow while visibility stays visible", async () => {
    vi.useFakeTimers();
    const update = vi.fn();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("new-build")));
    const stop = watchHostedBuild(url, update);
    try {
      window.dispatchEvent(new Event("pagehide"));
      await vi.advanceTimersByTimeAsync(2100);
      expect(update).not.toHaveBeenCalled();
      window.dispatchEvent(new Event("pageshow"));
      await vi.advanceTimersByTimeAsync(2100);
      expect(update).toHaveBeenCalledOnce();
    } finally {
      stop();
    }
  });

  it("returns to the regular schedule after a network timeout", async () => {
    vi.useFakeTimers();
    const update = vi.fn();
    const fetch = vi
      .fn()
      .mockImplementationOnce(
        (_url: URL, init: RequestInit) =>
          new Promise((_, reject) => {
            init.signal?.addEventListener("abort", () =>
              reject(new DOMException("Aborted", "AbortError")),
            );
          }),
      )
      .mockResolvedValueOnce(new Response("new-build"));
    vi.stubGlobal("fetch", fetch);
    const stop = watchHostedBuild(url, update);
    try {
      await vi.advanceTimersByTimeAsync(61000);
      expect(fetch).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(15 * 60000);
      expect(update).toHaveBeenCalledOnce();
    } finally {
      stop();
    }
    expect(vi.getTimerCount()).toBe(0);
  });

  it("retains the activity-based retry after a check is interrupted", async () => {
    vi.useFakeTimers();
    const update = vi.fn();
    const fetch = vi
      .fn()
      .mockImplementationOnce(
        (_url: URL, init: RequestInit) =>
          new Promise((_, reject) => {
            init.signal?.addEventListener("abort", () =>
              reject(new DOMException("Aborted", "AbortError")),
            );
          }),
      )
      .mockResolvedValueOnce(new Response("new-build"));
    vi.stubGlobal("fetch", fetch);
    const stop = watchHostedBuild(url, update);
    try {
      await vi.advanceTimersByTimeAsync(2000);
      document.dispatchEvent(new Event("input"));
      await vi.advanceTimersByTimeAsync(60100);
      expect(fetch).toHaveBeenCalledTimes(2);
      expect(update).toHaveBeenCalledOnce();
    } finally {
      stop();
    }
    expect(vi.getTimerCount()).toBe(0);
  });
});
