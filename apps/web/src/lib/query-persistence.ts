import { createSyncStoragePersister } from "@tanstack/query-sync-storage-persister";
import { QueryClient } from "@tanstack/react-query";
import type {
  PersistedClient,
  Persister,
} from "@tanstack/react-query-persist-client";
import { useSyncExternalStore } from "react";

export const QUERY_CACHE_STORAGE_KEY = "cirque.query-cache.v1";
export const QUERY_CACHE_MAX_AGE_MS = 1000 * 60 * 60 * 24; // 24h
/** Drops answers saved before the API stopped inventing forecasts and station readings. */
export const QUERY_CACHE_BUSTER = "real-data-only";
export const QUERY_PERSIST_THROTTLE_MS = 1000;

export interface SyncStorageLike {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem: (key: string) => void;
}

/**
 * Returns a quota-safe, SSR-safe wrapper around `window.localStorage` (or an
 * injected storage for tests). Returns `undefined` when unavailable.
 */
export function createSafeLocalStorage(
  override?: SyncStorageLike | null,
): SyncStorageLike | undefined {
  let target: SyncStorageLike | null | undefined = override;
  if (target === undefined) {
    if (typeof window === "undefined") {
      return undefined;
    }
    try {
      target = window.localStorage ?? null;
    } catch {
      return undefined;
    }
  }
  if (!target) {
    return undefined;
  }

  return {
    getItem(key: string): string | null {
      try {
        return target.getItem(key);
      } catch {
        return null;
      }
    },
    setItem(key: string, value: string): void {
      try {
        target.setItem(key, value);
      } catch {
        // Ignore QuotaExceededError or private browsing restrictions.
      }
    },
    removeItem(key: string): void {
      try {
        target.removeItem(key);
      } catch {
        // Ignore storage errors.
      }
    },
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Validates a restored persisted client before it is handed to `hydrate`.
 * Storage is untrusted: a truncated write, a hand-edited entry, or a payload
 * from an older schema must be dropped (fresh fetch) rather than crash
 * hydration on a missing `clientState.queries` array.
 */
export function isValidPersistedClient(
  value: unknown,
): value is PersistedClient {
  if (!isRecord(value)) return false;
  if (!Number.isFinite(value.timestamp) || (value.timestamp as number) <= 0)
    return false;
  if (typeof value.buster !== "string") return false;
  if (!isRecord(value.clientState)) return false;
  const { clientState } = value;
  if (
    !Array.isArray(clientState.mutations) ||
    !Array.isArray(clientState.queries)
  ) {
    return false;
  }
  for (const query of clientState.queries) {
    if (!isRecord(query)) return false;
    if (typeof query.queryHash !== "string" || !Array.isArray(query.queryKey))
      return false;
    if (!isRecord(query.state)) return false;
    if (!Number.isFinite(query.dehydratedAt)) return false;
  }
  for (const mutation of clientState.mutations) {
    if (!isRecord(mutation) || !isRecord(mutation.state)) return false;
  }
  return true;
}

/** Creates a throttled localStorage persister for TanStack Query. */
export function createQueryPersister(
  overrideStorage?: SyncStorageLike | null,
): Persister {
  const persister = createSyncStoragePersister({
    storage: createSafeLocalStorage(overrideStorage),
    key: QUERY_CACHE_STORAGE_KEY,
    throttleTime: QUERY_PERSIST_THROTTLE_MS,
  });
  return {
    ...persister,
    restoreClient: async () => {
      let restored: Awaited<ReturnType<Persister["restoreClient"]>>;
      try {
        restored = await persister.restoreClient();
      } catch {
        return undefined;
      }
      // Drop corrupt or wrong-schema payloads instead of letting `hydrate`
      // trip over a missing `clientState.queries` array.
      return isValidPersistedClient(restored) ? restored : undefined;
    },
  };
}

/** Creates the shared Cirque QueryClient configured for offline-first persistence. */
export function createCirqueQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        networkMode: "offlineFirst",
        gcTime: QUERY_CACHE_MAX_AGE_MS,
        retry: 1,
        refetchOnWindowFocus: false,
      },
    },
  });
}

/** Formats a concise cache age label like "Cached 2h ago" or "Cached 14m ago". */
export function formatCachedAgeLabel(
  dataUpdatedAt: number,
  now = Date.now(),
): string {
  if (!Number.isFinite(dataUpdatedAt) || dataUpdatedAt <= 0) {
    return "Cached";
  }
  const elapsedMs = Math.max(0, now - dataUpdatedAt);
  const elapsedMinutes = Math.floor(elapsedMs / 60_000);
  if (elapsedMinutes < 1) {
    return "Cached just now";
  }
  if (elapsedMinutes < 60) {
    return `Cached ${elapsedMinutes}m ago`;
  }
  const elapsedHours = Math.floor(elapsedMinutes / 60);
  if (elapsedHours < 24) {
    return `Cached ${elapsedHours}h ago`;
  }
  const elapsedDays = Math.floor(elapsedHours / 24);
  return `Cached ${elapsedDays}d ago`;
}

function subscribeOnlineStatus(callback: () => void): () => void {
  if (typeof window === "undefined") {
    return () => {};
  }
  window.addEventListener("online", callback);
  window.addEventListener("offline", callback);
  return () => {
    window.removeEventListener("online", callback);
    window.removeEventListener("offline", callback);
  };
}

function getOnlineSnapshot(): boolean {
  if (typeof navigator === "undefined") {
    return true;
  }
  return navigator.onLine !== false;
}

function getServerOnlineSnapshot(): boolean {
  return true;
}

/** Reactive browser online/offline hook safe for SSR hydration. */
export function useOnlineStatus(): boolean {
  return useSyncExternalStore(
    subscribeOnlineStatus,
    getOnlineSnapshot,
    getServerOnlineSnapshot,
  );
}
