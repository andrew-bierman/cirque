import {
  type CompareResortItem,
  type ForecastResponse,
  RESORTS_CATALOG,
  type Resort,
  UNAVAILABLE_SLUGS_HEADER,
  getResortBySlug,
} from "@cirque/contracts";
import { ForecastUnavailableError, type RegionalEdgeModels, perRequest } from "@cirque/weather-core";
import { Elysia, t } from "elysia";
import type { FetcherLike } from "../pipeline/fetch-types";
import { forecastToCompareItem } from "../pipeline/forecast";
import { getOrFetchForecast } from "../pipeline/service";
import { getCachedForecast, getForecastCacheGeneration } from "../storage/cache";
import type { Env, RuntimeDeps } from "../types";
import {
  errorResponse,
  markImmutableJsonPayload,
  respondWithConditionalJson,
} from "./http-cache";
import { getRequestRuntime, getWaitUntil } from "./runtime";

export const MAX_COMPARE_SLUGS = 15;
export const MAX_SLUGS_QUERY_LENGTH = 1000;
// Open-Meteo's free tier returns 429 ("Too many concurrent requests") at >=6 concurrent connections.
export const MAX_CONCURRENT_RESORT_FETCHES = 3;
// Cache lookups (L1 memory / L2 Cache API / L3 R2) do not hit Open-Meteo and can fan out widely.
export const MAX_CONCURRENT_CACHE_READS = 16;

const DEFAULT_FEATURED_RESORTS: Resort[] = RESORTS_CATALOG.filter((r) => r.featured).slice(
  0,
  MAX_COMPARE_SLUGS,
);

const DEFAULT_COMPARE_ENV_SCOPE = {};
const COMPARE_L1_CACHE_TTL_MS = 30_000;
const MAX_COMPARE_L1_CACHE_ENTRIES = 64;
const MAX_COMPARE_ORDERINGS_PER_ENTRY = 8;

interface CompareCacheEntry {
  value: CompareForecasts;
  expiresAt: number;
  generation: number;
  orderedPayloads: Map<string, CompareResortItem[]>;
}

const compareItemByForecast = new WeakMap<ForecastResponse, CompareResortItem>();
const inFlightCompareRequests = perRequest(() => new WeakMap<
  object,
  WeakMap<object, Map<string, Promise<CompareForecasts>>>
>());
const compareResponseCache = new WeakMap<
  object,
  WeakMap<object, Map<string, CompareCacheEntry>>
>();

function toCachedCompareItem(forecast: ForecastResponse, resort: Resort): CompareResortItem {
  const cached = compareItemByForecast.get(forecast);
  if (cached && cached.slug === resort.slug) {
    return cached;
  }
  const item = forecastToCompareItem(forecast, resort);
  compareItemByForecast.set(forecast, item);
  return item;
}

function getCompareFlightMap(
  fetchScope: object,
  envScope: object,
): Map<string, Promise<CompareForecasts>> {
  let byEnv = inFlightCompareRequests().get(fetchScope);
  if (!byEnv) {
    byEnv = new WeakMap();
    inFlightCompareRequests().set(fetchScope, byEnv);
  }
  let byKey = byEnv.get(envScope);
  if (!byKey) {
    byKey = new Map();
    byEnv.set(envScope, byKey);
  }
  return byKey;
}

function getCompareCacheMap(
  fetchScope: object,
  envScope: object,
): Map<string, CompareCacheEntry> {
  let byEnv = compareResponseCache.get(fetchScope);
  if (!byEnv) {
    byEnv = new WeakMap();
    compareResponseCache.set(fetchScope, byEnv);
  }
  let byKey = byEnv.get(envScope);
  if (!byKey) {
    byKey = new Map();
    byEnv.set(envScope, byKey);
  }
  return byKey;
}

function setBoundedCompareCacheEntry(
  cache: Map<string, CompareCacheEntry>,
  key: string,
  entry: CompareCacheEntry,
  now: number,
  currentGen: number,
): void {
  cache.delete(key);
  if (cache.size >= MAX_COMPARE_L1_CACHE_ENTRIES) {
    for (const [k, existing] of cache) {
      if (existing.expiresAt <= now || existing.generation !== currentGen) {
        cache.delete(k);
      }
    }
    while (cache.size >= MAX_COMPARE_L1_CACHE_ENTRIES) {
      const oldestKey = cache.keys().next().value;
      if (oldestKey === undefined) break;
      cache.delete(oldestKey);
    }
  }
  cache.set(key, entry);
}

function getOrBuildOrderedPayload(
  entry: CompareCacheEntry,
  orderedKey: string,
  resorts: readonly Resort[],
  preserveOrder: boolean,
): CompareResortItem[] {
  const existing = entry.orderedPayloads.get(orderedKey);
  if (existing) {
    return existing;
  }
  const ordered = preserveOrder
    ? reorderCompareItems(entry.value.items, resorts)
    : entry.value.items;
  markImmutableJsonPayload(ordered);
  if (entry.orderedPayloads.size >= MAX_COMPARE_ORDERINGS_PER_ENTRY) {
    const oldestKey = entry.orderedPayloads.keys().next().value;
    if (oldestKey !== undefined) {
      entry.orderedPayloads.delete(oldestKey);
    }
  }
  entry.orderedPayloads.set(orderedKey, ordered);
  return ordered;
}

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  mapper: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  if (items.length === 0) return results;

  const safeConcurrency = Number.isFinite(concurrency)
    ? Math.max(1, Math.floor(concurrency))
    : MAX_CONCURRENT_RESORT_FETCHES;
  const workerCount = Math.min(safeConcurrency, items.length);
  let nextIndex = 0;
  let failed = false;

  const workers = Array.from({ length: workerCount }, async () => {
    while (!failed) {
      const currentIndex = nextIndex;
      nextIndex += 1;
      if (currentIndex >= items.length) break;
      try {
        results[currentIndex] = await mapper(items[currentIndex]!, currentIndex);
      } catch (error) {
        failed = true;
        throw error;
      }
    }
  });

  await Promise.all(workers);
  return results;
}

export function resolveResortsFromSlugs(
  slugsParam: string | undefined,
): { requested: string[]; matched: Resort[]; unknown: string[] } | null {
  const trimmed = slugsParam?.trim();
  if (!trimmed) return null;

  const seen = new Set<string>();
  const requested: string[] = [];
  const matched: Resort[] = [];
  const unknown: string[] = [];

  for (const part of trimmed.split(",")) {
    const slug = part.trim();
    if (!slug || seen.has(slug)) continue;
    seen.add(slug);
    requested.push(slug);
    const resort = getResortBySlug(slug);
    if (resort) {
      matched.push(resort);
    } else {
      unknown.push(slug);
    }
  }

  return { requested, matched, unknown };
}

export interface CompareForecasts {
  /** Resorts with a real forecast, in request order. */
  items: CompareResortItem[];
  /** Resorts whose models could not be reached and that have no recent real forecast. */
  unavailableSlugs: string[];
  /** True when every item is current and no resort is missing. */
  complete: boolean;
}

/**
 * Reads forecasts for several resorts. One failed resort is listed as unavailable; only when all
 * of them fail does this reject with `ForecastUnavailableError`.
 */
export async function fetchCompareForecasts(
  resorts: Resort[],
  env: Env,
  options?: {
    refresh?: boolean;
    fetchFn?: FetcherLike;
    concurrency?: number;
    waitUntil?: (p: Promise<unknown>) => void;
  },
): Promise<CompareForecasts> {
  const concurrency = options?.concurrency ?? MAX_CONCURRENT_RESORT_FETCHES;
  const edgeModelsByCountry = new Map<string, Promise<RegionalEdgeModels>>();
  const results = new Array<CompareResortItem | ForecastUnavailableError>(resorts.length);

  const loadMiss = async (resort: Resort): Promise<CompareResortItem | ForecastUnavailableError> => {
    try {
      const forecast = await getOrFetchForecast(resort, env, {
        refresh: options?.refresh,
        fetchFn: options?.fetchFn,
        waitUntil: options?.waitUntil,
        edgeModelsByCountry,
      });
      return toCachedCompareItem(forecast, resort);
    } catch (error) {
      if (error instanceof ForecastUnavailableError) return error;
      throw error;
    }
  };

  if (options?.refresh) {
    const fetched = await mapWithConcurrency(resorts, concurrency, loadMiss);
    for (let i = 0; i < fetched.length; i += 1) {
      results[i] = fetched[i]!;
    }
  } else {
    // Phase 1: probe L1/L2/L3 caches in parallel so cached resorts never wait behind upstream limits.
    const misses: Array<{ resort: Resort; index: number }> = [];
    const cacheReadConcurrency = Math.max(
      Number.isFinite(concurrency) ? Math.floor(concurrency) : MAX_CONCURRENT_RESORT_FETCHES,
      MAX_CONCURRENT_CACHE_READS,
    );
    await mapWithConcurrency(resorts, cacheReadConcurrency, async (resort, index) => {
      const cached = await getCachedForecast(env, resort.slug, {
        readFromR2: true,
        waitUntil: options?.waitUntil,
      });
      if (cached) {
        results[index] = toCachedCompareItem(cached, resort);
      } else {
        misses.push({ resort, index });
      }
    });

    // Phase 2: fetch only true cache misses under the strict Open-Meteo concurrency cap.
    if (misses.length > 0) {
      await mapWithConcurrency(misses, concurrency, async ({ resort, index }) => {
        results[index] = await loadMiss(resort);
      });
    }
  }

  const items: CompareResortItem[] = [];
  const unavailableSlugs: string[] = [];
  let firstFailure: ForecastUnavailableError | undefined;
  let allFresh = true;

  for (let i = 0; i < results.length; i += 1) {
    const entry = results[i]!;
    if (entry instanceof ForecastUnavailableError) {
      if (!firstFailure) firstFailure = entry;
      unavailableSlugs.push(entry.resortSlug);
    } else {
      items.push(entry);
      if (entry.stale) allFresh = false;
    }
  }

  if (items.length === 0 && firstFailure) throw firstFailure;
  return {
    items,
    unavailableSlugs,
    complete: unavailableSlugs.length === 0 && allFresh,
  };
}

function reorderCompareItems(
  items: readonly CompareResortItem[],
  requestedResorts: readonly Resort[],
): CompareResortItem[] {
  if (items.length <= 1) return [...items];
  let inOrder = items.length === requestedResorts.length;
  if (inOrder) {
    for (let i = 0; i < items.length; i += 1) {
      if (items[i]!.slug !== requestedResorts[i]!.slug) {
        inOrder = false;
        break;
      }
    }
  }
  if (inOrder) return [...items];

  const bySlug = new Map<string, CompareResortItem>();
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i]!;
    bySlug.set(item.slug, item);
  }
  const ordered: CompareResortItem[] = [];
  for (let i = 0; i < requestedResorts.length; i += 1) {
    const hit = bySlug.get(requestedResorts[i]!.slug);
    if (hit) ordered.push(hit);
  }
  return ordered;
}

export function createCompareRouter(deps?: RuntimeDeps) {
  return new Elysia({ prefix: "/v1/compare", aot: false }).get(
    "/",
    async ({ query, request, set }) => {
      const { env } = getRequestRuntime();
      const resolved = resolveResortsFromSlugs(query.slugs);

      let resorts: Resort[];
      if (resolved) {
        if (resolved.matched.length === 0) {
          return errorResponse(set, 404, {
            error: "No matching resorts found for slugs",
            slugs: resolved.requested,
          });
        }
        if (resolved.matched.length > MAX_COMPARE_SLUGS) {
          set.headers["X-Cirque-Slug-Cap"] = String(MAX_COMPARE_SLUGS);
        }
        resorts = resolved.matched.slice(0, MAX_COMPARE_SLUGS);
      } else {
        resorts = DEFAULT_FEATURED_RESORTS;
      }

      // Canonical sorted slug key lets concurrent requests for the same resort set in different
      // orderings coalesce into one fan-out while preserving each caller's requested item order.
      const orderedSlugsKey = resolved ? resorts.map((r) => r.slug).join(",") : "*";
      const canonicalSlugsKey = resolved
        ? resorts
            .map((r) => r.slug)
            .sort()
            .join(",")
        : "*";
      const fetchScope = deps?.fetchFn ?? fetch;
      const envScope = env.FORECAST_BUCKET ?? env.DB ?? DEFAULT_COMPARE_ENV_SCOPE;
      const cacheMap = getCompareCacheMap(fetchScope, envScope);
      const currentGen = getForecastCacheGeneration();
      const now = Date.now();
      const cachedEntry = cacheMap.get(canonicalSlugsKey);
      let resolvedEntry: CompareCacheEntry | undefined;
      let compareResult: CompareForecasts;

      if (cachedEntry) {
        if (cachedEntry.expiresAt > now && cachedEntry.generation === currentGen) {
          cacheMap.delete(canonicalSlugsKey);
          cacheMap.set(canonicalSlugsKey, cachedEntry);
          resolvedEntry = cachedEntry;
          compareResult = cachedEntry.value;
        } else {
          cacheMap.delete(canonicalSlugsKey);
        }
      }

      if (!resolvedEntry) {
        const flightMap = getCompareFlightMap(fetchScope, envScope);
        let flight = flightMap.get(canonicalSlugsKey);
        if (!flight) {
          // Multi-resort fan-out routes always read through cache to prevent unauthenticated ?refresh=true DoS amplification.
          const computePromise = fetchCompareForecasts(resorts, env, {
            refresh: false,
            fetchFn: deps?.fetchFn,
            waitUntil: getWaitUntil(),
          }).finally(() => {
            if (flightMap.get(canonicalSlugsKey) === computePromise) {
              flightMap.delete(canonicalSlugsKey);
            }
          });
          flightMap.set(canonicalSlugsKey, computePromise);
          flight = computePromise;
        }

        compareResult = await flight;
        const postGen = getForecastCacheGeneration();
        if (compareResult.complete) {
          const completedAt = Date.now();
          const freshEntry: CompareCacheEntry = {
            value: compareResult,
            expiresAt: completedAt + COMPARE_L1_CACHE_TTL_MS,
            generation: postGen,
            orderedPayloads: new Map(),
          };
          setBoundedCompareCacheEntry(
            cacheMap,
            canonicalSlugsKey,
            freshEntry,
            completedAt,
            postGen,
          );
          resolvedEntry = freshEntry;
        }
      }

      const {
        items: rawItems,
        unavailableSlugs: failedSlugs,
        complete: forecastsComplete,
      } = compareResult!;
      const items = resolvedEntry
        ? getOrBuildOrderedPayload(resolvedEntry, orderedSlugsKey, resorts, Boolean(resolved))
        : resolved
          ? reorderCompareItems(rawItems, resorts)
          : rawItems;
      const unknownSlugs = resolved?.unknown ?? [];
      const unavailableSlugs =
        unknownSlugs.length === 0
          ? failedSlugs
          : failedSlugs.length === 0
            ? unknownSlugs
            : [...new Set([...unknownSlugs, ...failedSlugs])];
      // A requested slug that names no tracked resort makes the answer incomplete, so it is never cached.
      const complete = forecastsComplete && unknownSlugs.length === 0;
      if (unavailableSlugs.length > 0) {
        set.headers[UNAVAILABLE_SLUGS_HEADER] = unavailableSlugs.join(",");
      }

      return respondWithConditionalJson({
        request,
        set,
        payload: items,
        ...(complete ? {} : { cacheControl: "no-store" }),
      });
    },
    {
      query: t.Object({
        slugs: t.Optional(t.String({ maxLength: MAX_SLUGS_QUERY_LENGTH })),
        refresh: t.Optional(
          t.Union([t.String(), t.Boolean()], {
            description: "Ignored on multi-resort compare requests; responses read through cache.",
          }),
        ),
      }),
      detail: {
        summary: "Compare resorts",
        description:
          "Resorts with no current forecast, and requested slugs that match no tracked resort, are left out and named in the `X-Cirque-Unavailable-Slugs` response header. `stale: true` marks a resort shown on its last real forecast. 503 `forecast_unavailable` when every resort fails.",
      },
    },
  );
}
