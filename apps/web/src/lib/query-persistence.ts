import { createSyncStoragePersister } from "@tanstack/query-sync-storage-persister";
import { QueryClient } from "@tanstack/react-query";
import type { Persister } from "@tanstack/react-query-persist-client";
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

/** Creates a throttled localStorage persister for TanStack Query. */
export function createQueryPersister(overrideStorage?: SyncStorageLike | null): Persister {
  return createSyncStoragePersister({
    storage: createSafeLocalStorage(overrideStorage),
    key: QUERY_CACHE_STORAGE_KEY,
    throttleTime: QUERY_PERSIST_THROTTLE_MS,
  });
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
export function formatCachedAgeLabel(dataUpdatedAt: number, now = Date.now()): string {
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
