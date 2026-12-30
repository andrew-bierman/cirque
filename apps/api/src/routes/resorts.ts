import { RESORTS_CATALOG, type Resort, ResortSchema } from "@cirque/contracts";
import { Elysia, t } from "elysia";
import { EUROPEAN_COUNTRIES } from "../pipeline/forecast";
import { markImmutableJsonPayload, respondWithConditionalJson } from "./http-cache";

const SOUTHERN_HEMISPHERE_COUNTRIES = new Set(["CL", "AR", "NZ", "AU"]);

interface IndexedResort {
  resort: Resort;
  regionLower: string;
}

// Validate and normalize the static resort catalog once at isolate startup instead of on every request.
const INDEXED_RESORTS: readonly IndexedResort[] = RESORTS_CATALOG.map((r) => {
  const resort = ResortSchema.parse(r);
  return {
    resort,
    regionLower: resort.region.toLowerCase(),
  };
});

const VALIDATED_RESORTS: readonly Resort[] = INDEXED_RESORTS.map((item) => item.resort);
const FEATURED_RESORTS: readonly Resort[] = VALIDATED_RESORTS.filter((resort) => resort.featured);
const EMPTY_RESORTS: readonly Resort[] = [];
markImmutableJsonPayload(VALIDATED_RESORTS);
markImmutableJsonPayload(FEATURED_RESORTS);
markImmutableJsonPayload(EMPTY_RESORTS, "[]");

const CONTINENT_FILTERS: Record<string, (item: IndexedResort) => boolean> = {
  wasatch: ({ regionLower }) => regionLower.includes("wasatch"),
  "north-america": ({ resort }) => resort.country === "US" || resort.country === "CA",
  europe: ({ resort }) => EUROPEAN_COUNTRIES.has(resort.country),
  japan: ({ resort }) => resort.country === "JP",
  "southern-hemisphere": ({ resort }) =>
    resort.latitude < 0 || SOUTHERN_HEMISPHERE_COUNTRIES.has(resort.country),
};

const MAX_REGION_QUERY_CACHE_ENTRIES = 128;
const REGION_QUERY_CACHE = new Map<string, readonly Resort[]>();

// Pre-build static continent & featured continent payloads once at isolate startup so
// repeated `/v1/resorts?continent=...` calls reuse cached JSON and SHA-256 ETags in O(1).
const INDEXED_BY_CONTINENT: Record<string, readonly IndexedResort[]> = Object.create(null);
const CONTINENT_PAYLOADS: Record<string, readonly Resort[]> = Object.create(null);
const FEATURED_CONTINENT_PAYLOADS: Record<string, readonly Resort[]> = Object.create(null);

for (const [continent, predicate] of Object.entries(CONTINENT_FILTERS)) {
  const indexed = INDEXED_RESORTS.filter(predicate);
  const all = indexed.map((item) => item.resort);
  const featured = all.filter((resort) => resort.featured);
  markImmutableJsonPayload(all);
  markImmutableJsonPayload(featured);
  INDEXED_BY_CONTINENT[continent] = indexed;
  CONTINENT_PAYLOADS[continent] = all;
  FEATURED_CONTINENT_PAYLOADS[continent] = featured;
}

export function createResortsRouter() {
  return new Elysia({ prefix: "/v1/resorts", aot: false }).get(
    "/",
    async ({ query, request, set }) => {
      const regionFilter = query.region?.trim().toLowerCase();
      const continentFilter = query.continent?.trim().toLowerCase();
      const featuredOnly = query.featured === "true" || query.featured === true;

      if (!regionFilter && !continentFilter) {
        return respondWithConditionalJson({
          request,
          set,
          payload: featuredOnly ? FEATURED_RESORTS : VALIDATED_RESORTS,
        });
      }

      if (!regionFilter && continentFilter) {
        const precomputed = Object.hasOwn(CONTINENT_PAYLOADS, continentFilter)
          ? featuredOnly
            ? FEATURED_CONTINENT_PAYLOADS[continentFilter]!
            : CONTINENT_PAYLOADS[continentFilter]!
          : EMPTY_RESORTS;
        return respondWithConditionalJson({
          request,
          set,
          payload: precomputed,
        });
      }

      const source = continentFilter
        ? Object.hasOwn(INDEXED_BY_CONTINENT, continentFilter)
          ? INDEXED_BY_CONTINENT[continentFilter]!
          : undefined
        : INDEXED_RESORTS;

      if (!source) {
        return respondWithConditionalJson({
          request,
          set,
          payload: EMPTY_RESORTS,
        });
      }

      const cacheKey = `${continentFilter ?? ""}|${regionFilter ?? ""}|${featuredOnly ? "1" : "0"}`;
      const cachedRegionPayload = REGION_QUERY_CACHE.get(cacheKey);
      if (cachedRegionPayload) {
        return respondWithConditionalJson({
          request,
          set,
          payload: cachedRegionPayload,
        });
      }

      const payload: Resort[] = [];
      for (let i = 0; i < source.length; i += 1) {
        const item = source[i]!;
        if (featuredOnly && !item.resort.featured) continue;
        if (regionFilter && !item.regionLower.includes(regionFilter)) continue;
        payload.push(item.resort);
      }

      const resolved: readonly Resort[] = payload.length === 0 ? EMPTY_RESORTS : payload;
      if (resolved !== EMPTY_RESORTS) {
        markImmutableJsonPayload(resolved);
      }
      if (REGION_QUERY_CACHE.size < MAX_REGION_QUERY_CACHE_ENTRIES) {
        REGION_QUERY_CACHE.set(cacheKey, resolved);
      }

      return respondWithConditionalJson({
        request,
        set,
        payload: resolved,
      });
    },
    {
      query: t.Object({
        region: t.Optional(t.String()),
        continent: t.Optional(t.String()),
        featured: t.Optional(t.Union([t.String(), t.Boolean()])),
      }),
    },
  );
}
