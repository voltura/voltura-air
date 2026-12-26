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
  const canRefreshRef = useRef(false);
  useLayoutEffect(() => {
    canRefreshRef.current = autoRefresh && state === "paired" && !blocked;
  }, [autoRefresh, state, blocked]);
  const refreshAttemptRef = useRef<Promise<FreshAppRefreshResult> | null>(null);
  const refreshKeysRef = useRef(new Set<string>());
  const refreshGuardsCommittedRef = useRef(false);
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    const onBeforeInstallPrompt = (event: Event) => {
      event.preventDefault();
      installPromptRef.current = event as BeforeInstallPromptEvent;
      setInstallPrompt(event as BeforeInstallPromptEvent);
    };
    const onAppInstalled = () => {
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
    if (!prompt) {
      return;
    }
    installPromptRef.current = null;
    setInstallPrompt(null);
    try {
      const [, choice] = await Promise.all([prompt.prompt(), prompt.userChoice]);
      if (choice.outcome === "accepted" && isMountedRef.current) {
        setIsInstalled(true);
      }
    } catch {
      if (isMountedRef.current) {
        setRefreshMessage(
          "Could not open the install prompt. Use your browser's install menu to try again.",
        );
      }
    }
  };

  const runRefreshAttempt = useCallback((refreshKey?: string, refreshValue?: string) => {
    if (refreshKey) {
      refreshKeysRef.current.add(refreshKey);
      if (refreshGuardsCommittedRef.current) {
        setRefreshGuard(refreshKey);
      }
    }

    const activeAttempt = refreshAttemptRef.current;
    if (activeAttempt) {
      return activeAttempt;
    }

    refreshGuardsCommittedRef.current = false;
    const attempt = (async () => {
      let result: FreshAppRefreshResult;
      try {
        result = await refreshWithFreshAppUrl(
          undefined,
          () => {
            if (
              !isMountedRef.current ||
              (refreshKey && (!canRefreshRef.current || document.visibilityState === "hidden"))
            ) {
              return false;
            }
            refreshGuardsCommittedRef.current = true;
            for (const key of refreshKeysRef.current) {
              setRefreshGuard(key);
            }
            return undefined;
          },
          refreshValue,
        );
      } catch (error) {
        result = {
          navigationStarted: false,
          navigationMethod: null,
          warnings: [
            `refresh boundary failed: ${error instanceof Error ? error.message : String(error)}`,
          ],
        };
      }

      if (!result.navigationStarted) {
        for (const key of refreshKeysRef.current) {
          clearRefreshGuard(key);
        }
      }
      return result;
    })();
    refreshAttemptRef.current = attempt;
    void attempt.then(() => {
      if (refreshAttemptRef.current === attempt) {
        refreshAttemptRef.current = null;
        refreshKeysRef.current.clear();
        refreshGuardsCommittedRef.current = false;
      }
    });
    return attempt;
  }, []);

  const refreshInstalledApp = useCallback(async () => {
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
    if (!autoRefresh || blocked || appRefreshBlocked() || state !== "paired" || !activePc) {
      return;
    }

    const hosted = activePc.transportMode !== undefined;
    const id = hosted ? hostedBuild : hostStatus?.webClientBuildId;
    if (!id || (hosted ? id === __WEB_BUILD_ID__ : !shouldRefreshWebClient(activePc, id))) {
      return;
    }
    const refreshValue = (hosted ? "hosted:" : "host:") + id;
    const refreshKey = getAutoRefreshSessionKey(clientId, activePc.id, hosted ? refreshValue : id);
    if (hasRefreshGuard(refreshKey) || hasRefreshUrlGuard(refreshValue)) {
      return;
    }

    void runRefreshAttempt(refreshKey, refreshValue).then((result) => {
      if (!result.navigationStarted && isMountedRef.current && !appRefreshBlocked()) {
        setRefreshMessage("Could not refresh the app automatically. Use Refresh app to try again.");
      }
    });
  }, [activePc, autoRefresh, blocked, clientId, hostStatus, hostedBuild, runRefreshAttempt, state]);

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
