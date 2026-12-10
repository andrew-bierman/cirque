import {
  RESORTS_CATALOG,
  type SearchLocationResult,
  SearchLocationResultSchema,
} from "@cirque/contracts";
import { Hono } from "hono";
import type { AppBindings, RuntimeDeps } from "../types";

const OPEN_METEO_GEOCODING_URL = "https://geocoding-api.open-meteo.com/v1/search";
const GEOCODING_TIMEOUT_MS = 4000;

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
export function createSearchRouter(deps?: RuntimeDeps): Hono<AppBindings> {
  const router = new Hono<AppBindings>();

  router.get("/search", async (c) => {
    const query = (c.req.query("q") ?? "").trim();
    if (!query) {
      return c.json([]);
    }

    const queryLower = query.toLowerCase();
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

    if (query.length < 2) {
      return c.json(results);
    }

    const fetchFn = deps?.fetchFn ?? fetch;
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
        return c.json(results);
      }

      const payload = (await response.json()) as OpenMeteoGeocodingPayload;
      if (!Array.isArray(payload?.results)) {
        return c.json(results);
      }

      for (const item of payload.results) {
        const parsed = SearchLocationResultSchema.safeParse({
          name: item.name,
          region: item.admin1 ?? item.country ?? "Global",
          country: item.country_code ?? "",
          latitude: item.latitude,
          longitude: item.longitude,
          elevationM: typeof item.elevation === "number" ? item.elevation : 1800,
          timezone: typeof item.timezone === "string" && item.timezone ? item.timezone : "UTC",
          isCurated: false,
        });

        if (!parsed.success) continue;
        if (results.some((existing) => isDuplicateLocation(existing, parsed.data))) continue;

        results.push(parsed.data);
      }
    } catch {
      // Return curated matches gracefully if geocoding fails or times out
    }

    return c.json(results);
  });

  return router;
}
