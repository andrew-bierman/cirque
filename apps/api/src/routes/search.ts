import {
  RESORTS_CATALOG,
  type SearchLocationResult,
  SearchLocationResultSchema,
} from "@cirque/contracts";
import { Elysia, status, t } from "elysia";
import type { RuntimeDeps } from "../types";
import { respondWithConditionalJson } from "./http-cache";

const OPEN_METEO_GEOCODING_URL = "https://geocoding-api.open-meteo.com/v1/search";
const GEOCODING_TIMEOUT_MS = 4000;
const EDGE_CACHE_CONTROL = "public, max-age=300, s-maxage=1800";
// A curated-only answer given because geocoding failed is a degraded result; caching it would
// hide global matches for the whole edge TTL after a transient upstream blip.
const DEGRADED_CACHE_CONTROL = "no-store";
const MAX_SEARCH_QUERY_LENGTH = 100;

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

function isDuplicateLocation(
  existing: SearchLocationResult,
  candidate: SearchLocationResult,
): boolean {
  const dLat = Math.abs(existing.latitude - candidate.latitude);
  const dLon = Math.abs(existing.longitude - candidate.longitude);
  if (dLat < 0.05 && dLon < 0.05) {
    return true;
  }

  const existingName = existing.name.toLowerCase();
  const candidateName = candidate.name.toLowerCase();
  if (
    dLat < 0.15 &&
    dLon < 0.15 &&
    (existingName.includes(candidateName) || candidateName.includes(existingName))
  ) {
    return true;
  }

  return (
    existingName === candidateName &&
    existing.region.toLowerCase() === candidate.region.toLowerCase() &&
    existing.country.toLowerCase() === candidate.country.toLowerCase()
  );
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
        return status(400, {
          error: `Invalid 'q' parameter (max ${MAX_SEARCH_QUERY_LENGTH} characters)`,
        });
      }
      set.headers["Cache-Control"] = EDGE_CACHE_CONTROL;
      if (!q) {
        return respondWithConditionalJson({
          request,
          set,
          payload: [] as SearchLocationResult[],
          cacheControl: EDGE_CACHE_CONTROL,
        });
      }

      const queryLower = q.toLowerCase();
      const results: SearchLocationResult[] = RESORTS_CATALOG.filter(
        (resort) =>
          resort.name.toLowerCase().includes(queryLower) ||
          resort.slug.toLowerCase().includes(queryLower) ||
          resort.region.toLowerCase().includes(queryLower),
      ).map((resort) =>
        SearchLocationResultSchema.parse({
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
      );

      if (q.length < 2) {
        return respondWithConditionalJson({
          request,
          set,
          payload: results,
          cacheControl: EDGE_CACHE_CONTROL,
        });
      }

      let degraded = false;
      const fetchFn = deps?.fetchFn ?? fetch;
      const url = new URL(OPEN_METEO_GEOCODING_URL);
      url.searchParams.set("name", q);
      url.searchParams.set("count", "8");
      url.searchParams.set("language", "en");
      url.searchParams.set("format", "json");

      try {
        const response = await fetchFn(url.toString(), {
          headers: { Accept: "application/json" },
          signal: AbortSignal.timeout(GEOCODING_TIMEOUT_MS),
        });

        if (!response.ok) {
          degraded = true;
          set.headers["Cache-Control"] = DEGRADED_CACHE_CONTROL;
          return results;
        }

        const payload = (await response.json()) as OpenMeteoGeocodingPayload;
        // Open-Meteo omits `results` when nothing matches; only a non-object body is a failure.
        if (payload === null || typeof payload !== "object") {
          degraded = true;
          set.headers["Cache-Control"] = DEGRADED_CACHE_CONTROL;
          return results;
        }
        if (!Array.isArray(payload.results)) {
          return results;
        }

        for (const item of payload.results) {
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

          if (!parsed.success) continue;
          if (results.some((existing) => isDuplicateLocation(existing, parsed.data))) continue;

          results.push(parsed.data);
        }
      } catch {
        // Return curated matches gracefully if geocoding fails or times out
        degraded = true;
        set.headers["Cache-Control"] = DEGRADED_CACHE_CONTROL;
      }

      if (degraded) {
        return results;
      }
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
