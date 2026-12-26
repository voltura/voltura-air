import { appRefreshBlocked } from "./refreshActivity";

interface RegistrationLike {
  scope: string;
  unregister: () => boolean | Promise<boolean>;
}

export interface FreshAppRefreshEnvironment {
  appScope: string;
  createFreshUrl: (refreshValue?: string) => string;
  deleteCache?: ((name: string) => boolean | Promise<boolean>) | undefined;
  getCacheNames?: (() => Promise<string[]>) | undefined;
  getRegistration?: ((scope: string) => Promise<RegistrationLike | undefined>) | undefined;
  reload: () => void;
  replace: (url: string) => void;
}

export interface FreshAppRefreshResult {
  navigationStarted: boolean;
  navigationMethod: "replace" | "reload" | null;
  warnings: string[];
}

interface ChunkLoadRecoveryOptions {
  buildId?: string;
  refresh?: () => Promise<FreshAppRefreshResult>;
  showUpdateNotice?: boolean;
  storage?: Pick<Storage, "getItem" | "removeItem" | "setItem">;
}

const chunkLoadRefreshGuardPrefix = "voltura-air.chunkLoadRefresh.build";
const chunkLoadUpdateNoticeKey = "voltura-air.chunkLoadRefresh.updateNotice";
const inMemoryRefreshGuards = new Set<string>();

export async function recoverFromChunkLoadError(
  event: Event,
  {
    buildId = __WEB_BUILD_ID__,
    refresh = () => refreshAfterChunkLoadError(buildId),
    showUpdateNotice = false,
    storage,
  }: ChunkLoadRecoveryOptions = {},
): Promise<boolean> {
  const resolvedStorage = resolveSessionStorage(storage);
  const refreshKey = `${chunkLoadRefreshGuardPrefix}.${buildId}`;
  if (appRefreshBlocked()) {
    return false;
  }
  if (hasRefreshGuard(resolvedStorage, refreshKey) || hasRefreshUrlGuard(buildId)) {
    return false;
  }

  event.preventDefault();
  setRefreshGuard(resolvedStorage, refreshKey);
  if (showUpdateNotice) {
    setUpdateNoticeBuildId(resolvedStorage, buildId);
  }

  try {
    const result = await refresh();
    if (!result.navigationStarted) {
      clearRefreshGuard(resolvedStorage, refreshKey);
      if (showUpdateNotice) {
        clearUpdateNoticeBuildId(resolvedStorage);
      }
    }
    return result.navigationStarted;
  } catch {
    clearRefreshGuard(resolvedStorage, refreshKey);
    if (showUpdateNotice) {
      clearUpdateNoticeBuildId(resolvedStorage);
    }
    return false;
  }
}

export function refreshAfterChunkLoadError(
  buildId: string,
  environment: FreshAppRefreshEnvironment = createBrowserEnvironment(),
): Promise<FreshAppRefreshResult> {
  const warnings: string[] = [];
  try {
    const freshUrl = environment.createFreshUrl(buildId);
    environment.replace(freshUrl);
    return Promise.resolve({ navigationStarted: true, navigationMethod: "replace", warnings });
  } catch (error) {
    warnings.push(formatWarning("chunk recovery navigation", error));
    return Promise.resolve({ navigationStarted: false, navigationMethod: null, warnings });
  }
}

export function hasChunkLoadUpdateNotice(
  storage?: Pick<Storage, "getItem" | "removeItem">,
  currentBuildId = __WEB_BUILD_ID__,
): boolean {
  const resolvedStorage = resolveSessionStorage(storage);
  const failedBuildId = getUpdateNoticeBuildId(resolvedStorage);
  if (failedBuildId === undefined) {
    return false;
  }
  if (failedBuildId === currentBuildId) {
    clearUpdateNoticeBuildId(resolvedStorage);
    return false;
  }
  return true;
}

export function clearChunkLoadUpdateNotice(storage?: Pick<Storage, "removeItem">): void {
  clearRefreshGuard(resolveSessionStorage(storage), chunkLoadUpdateNoticeKey);
}

export async function refreshWithFreshAppUrl(
  environment: FreshAppRefreshEnvironment = createBrowserEnvironment(),
  beforeNavigate: () => void | false = () => {
    /* Optional session guard. */
  },
  refreshValue?: string,
): Promise<FreshAppRefreshResult> {
  const warnings: string[] = [];
  const deferred: FreshAppRefreshResult = {
    navigationStarted: false,
    navigationMethod: null,
    warnings,
  };
  if (appRefreshBlocked()) {
    return deferred;
  }
  // The hosted service worker already fetches navigations network-first.
  // Keep the installed shell and lazy chunks intact on automatic updates.
  const reset = !refreshValue?.startsWith("hosted:");

  if (reset && environment.getRegistration) {
    try {
      const registration = await environment.getRegistration(environment.appScope);
      if (appRefreshBlocked()) {
        return deferred;
      }
      // A lookup can return a worker registered at a parent scope.
      if (registration?.scope === environment.appScope) {
        await registration.unregister();
      }
    } catch (error) {
      warnings.push(formatWarning("service worker reset", error));
    }
  }

  if (appRefreshBlocked()) {
    return deferred;
  }
  if (reset && environment.getCacheNames && environment.deleteCache) {
    try {
      const cacheNames = await environment.getCacheNames();
      if (appRefreshBlocked()) {
        return deferred;
      }
      const appBase = new URL(environment.appScope).pathname;
      const cachePrefix = `voltura-air:scope:${encodeURIComponent(appBase)}:`;
      const ownedCacheNames = cacheNames.filter((cacheName) => cacheName.startsWith(cachePrefix));
      const results = await Promise.allSettled(
        ownedCacheNames.map(async (cacheName) => environment.deleteCache?.(cacheName)),
      );
      addRejectedWarnings(results, "cache deletion", warnings);
    } catch (error) {
      warnings.push(formatWarning("cache lookup", error));
    }
  }

  let freshUrl: string | null = null;
  try {
    freshUrl = environment.createFreshUrl(refreshValue);
  } catch (error) {
    warnings.push(formatWarning("fresh URL creation", error));
  }

  if (appRefreshBlocked() || beforeNavigate() === false) {
    return { navigationStarted: false, navigationMethod: null, warnings };
  }
  if (freshUrl !== null) {
    try {
      environment.replace(freshUrl);
      return { navigationStarted: true, navigationMethod: "replace", warnings };
    } catch (error) {
      warnings.push(formatWarning("location replacement", error));
    }
  }

  // Automatic refresh needs its build marker even if session storage is unavailable.
  if (refreshValue !== undefined) {
    return { navigationStarted: false, navigationMethod: null, warnings };
  }

  try {
    environment.reload();
    return { navigationStarted: true, navigationMethod: "reload", warnings };
  } catch (error) {
    warnings.push(formatWarning("location reload", error));
    return { navigationStarted: false, navigationMethod: null, warnings };
  }
}

function createBrowserEnvironment(): FreshAppRefreshEnvironment {
  return {
    appScope: new URL(import.meta.env.BASE_URL, window.location.origin).href,
    createFreshUrl: (refreshValue) => {
      const freshUrl = new URL(window.location.href);
      freshUrl.searchParams.delete("t");
      freshUrl.searchParams.set("refresh", refreshValue ?? Date.now().toString());
      return freshUrl.toString();
    },
    deleteCache: "caches" in window ? (name) => window.caches.delete(name) : undefined,
    getCacheNames: "caches" in window ? () => window.caches.keys() : undefined,
    getRegistration:
      "serviceWorker" in navigator
        ? (scope) => navigator.serviceWorker.getRegistration(scope)
        : undefined,
    reload: () => {
      window.location.reload();
    },
    replace: (url) => {
      window.location.replace(url);
    },
  };
}

function addRejectedWarnings(
  results: PromiseSettledResult<unknown>[],
  operation: string,
  warnings: string[],
): void {
  for (const result of results) {
    if (result.status === "rejected") {
      warnings.push(formatWarning(operation, result.reason));
    }
  }
}

function formatWarning(operation: string, error: unknown): string {
  return `${operation} failed: ${error instanceof Error ? error.message : String(error)}`;
}

function resolveSessionStorage<T>(storage?: T): T | Storage | undefined {
  if (storage) {
    return storage;
  }
  try {
    return window.sessionStorage;
  } catch {
    return undefined;
  }
}

function hasRefreshGuard(storage: Pick<Storage, "getItem"> | undefined, key: string): boolean {
  try {
    return inMemoryRefreshGuards.has(key) || storage?.getItem(key) === "true";
  } catch {
    return inMemoryRefreshGuards.has(key);
  }
}

export function hasRefreshUrlGuard(refreshValue: string): boolean {
  try {
    return new URL(window.location.href).searchParams.get("refresh") === refreshValue;
  } catch {
    return false;
  }
}

function setRefreshGuard(storage: Pick<Storage, "setItem"> | undefined, key: string): void {
  try {
    if (storage) {
      storage.setItem(key, "true");
      return;
    }
  } catch {
    // Fall back to memory when storage rejects the write.
  }
  inMemoryRefreshGuards.add(key);
}

function clearRefreshGuard(storage: Pick<Storage, "removeItem"> | undefined, key: string): void {
  inMemoryRefreshGuards.delete(key);
  try {
    storage?.removeItem(key);
  } catch {
    // The in-memory fallback is already clear.
  }
}

function getUpdateNoticeBuildId(storage: Pick<Storage, "getItem"> | undefined): string | undefined {
  try {
    return storage?.getItem(chunkLoadUpdateNoticeKey) ?? undefined;
  } catch {
    return undefined;
  }
}

function setUpdateNoticeBuildId(
  storage: Pick<Storage, "setItem"> | undefined,
  buildId: string,
): void {
  try {
    storage?.setItem(chunkLoadUpdateNoticeKey, buildId);
  } catch {
    // An in-memory notice would not survive the navigation it describes.
  }
}

function clearUpdateNoticeBuildId(storage: Pick<Storage, "removeItem"> | undefined): void {
  clearRefreshGuard(storage, chunkLoadUpdateNoticeKey);
}
