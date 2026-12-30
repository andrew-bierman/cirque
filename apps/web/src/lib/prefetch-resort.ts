import { fetchAlerts, fetchForecast, fetchObservations } from "@/lib/api";
import { type QueryClient, QueryClientContext } from "@tanstack/react-query";
import { useCallback, useContext } from "react";

export const RESORT_PREFETCH_STALE_TIME_MS = 1000 * 60 * 10;
export const RESORT_PREFETCH_COOLDOWN_MS = 60_000;
const MAX_COOLDOWN_ENTRIES = 128;

const lastPrefetchedByClient = new WeakMap<QueryClient, Map<string, number>>();

function getClientCooldownMap(queryClient: QueryClient): Map<string, number> {
  let map = lastPrefetchedByClient.get(queryClient);
  if (!map) {
    map = new Map();
    lastPrefetchedByClient.set(queryClient, map);
  }
  return map;
}

function recordCooldown(map: Map<string, number>, slug: string, now: number): void {
  map.delete(slug);
  if (map.size >= MAX_COOLDOWN_ENTRIES) {
    const oldestKey = map.keys().next().value;
    if (oldestKey !== undefined) {
      map.delete(oldestKey);
    }
  }
  map.set(slug, now);
}

export interface PrefetchResortOptions {
  now?: number;
  isOnline?: boolean;
  includeSecondary?: boolean;
}

/**
 * Prefetches a curated resort's forecast, observations, and alerts into TanStack Query
 * with a per-client cooldown so repeated hover/focus events stay quiet on the network.
 */
export function prefetchResortForecast(
  queryClient: QueryClient,
  slug: string,
  options?: PrefetchResortOptions,
): boolean {
  const normalizedSlug = slug.trim();
  if (!normalizedSlug) return false;

  const isOnline =
    options?.isOnline ?? (typeof navigator !== "undefined" ? navigator.onLine : true);
  if (!isOnline) return false;

  const now = options?.now ?? Date.now();
  const cooldownMap = getClientCooldownMap(queryClient);
  const previous = cooldownMap.get(normalizedSlug);
  if (previous !== undefined && now - previous < RESORT_PREFETCH_COOLDOWN_MS) {
    return false;
  }

  recordCooldown(cooldownMap, normalizedSlug, now);

  void queryClient.prefetchQuery({
    queryKey: ["forecast", normalizedSlug],
    queryFn: ({ signal }) => fetchForecast(normalizedSlug, { signal }),
    staleTime: RESORT_PREFETCH_STALE_TIME_MS,
  });

  if (options?.includeSecondary !== false) {
    void queryClient.prefetchQuery({
      queryKey: ["observations", normalizedSlug],
      queryFn: ({ signal }) => fetchObservations(normalizedSlug, { signal }),
      staleTime: RESORT_PREFETCH_STALE_TIME_MS,
    });
    void queryClient.prefetchQuery({
      queryKey: ["alerts", normalizedSlug],
      queryFn: ({ signal }) => fetchAlerts(normalizedSlug, { signal }),
      staleTime: RESORT_PREFETCH_STALE_TIME_MS,
    });
  }

  return true;
}

/**
 * Returns a referentially stable callback that preloads a resort's forecast on hover/focus.
 * Safe when rendered outside a `QueryClientProvider` (no-ops gracefully).
 */
export function usePrefetchResort(): (slug: string) => void {
  const queryClient = useContext(QueryClientContext);
  return useCallback(
    (slug: string) => {
      if (!queryClient) return;
      prefetchResortForecast(queryClient, slug);
    },
    [queryClient],
  );
}
