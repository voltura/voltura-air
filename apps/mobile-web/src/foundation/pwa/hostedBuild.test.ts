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
