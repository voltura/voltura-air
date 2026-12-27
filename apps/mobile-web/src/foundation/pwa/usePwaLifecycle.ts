import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { appRefreshBlocked, useRefreshBlocked } from "./refreshActivity";
import { hostedBuildUrl, watchHostedBuild } from "./hostedBuild";
import {
  getAutoRefreshSessionKey,
  loadKeepDeviceScreenOn,
  saveKeepDeviceScreenOn,
} from "../settings/appStorage";
import { supportsScreenWakeLock, useScreenWakeLock } from "../platform/useScreenWakeLock";
import { usePersistentStorage } from "./usePersistentStorage";
import type { ConnectionState } from "../connection/connectionTypes";
import type { PcProfile } from "../connection/pcProfiles";
import type { HostStatusMetadata } from "../protocol/messages";
import {
  hasRefreshUrlGuard,
  refreshWithFreshAppUrl,
  type FreshAppRefreshResult,
} from "./freshAppRefresh";

export type BeforeInstallPromptEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform: string }>;
};

declare global {
  interface Navigator {
    standalone?: boolean;
  }
}

interface PwaLifecycleOptions {
  activePc: PcProfile | null;
  autoRefresh: boolean;
  clientId: string;
  hostStatus: HostStatusMetadata | null;
  state: ConnectionState;
}

export function usePwaLifecycle({
  activePc,
  autoRefresh,
  clientId,
  hostStatus,
  state,
}: PwaLifecycleOptions) {
  const [keepDeviceScreenOn, setKeepDeviceScreenOnState] = useState(loadKeepDeviceScreenOn);
  const screenWakeLockSupported = supportsScreenWakeLock();
  useScreenWakeLock(keepDeviceScreenOn && state === "paired");
  const { protectSavedData, storageProtection } = usePersistentStorage();
  const setKeepDeviceScreenOn = useCallback((enabled: boolean) => {
    saveKeepDeviceScreenOn(enabled);
    setKeepDeviceScreenOnState(enabled);
  }, []);
  const [installPrompt, setInstallPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const installPromptRef = useRef<BeforeInstallPromptEvent | null>(null);
  const [isInstalled, setIsInstalled] = useState(() => isRunningStandalone());
  const [refreshMessage, setRefreshMessage] = useState(
    "Refresh if the home screen app looks stale.",
  );
  const blocked = useRefreshBlocked();
  const manualPendingRef = useRef(false);
  const [hostedBuild, setHostedBuild] = useState<string | null>(null);
  const [visible, setVisible] = useState(() => document.visibilityState === "visible");
  const isMountedRef = useRef(true);
  const pagePresent = useRef(true);
  const installGeneration = useRef(0);
  const hosted = activePc?.transportMode !== undefined;
  const id = hosted ? hostedBuild : hostStatus?.webClientBuildId;
  const refreshValue =
    id && activePc && (hosted ? id !== __WEB_BUILD_ID__ : shouldRefreshWebClient(activePc, id))
      ? (hosted ? "hosted:" : "host:") + id
      : null;
  const refreshKey =
    autoRefresh && state === "paired" && !blocked && visible && activePc && refreshValue && id
      ? getAutoRefreshSessionKey(clientId, activePc.id, hosted ? refreshValue : id)
      : null;
  const currentKey = useRef(refreshKey);
  const refreshAttemptRef = useRef<{
    key: string | undefined;
    promise: Promise<FreshAppRefreshResult>;
  } | null>(null);
  useLayoutEffect(() => {
    currentKey.current = refreshKey;
  }, [refreshKey]);

  useLayoutEffect(() => {
    isMountedRef.current = true;
    const visibility = () =>
      setVisible(pagePresent.current && document.visibilityState === "visible");
    const pageHide = () => {
      pagePresent.current = false;
      setVisible(false);
    };
    const pageShow = () => {
      pagePresent.current = true;
      visibility();
    };
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("pagehide", pageHide);
    window.addEventListener("pageshow", pageShow);
    return () => {
      isMountedRef.current = false;
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("pagehide", pageHide);
      window.removeEventListener("pageshow", pageShow);
    };
  }, []);

  useEffect(() => {
    const onBeforeInstallPrompt = (event: Event) => {
      event.preventDefault();
      installGeneration.current += 1;
      installPromptRef.current = event as BeforeInstallPromptEvent;
      setInstallPrompt(event as BeforeInstallPromptEvent);
    };
    const onAppInstalled = () => {
      installGeneration.current += 1;
      setIsInstalled(true);
      installPromptRef.current = null;
      setInstallPrompt(null);
    };

    window.addEventListener("beforeinstallprompt", onBeforeInstallPrompt);
    window.addEventListener("appinstalled", onAppInstalled);

    return () => {
      window.removeEventListener("beforeinstallprompt", onBeforeInstallPrompt);
      window.removeEventListener("appinstalled", onAppInstalled);
    };
  }, []);

  const installApp = async () => {
    const prompt = installPromptRef.current;
    const generation = installGeneration.current;
    if (!prompt || !isMountedRef.current) {
      return;
    }
    installPromptRef.current = null;
    setInstallPrompt(null);
    try {
      const [, choice] = await Promise.all([prompt.prompt(), prompt.userChoice]);
      if (
        choice.outcome === "accepted" &&
        isMountedRef.current &&
        installGeneration.current === generation
      ) {
        setIsInstalled(true);
      }
    } catch {
      if (isMountedRef.current && installGeneration.current === generation) {
        setRefreshMessage(
          "Could not open the install prompt. Use your browser's install menu to try again.",
        );
      }
    }
  };

  const runRefreshAttempt = useCallback(function run(
    key?: string,
    value?: string,
  ): Promise<FreshAppRefreshResult> {
    const active = refreshAttemptRef.current;
    if (active) {
      if (!key || active.key === key) {
        return active.promise;
      }
      // A newer build can arrive during an asynchronous direct-host reset.
      // Only the current build may navigate or acquire its session guard.
      return active.promise.then((result) => {
        if (
          !result.navigationStarted &&
          isMountedRef.current &&
          currentKey.current === key &&
          !appRefreshBlocked() &&
          !hasRefreshGuard(key)
        ) {
          return run(key, value);
        }
        return result;
      });
    }
    const attempt = (async () => {
      let result: FreshAppRefreshResult;
      let committed = false;
      try {
        result = await refreshWithFreshAppUrl(
          undefined,
          () => {
            if (
              !isMountedRef.current ||
              (key &&
                (key !== currentKey.current ||
                  !pagePresent.current ||
                  document.visibilityState !== "visible"))
            ) {
              return false;
            }
            if (key) {
              committed = true;
              setRefreshGuard(key);
            }
            return undefined;
          },
          value,
        );
      } catch {
        result = {
          navigationStarted: false,
          navigationMethod: null,
          warnings: ["Refresh failed."],
        };
      }
      if (key && committed && !result.navigationStarted) {
        clearRefreshGuard(key);
      }
      return result;
    })();
    refreshAttemptRef.current = { key, promise: attempt };
    void attempt.then(() => {
      if (refreshAttemptRef.current?.promise === attempt) {
        refreshAttemptRef.current = null;
      }
    });
    return attempt;
  }, []);

  const refreshInstalledApp = useCallback(async () => {
    if (!isMountedRef.current) {
      return;
    }
    if (appRefreshBlocked()) {
      manualPendingRef.current = true;
      setRefreshMessage("Refresh queued. Finish the current session or clear unsaved work first.");
      return;
    }
    manualPendingRef.current = false;
    setRefreshMessage("Refreshing app...");
    const result = await runRefreshAttempt();
    if (!result.navigationStarted && isMountedRef.current) {
      if (appRefreshBlocked()) {
        manualPendingRef.current = true;
        setRefreshMessage("Refresh queued until your work is finished.");
        return;
      }
      setRefreshMessage(
        "Could not refresh the app. Check this browser's site permissions and try again.",
      );
    }
  }, [runRefreshAttempt]);

  useEffect(() => {
    if (manualPendingRef.current && !blocked) {
      void refreshInstalledApp();
    }
  }, [blocked, refreshInstalledApp]);

  useEffect(() => {
    if (!autoRefresh || blocked || state !== "paired" || !activePc?.transportMode) {
      return;
    }
    const url = hostedBuildUrl(import.meta.env.BASE_URL, window.location);
    if (url) {
      return watchHostedBuild(url, setHostedBuild);
    }
    return undefined;
  }, [autoRefresh, blocked, state, activePc?.id, activePc?.transportMode]);

  useEffect(() => {
    if (
      !refreshKey ||
      !refreshValue ||
      appRefreshBlocked() ||
      hasRefreshGuard(refreshKey) ||
      hasRefreshUrlGuard(refreshValue)
    ) {
      return;
    }
    void runRefreshAttempt(refreshKey, refreshValue).then((result) => {
      if (
        !result.navigationStarted &&
        isMountedRef.current &&
        currentKey.current === refreshKey &&
        !appRefreshBlocked()
      ) {
        setRefreshMessage("Could not refresh the app automatically. Use Refresh app to try again.");
      }
    });
  }, [refreshKey, refreshValue, hostStatus, runRefreshAttempt]);

  return {
    installApp,
    installPrompt,
    isInstalled,
    refreshInstalledApp,
    refreshMessage,
    keepDeviceScreenOn,
    setKeepDeviceScreenOn,
    screenWakeLockSupported,
    protectSavedData,
    storageProtection,
  };
}

export function shouldRefreshWebClient(
  activePc: PcProfile,
  webClientBuildId: string | undefined,
): webClientBuildId is string {
  return (
    activePc.transportMode === undefined &&
    activePc.url === window.location.origin &&
    Boolean(webClientBuildId && webClientBuildId !== __WEB_BUILD_ID__)
  );
}

function isRunningStandalone(): boolean {
  return (
    window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone === true
  );
}

function hasRefreshGuard(key: string): boolean {
  try {
    return sessionStorage.getItem(key) === "true";
  } catch {
    return false;
  }
}

function setRefreshGuard(key: string): void {
  try {
    sessionStorage.setItem(key, "true");
  } catch {
    // Navigation remains safer than leaving a known stale application loaded.
  }
}

function clearRefreshGuard(key: string): void {
  try {
    sessionStorage.removeItem(key);
  } catch {
    // A blocked storage API cannot retain a guard written by this attempt.
  }
}
