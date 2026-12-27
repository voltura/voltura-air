import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getAutoRefreshSessionKey } from "../settings/appStorage";
import type { PcProfile } from "../connection/pcProfiles";
import { refreshWithFreshAppUrl, type FreshAppRefreshResult } from "./freshAppRefresh";
import { shouldRefreshWebClient, usePwaLifecycle } from "./usePwaLifecycle";
import { useRefreshHold } from "./refreshActivity";

vi.mock(import("./freshAppRefresh"), async (importOriginal) => ({
  ...(await importOriginal()),
  refreshWithFreshAppUrl: vi.fn(),
}));

const activePc: PcProfile = {
  customName: false,
  id: window.location.origin,
  name: "PC",
  url: window.location.origin,
};
const relayPc: PcProfile = {
  customName: false,
  id: "relay:voltura-cloud-v1:abcdefghijklmnopqrstuv",
  name: "PC",
  url: "https://voltura.se/a/abcdefghijklmnopqrstuv",
  transportMode: "relay",
  relayRouteId: "abcdefghijklmnopqrstuv",
  relayServiceId: "voltura-cloud-v1",
};
const secureDirectPc: PcProfile = {
  ...relayPc,
  url: "https://voltura.se/s/abcdefghijklmnopqrstuv",
  transportMode: "secure-direct",
};
const successfulRefresh: FreshAppRefreshResult = {
  navigationStarted: true,
  navigationMethod: "replace",
  warnings: [],
};
const failedRefresh: FreshAppRefreshResult = {
  navigationStarted: false,
  navigationMethod: null,
  warnings: ["failed"],
};

function createOptions(
  hostStatus: { webClientBuildId?: string } | null = { webClientBuildId: "build-b" },
  selectedPc: PcProfile = activePc,
) {
  return {
    activePc: selectedPc,
    autoRefresh: true,
    clientId: "client-a",
    hostStatus,
    state: "paired" as const,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, reject, resolve };
}

beforeEach(() => {
  vi.stubGlobal("__WEB_BUILD_ID__", "build-a");
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({ matches: false })),
  );
  vi.mocked(refreshWithFreshAppUrl).mockReset();
  sessionStorage.clear();
});

describe("PWA web build refresh", () => {
  it("defers manual and automatic refresh until all active owners have released", async () => {
    vi.mocked(refreshWithFreshAppUrl).mockResolvedValue(successfulRefresh);
    const view = renderHook(
      ({ camera, editing }) => {
        useRefreshHold(camera);
        useRefreshHold(editing);
        return usePwaLifecycle(createOptions());
      },
      { initialProps: { camera: true, editing: true } },
    );
    await act(async () => view.result.current.refreshInstalledApp());
    expect(refreshWithFreshAppUrl).not.toHaveBeenCalled();
    view.rerender({ camera: false, editing: true });
    expect(refreshWithFreshAppUrl).not.toHaveBeenCalled();
    view.rerender({ camera: false, editing: false });
    await waitFor(() => expect(refreshWithFreshAppUrl).toHaveBeenCalledOnce());
    view.unmount();
  });
  it("consumes an install prompt once even for simultaneous clicks", async () => {
    const choice = deferred<{ outcome: "accepted" | "dismissed"; platform: string }>();
    const prompt = vi.fn(() => Promise.resolve());
    const { result } = renderHook(() =>
      usePwaLifecycle({ ...createOptions(), autoRefresh: false }),
    );
    act(() => {
      window.dispatchEvent(
        Object.assign(new Event("beforeinstallprompt"), { prompt, userChoice: choice.promise }),
      );
    });
    let install!: Promise<void>;
    act(() => {
      install = result.current.installApp();
      void result.current.installApp();
    });
    expect(prompt).toHaveBeenCalledOnce();
    await act(async () => {
      choice.resolve({ outcome: "accepted", platform: "web" });
      await install;
    });
    expect(result.current.isInstalled).toBe(true);
  });

  it("contains rejected install prompts and exposes recovery feedback", async () => {
    const { result } = renderHook(() =>
      usePwaLifecycle({ ...createOptions(), autoRefresh: false }),
    );
    act(() => {
      window.dispatchEvent(
        Object.assign(new Event("beforeinstallprompt"), {
          prompt: () => Promise.reject(new Error("unavailable")),
          userChoice: Promise.resolve({ outcome: "dismissed", platform: "web" }),
        }),
      );
    });
    await act(() => result.current.installApp());
    expect(result.current.installPrompt).toBeNull();
    expect(result.current.refreshMessage).toContain("browser's install menu");
  });

  it("does not clear a replacement prompt when an older choice completes", async () => {
    const choice = deferred<{ outcome: "accepted" | "dismissed"; platform: string }>();
    const { result } = renderHook(() =>
      usePwaLifecycle({ ...createOptions(), autoRefresh: false }),
    );
    act(() => {
      window.dispatchEvent(
        Object.assign(new Event("beforeinstallprompt"), {
          prompt: () => Promise.resolve(),
          userChoice: choice.promise,
        }),
      );
    });
    let install!: Promise<void>;
    act(() => {
      install = result.current.installApp();
    });
    const replacement = Object.assign(new Event("beforeinstallprompt"), {
      prompt: () => Promise.resolve(),
      userChoice: Promise.resolve({ outcome: "dismissed", platform: "web" }),
    });
    act(() => {
      window.dispatchEvent(replacement);
    });
    await act(async () => {
      choice.resolve({ outcome: "dismissed", platform: "web" });
      await install;
    });
    expect(result.current.installPrompt).toBe(replacement);
  });
  it("refreshes only when a direct host serves a different compiled web build", () => {
    expect(shouldRefreshWebClient(activePc, undefined)).toBe(false);
    expect(shouldRefreshWebClient(activePc, "build-a")).toBe(false);
    expect(shouldRefreshWebClient(activePc, "build-b")).toBe(true);
    expect(shouldRefreshWebClient({ ...activePc, url: "https://other-pc.local" }, "build-b")).toBe(
      false,
    );
    expect(shouldRefreshWebClient(relayPc, "build-b")).toBe(false);
    expect(shouldRefreshWebClient(secureDirectPc, "build-b")).toBe(false);
  });

  it("does not refresh a hosted relay client to the PC's direct web build", () => {
    renderHook(() => usePwaLifecycle(createOptions({ webClientBuildId: "build-b" }, relayPc)));

    expect(refreshWithFreshAppUrl).not.toHaveBeenCalled();
  });

  it("does not auto-refresh the same host build again when session storage is unavailable", async () => {
    const previousUrl = window.location.href;
    const storage = vi.spyOn(window, "sessionStorage", "get").mockImplementation(() => {
      throw new Error("Storage unavailable");
    });
    window.history.replaceState(null, "", "/?refresh=host%3Abuild-b");
    vi.mocked(refreshWithFreshAppUrl).mockResolvedValue(successfulRefresh);

    try {
      const view = renderHook(({ options }) => usePwaLifecycle(options), {
        initialProps: { options: createOptions() },
      });
      expect(refreshWithFreshAppUrl).not.toHaveBeenCalled();

      view.rerender({ options: createOptions({ webClientBuildId: "build-c" }) });
      expect(refreshWithFreshAppUrl).toHaveBeenCalledExactlyOnceWith(
        undefined,
        expect.any(Function),
        "host:build-c",
      );
      await act(() => Promise.resolve());
    } finally {
      storage.mockRestore();
      window.history.replaceState(null, "", previousUrl);
    }
  });

  it("commits the automatic guard at navigation and suppresses a later duplicate", async () => {
    const refreshKey = getAutoRefreshSessionKey("client-a", activePc.id, "build-b");
    vi.mocked(refreshWithFreshAppUrl).mockImplementation((_environment, beforeNavigate) => {
      expect(sessionStorage.getItem(refreshKey)).toBeNull();
      beforeNavigate?.();
      return Promise.resolve(successfulRefresh);
    });
    const { rerender } = renderHook(({ options }) => usePwaLifecycle(options), {
      initialProps: { options: createOptions() },
    });

    await waitFor(() => {
      expect(sessionStorage.getItem(refreshKey)).toBe("true");
    });
    rerender({ options: createOptions({ webClientBuildId: "build-b" }) });

    expect(refreshWithFreshAppUrl).toHaveBeenCalledOnce();
  });

  it("deduplicates concurrent automatic messages before navigation starts", async () => {
    const pending = deferred<FreshAppRefreshResult>();
    let beforeNavigate: (() => void) | undefined;
    vi.mocked(refreshWithFreshAppUrl).mockImplementation((_environment, before) => {
      beforeNavigate = before;
      return pending.promise;
    });
    const { rerender } = renderHook(({ options }) => usePwaLifecycle(options), {
      initialProps: { options: createOptions() },
    });
    await waitFor(() => {
      expect(refreshWithFreshAppUrl).toHaveBeenCalledOnce();
    });

    rerender({ options: createOptions({ webClientBuildId: "build-b" }) });
    expect(refreshWithFreshAppUrl).toHaveBeenCalledOnce();
    act(() => {
      beforeNavigate?.();
      pending.resolve(successfulRefresh);
    });
    await pending.promise;
  });

  it("removes a failed guard and retries on a later status event for the same build", async () => {
    vi.mocked(refreshWithFreshAppUrl)
      .mockImplementationOnce((_environment, beforeNavigate) => {
        beforeNavigate?.();
        return Promise.resolve(failedRefresh);
      })
      .mockImplementationOnce((_environment, beforeNavigate) => {
        beforeNavigate?.();
        return Promise.resolve(successfulRefresh);
      });
    const refreshKey = getAutoRefreshSessionKey("client-a", activePc.id, "build-b");
    const { result, rerender } = renderHook(({ options }) => usePwaLifecycle(options), {
      initialProps: { options: createOptions() },
    });

    await waitFor(() => {
      expect(result.current.refreshMessage).toContain("Could not refresh");
    });
    expect(sessionStorage.getItem(refreshKey)).toBeNull();
    rerender({ options: createOptions({ webClientBuildId: "build-b" }) });

    await waitFor(() => {
      expect(refreshWithFreshAppUrl).toHaveBeenCalledTimes(2);
    });
    expect(sessionStorage.getItem(refreshKey)).toBe("true");
  });

  it("handles a rejected manual refresh and permits another attempt", async () => {
    vi.mocked(refreshWithFreshAppUrl).mockRejectedValueOnce(new Error("boundary"));
    const { result } = renderHook(() => usePwaLifecycle(createOptions(null)));

    await expect(act(async () => result.current.refreshInstalledApp())).resolves.toBeUndefined();
    expect(result.current.refreshMessage).toContain("Could not refresh");
    vi.mocked(refreshWithFreshAppUrl).mockResolvedValueOnce(successfulRefresh);
    await act(async () => result.current.refreshInstalledApp());

    expect(refreshWithFreshAppUrl).toHaveBeenCalledTimes(2);
  });

  it("shares one active refresh between automatic and manual callers", async () => {
    const pending = deferred<FreshAppRefreshResult>();
    vi.mocked(refreshWithFreshAppUrl).mockReturnValue(pending.promise);
    const { result } = renderHook(() => usePwaLifecycle(createOptions()));
    await waitFor(() => {
      expect(refreshWithFreshAppUrl).toHaveBeenCalledOnce();
    });

    let manualRefresh!: Promise<void>;
    act(() => {
      manualRefresh = result.current.refreshInstalledApp();
    });
    expect(refreshWithFreshAppUrl).toHaveBeenCalledOnce();
    act(() => {
      pending.resolve(successfulRefresh);
    });
    await manualRefresh;
  });
});

describe("refresh and installation ownership", () => {
  it("does not start local app reset while the tab is hidden and checks on return", async () => {
    vi.mocked(refreshWithFreshAppUrl).mockResolvedValue(successfulRefresh);
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    try {
      const view = renderHook(() => usePwaLifecycle(createOptions()));
      expect(refreshWithFreshAppUrl).not.toHaveBeenCalled();
      visibility.mockReturnValue("visible");
      await act(async () => {
        document.dispatchEvent(new Event("visibilitychange"));
        await Promise.resolve();
      });
      expect(refreshWithFreshAppUrl).toHaveBeenCalledOnce();
      view.unmount();
    } finally {
      visibility.mockRestore();
    }
  });

  it("abandons direct refresh when a different PC takes over before navigation", async () => {
    const pending = deferred<FreshAppRefreshResult>();
    let go!: () => void | false;
    vi.mocked(refreshWithFreshAppUrl).mockImplementation((_env, commit) => {
      go = commit!;
      return pending.promise;
    });
    const view = renderHook(({ pc }) => usePwaLifecycle(createOptions(undefined, pc)), {
      initialProps: { pc: activePc },
    });
    view.rerender({ pc: relayPc });
    try {
      expect(go()).toBe(false);
      expect(
        sessionStorage.getItem(getAutoRefreshSessionKey("client-a", activePc.id, "build-b")),
      ).toBeNull();
    } finally {
      pending.resolve(failedRefresh);
      await act(() => pending.promise);
    }
    expect(view.result.current.refreshMessage).not.toContain("Could not refresh");
  });

  it("refreshes the newest build without marking an earlier build as loaded", async () => {
    const pending = deferred<FreshAppRefreshResult>();
    let go!: () => void | false;
    vi.mocked(refreshWithFreshAppUrl)
      .mockImplementationOnce((_env, commit) => {
        go = commit!;
        return pending.promise;
      })
      .mockImplementationOnce((_env, commit) => {
        commit?.();
        return Promise.resolve(successfulRefresh);
      });
    const view = renderHook(
      ({ build }) => usePwaLifecycle(createOptions({ webClientBuildId: build })),
      { initialProps: { build: "build-b" } },
    );
    view.rerender({ build: "build-c" });
    const allowed = go();
    pending.resolve(allowed === false ? failedRefresh : successfulRefresh);
    await act(() => pending.promise);
    expect(allowed).toBe(false);
    expect(refreshWithFreshAppUrl).toHaveBeenLastCalledWith(
      undefined,
      expect.any(Function),
      "host:build-c",
    );
    expect(
      sessionStorage.getItem(getAutoRefreshSessionKey("client-a", activePc.id, "build-b")),
    ).toBeNull();
    expect(
      sessionStorage.getItem(getAutoRefreshSessionKey("client-a", activePc.id, "build-c")),
    ).toBe("true");
  });

  it("discards a late install failure when appinstalled already confirmed success", async () => {
    const pending = deferred<void>();
    const view = renderHook(() => usePwaLifecycle({ ...createOptions(), autoRefresh: false }));
    act(() => {
      window.dispatchEvent(
        Object.assign(new Event("beforeinstallprompt"), {
          prompt: () => pending.promise,
          userChoice: Promise.resolve({ outcome: "accepted", platform: "web" }),
        }),
      );
    });
    let install!: Promise<void>;
    act(() => {
      install = view.result.current.installApp();
      window.dispatchEvent(new Event("appinstalled"));
    });
    await act(async () => {
      pending.reject(new Error("obsolete"));
      await install;
    });
    expect(view.result.current.isInstalled).toBe(true);
    expect(view.result.current.refreshMessage).not.toContain("Could not open");
  });

  it("does not invoke a retained install prompt after unmount", async () => {
    const prompt = vi.fn(() => Promise.resolve());
    const view = renderHook(() => usePwaLifecycle({ ...createOptions(), autoRefresh: false }));
    act(() => {
      window.dispatchEvent(
        Object.assign(new Event("beforeinstallprompt"), {
          prompt,
          userChoice: Promise.resolve({ outcome: "dismissed", platform: "web" }),
        }),
      );
    });
    const install = view.result.current.installApp;
    view.unmount();
    await install();
    expect(prompt).not.toHaveBeenCalled();
  });

  it("does not run cache reset from a stale manual refresh callback", async () => {
    vi.mocked(refreshWithFreshAppUrl).mockResolvedValue(successfulRefresh);
    const view = renderHook(() => usePwaLifecycle({ ...createOptions(), autoRefresh: false }));
    const refresh = view.result.current.refreshInstalledApp;
    view.unmount();
    await refresh();
    expect(refreshWithFreshAppUrl).not.toHaveBeenCalled();
  });
});
