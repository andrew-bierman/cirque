import { perRequest } from "@cirque/weather-core";
import {
  RESORTS_CATALOG,
  type SearchLocationResult,
  SearchLocationResultSchema,
} from "@cirque/contracts";
import { Elysia, t } from "elysia";
import type { FetcherLike } from "../pipeline/fetch-types";
import type { RuntimeDeps } from "../types";
import {
  errorResponse,
  markImmutableJsonPayload,
  respondWithConditionalJson,
} from "./http-cache";
import { getWaitUntil } from "./runtime";

const OPEN_METEO_GEOCODING_URL = "https://geocoding-api.open-meteo.com/v1/search";
const GEOCODING_TIMEOUT_MS = 4000;
const EDGE_CACHE_CONTROL = "public, max-age=300, s-maxage=1800";
// A curated-only answer given because geocoding failed is a degraded result; caching it would
// hide global matches for the whole edge TTL after a transient upstream blip.
const DEGRADED_CACHE_CONTROL = "no-store";
const MAX_SEARCH_QUERY_LENGTH = 100;
const GEOCODING_CACHE_TTL_MS = 15 * 60 * 1000;
const MAX_GEOCODING_CACHE_ENTRIES = 256;

interface NormalizedSearchEntry {
  nameLower: string;
  regionLower: string;
  countryLower: string;
  location: SearchLocationResult;
}

interface IndexedCuratedSearchEntry extends NormalizedSearchEntry {
  slugLower: string;
}

const CURATED_SEARCH_INDEX: readonly IndexedCuratedSearchEntry[] = RESORTS_CATALOG.map((resort) => ({
  nameLower: resort.name.toLowerCase(),
  slugLower: resort.slug.toLowerCase(),
  regionLower: resort.region.toLowerCase(),
  countryLower: resort.country.toLowerCase(),
  location: SearchLocationResultSchema.parse({
    slug: resort.slug,
    name: resort.name,
    region: resort.region,
    country: resort.country,
    latitude: resort.latitude,
    longitude: resort.longitude,
    elevationM: resort.bands.mid.elevationM,
    timezone: resort.timezone,
    isCurated: true,
  }),
}));

const EMPTY_SEARCH_RESULTS: SearchLocationResult[] = [];
markImmutableJsonPayload(EMPTY_SEARCH_RESULTS, "[]");

const SINGLE_CHAR_SEARCH_CACHE = new Map<string, SearchLocationResult[]>();

interface GeocodingCacheEntry {
  entries: NormalizedSearchEntry[];
  expiresAt: number;
}

interface SearchResponseCacheEntry {
  results: SearchLocationResult[];
  expiresAt: number;
}

type GeocodingFetchOutcome =
  | { degraded: false; entries: NormalizedSearchEntry[]; expiresAt: number }
  | { degraded: true; entries: NormalizedSearchEntry[] };

let geocodingMemoryCaches = new WeakMap<object, Map<string, GeocodingCacheEntry>>();
let geocodingInFlight = perRequest(() => new WeakMap<object, Map<string, Promise<GeocodingFetchOutcome>>>());
let searchResponseCaches = new WeakMap<object, Map<string, SearchResponseCacheEntry>>();

export function clearSearchGeocodingCache(): void {
  geocodingMemoryCaches = new WeakMap();
  geocodingInFlight = perRequest(() => new WeakMap());
  searchResponseCaches = new WeakMap();
}

function getDefaultCacheApi(): Cache | null {
  try {
    const maybeCaches = (globalThis as unknown as { caches?: { default?: Cache } }).caches;
    return maybeCaches?.default ?? null;
  } catch {
    return null;
  }
}

function buildGeocodingCacheUrl(normalizedQuery: string): string {
  return `https://cache.cirque.internal/v1/geocoding/${encodeURIComponent(normalizedQuery)}`;
}

function getScopedMap<T>(store: WeakMap<object, Map<string, T>>, scope: object): Map<string, T> {
  let map = store.get(scope);
  if (!map) {
    map = new Map();
    store.set(scope, map);
  }
  return map;
}

function setBoundedTtlMapEntry<T extends { expiresAt: number }>(
  cache: Map<string, T>,
  key: string,
  entry: T,
  now: number,
): void {
  cache.delete(key);
  if (cache.size >= MAX_GEOCODING_CACHE_ENTRIES) {
    for (const [k, existing] of cache) {
      if (existing.expiresAt <= now) {
        cache.delete(k);
      }
    }
    while (cache.size >= MAX_GEOCODING_CACHE_ENTRIES) {
      const oldestKey = cache.keys().next().value;
      if (oldestKey === undefined) break;
      cache.delete(oldestKey);
    }
  }
  cache.set(key, entry);
}

interface OpenMeteoGeocodingResult {
  name?: unknown;
  latitude?: unknown;
  longitude?: unknown;
  elevation?: unknown;
  country_code?: unknown;
  country?: unknown;
  admin1?: unknown;
  timezone?: unknown;
}

interface OpenMeteoGeocodingPayload {
  results?: OpenMeteoGeocodingResult[];
}

/** First value that is a non-blank string. Open-Meteo sends `""` as often as it omits a field. */
function firstText(...values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return undefined;
}

function normalizeSearchEntry(location: SearchLocationResult): NormalizedSearchEntry {
  return {
    nameLower: location.name.toLowerCase(),
    regionLower: location.region.toLowerCase(),
    countryLower: location.country.toLowerCase(),
    location,
  };
}

function isDuplicateLocation(
  existing: NormalizedSearchEntry,
  candidate: NormalizedSearchEntry,
): boolean {
  const dLat = Math.abs(existing.location.latitude - candidate.location.latitude);
  const dLon = Math.abs(existing.location.longitude - candidate.location.longitude);
  if (dLat < 0.05 && dLon < 0.05) {
    return true;
  }

  if (
    dLat < 0.15 &&
    dLon < 0.15 &&
    (existing.nameLower.includes(candidate.nameLower) ||
      candidate.nameLower.includes(existing.nameLower))
  ) {
    return true;
  }

  return (
    existing.nameLower === candidate.nameLower &&
    existing.regionLower === candidate.regionLower &&
    existing.countryLower === candidate.countryLower
  );
}

function parseGeocodingEntries(items: OpenMeteoGeocodingResult[]): NormalizedSearchEntry[] {
  const entries: NormalizedSearchEntry[] = [];
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    // One malformed entry must not throw out of the loop and drop every valid global match.
    if (!item || typeof item !== "object") continue;
    const parsed = SearchLocationResultSchema.safeParse({
      name: firstText(item.name),
      region: firstText(item.admin1, item.country) ?? "Global",
      country: firstText(item.country_code) ?? "",
      latitude: item.latitude,
      longitude: item.longitude,
      elevationM: typeof item.elevation === "number" ? item.elevation : 1800,
      timezone: firstText(item.timezone) ?? "UTC",
      isCurated: false,
    });
    if (parsed.success) {
      entries.push(normalizeSearchEntry(parsed.data));
    }
  }
  return entries;
}

async function fetchGeocodingLocations(params: {
  query: string;
  queryLower: string;
  fetchFn: FetcherLike;
  useEdgeCache: boolean;
  waitUntil?: (promise: Promise<unknown>) => void;
}): Promise<GeocodingFetchOutcome> {
  const { query, queryLower, fetchFn, useEdgeCache, waitUntil } = params;
  const now = Date.now();
  const memCache = getScopedMap(geocodingMemoryCaches, fetchFn);
  const cached = memCache.get(queryLower);
  if (cached && cached.expiresAt > now) {
    memCache.delete(queryLower);
    memCache.set(queryLower, cached);
    return { degraded: false, entries: cached.entries, expiresAt: cached.expiresAt };
  }
  if (cached) {
    memCache.delete(queryLower);
  }

  const inFlight = getScopedMap(geocodingInFlight(), fetchFn);
  const existingFlight = inFlight.get(queryLower);
  if (existingFlight) {
    return existingFlight;
  }

  const loadPromise = (async (): Promise<GeocodingFetchOutcome> => {
    const cacheApi = useEdgeCache ? getDefaultCacheApi() : null;
    if (cacheApi) {
      try {
        const edgeMatch = await cacheApi.match(buildGeocodingCacheUrl(queryLower));
        if (edgeMatch) {
          const edgeJson = (await edgeMatch.json()) as unknown;
          if (Array.isArray(edgeJson)) {
            const entries: NormalizedSearchEntry[] = [];
            for (let i = 0; i < edgeJson.length; i += 1) {
              const parsed = SearchLocationResultSchema.safeParse(edgeJson[i]);
              if (parsed.success) {
                entries.push(normalizeSearchEntry(parsed.data));
              }
            }
            const loadedAt = Date.now();
            const expiresAt = loadedAt + GEOCODING_CACHE_TTL_MS;
            setBoundedTtlMapEntry(memCache, queryLower, { entries, expiresAt }, loadedAt);
            return { degraded: false, entries, expiresAt };
          }
        }
      } catch {
        // Edge cache miss or unavailable; fall through to Open-Meteo geocoding.
      }
    }

    const url = new URL(OPEN_METEO_GEOCODING_URL);
    url.searchParams.set("name", query);
    url.searchParams.set("count", "8");
    url.searchParams.set("language", "en");
    url.searchParams.set("format", "json");

    try {
      const response = await fetchFn(url.toString(), {
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(GEOCODING_TIMEOUT_MS),
      });

      if (!response.ok) {
        return { degraded: true, entries: [] };
      }

      const payload = (await response.json()) as OpenMeteoGeocodingPayload;
      // Open-Meteo omits `results` when nothing matches; only a non-object body is a failure.
      if (payload === null || typeof payload !== "object") {
        return { degraded: true, entries: [] };
      }

      const entries = Array.isArray(payload.results)
        ? parseGeocodingEntries(payload.results)
        : [];
      const fetchedAt = Date.now();
      const expiresAt = fetchedAt + GEOCODING_CACHE_TTL_MS;
      setBoundedTtlMapEntry(memCache, queryLower, { entries, expiresAt }, fetchedAt);

      if (cacheApi) {
        const locations = entries.map((entry) => entry.location);
        const putTask = cacheApi
          .put(
            buildGeocodingCacheUrl(queryLower),
            new Response(JSON.stringify(locations), {
              headers: {
                "content-type": "application/json",
                "cache-control": `public, max-age=${Math.floor(GEOCODING_CACHE_TTL_MS / 1000)}`,
              },
            }),
          )
          .catch(() => {});
        if (waitUntil) {
          waitUntil(putTask);
        } else {
          await putTask;
        }
      }

      return { degraded: false, entries, expiresAt };
    } catch {
      return { degraded: true, entries: [] };
    }
  })().finally(() => {
    if (inFlight.get(queryLower) === loadPromise) {
      inFlight.delete(queryLower);
    }
  });

  inFlight.set(queryLower, loadPromise);
  return loadPromise;
}

/**
 * Creates the resort and global mountain location search router.
 */
export function createSearchRouter(deps?: RuntimeDeps) {
  return new Elysia({ prefix: "/v1/resorts", aot: false }).get(
    "/search",
    async ({ query, request, set }) => {
      const q = (query.q ?? "").trim();
      // An error must never be edge-cached, so the cache header waits until the query is valid
      if (q.length > MAX_SEARCH_QUERY_LENGTH) {
        return errorResponse(set, 400, {
          error: `Invalid 'q' parameter (max ${MAX_SEARCH_QUERY_LENGTH} characters)`,
        });
      }
      set.headers["Cache-Control"] = EDGE_CACHE_CONTROL;
      if (!q) {
        return respondWithConditionalJson({
          request,
          set,
          payload: EMPTY_SEARCH_RESULTS,
          cacheControl: EDGE_CACHE_CONTROL,
        });
      }

      const queryLower = q.toLowerCase();

      if (q.length < 2) {
        let cachedSingle = SINGLE_CHAR_SEARCH_CACHE.get(queryLower);
        if (!cachedSingle) {
          cachedSingle = [];
          for (let i = 0; i < CURATED_SEARCH_INDEX.length; i += 1) {
            const item = CURATED_SEARCH_INDEX[i]!;
            if (
              item.nameLower.includes(queryLower) ||
              item.slugLower.includes(queryLower) ||
              item.regionLower.includes(queryLower)
            ) {
              cachedSingle.push(item.location);
            }
          }
          markImmutableJsonPayload(cachedSingle);
          if (SINGLE_CHAR_SEARCH_CACHE.size < MAX_GEOCODING_CACHE_ENTRIES) {
            SINGLE_CHAR_SEARCH_CACHE.set(queryLower, cachedSingle);
          }
        }
        return respondWithConditionalJson({
          request,
          set,
          payload: cachedSingle,
          cacheControl: EDGE_CACHE_CONTROL,
        });
      }

      const fetchFn = deps?.fetchFn ?? fetch;
      const responseCache = getScopedMap(searchResponseCaches, fetchFn);
      const now = Date.now();
      const cachedResponse = responseCache.get(queryLower);
      if (cachedResponse && cachedResponse.expiresAt > now) {
        responseCache.delete(queryLower);
        responseCache.set(queryLower, cachedResponse);
        return respondWithConditionalJson({
          request,
          set,
          payload: cachedResponse.results,
          cacheControl: EDGE_CACHE_CONTROL,
        });
      }
      if (cachedResponse) {
        responseCache.delete(queryLower);
      }

      const matchedEntries: NormalizedSearchEntry[] = [];
      const results: SearchLocationResult[] = [];
      for (let i = 0; i < CURATED_SEARCH_INDEX.length; i += 1) {
        const item = CURATED_SEARCH_INDEX[i]!;
        if (
          item.nameLower.includes(queryLower) ||
          item.slugLower.includes(queryLower) ||
          item.regionLower.includes(queryLower)
        ) {
          matchedEntries.push(item);
          results.push(item.location);
        }
      }

      const outcome = await fetchGeocodingLocations({
        query: q,
        queryLower,
        fetchFn,
        useEdgeCache: !deps?.fetchFn && fetchFn === globalThis.fetch,
        waitUntil: getWaitUntil(),
      });

      if (outcome.degraded) {
        set.headers["Cache-Control"] = DEGRADED_CACHE_CONTROL;
        return results;
      }

      for (let i = 0; i < outcome.entries.length; i += 1) {
        const normalizedCandidate = outcome.entries[i]!;
        let duplicate = false;
        for (let j = 0; j < matchedEntries.length; j += 1) {
          if (isDuplicateLocation(matchedEntries[j]!, normalizedCandidate)) {
            duplicate = true;
            break;
          }
        }
        if (duplicate) continue;
        matchedEntries.push(normalizedCandidate);
        results.push(normalizedCandidate.location);
      }

      markImmutableJsonPayload(results);
      setBoundedTtlMapEntry(
        responseCache,
        queryLower,
        { results, expiresAt: outcome.expiresAt },
        Date.now(),
      );

      return respondWithConditionalJson({
        request,
        set,
        payload: results,
        cacheControl: EDGE_CACHE_CONTROL,
      });
    },
    {
      query: t.Object({
        q: t.Optional(t.String({ maxLength: 128 })),
      }),
    },
  );
}
