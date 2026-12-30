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
markImmutableJsonPayload(VALIDATED_RESORTS);
markImmutableJsonPayload(FEATURED_RESORTS);

const CONTINENT_FILTERS: Record<string, (item: IndexedResort) => boolean> = {
  wasatch: ({ regionLower }) => regionLower.includes("wasatch"),
  "north-america": ({ resort }) => resort.country === "US" || resort.country === "CA",
  europe: ({ resort }) => EUROPEAN_COUNTRIES.has(resort.country),
  japan: ({ resort }) => resort.country === "JP",
  "southern-hemisphere": ({ resort }) =>
    resort.latitude < 0 || SOUTHERN_HEMISPHERE_COUNTRIES.has(resort.country),
};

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

      let results = INDEXED_RESORTS;

      if (regionFilter) {
        results = results.filter((item) => item.regionLower.includes(regionFilter));
      }

      if (continentFilter) {
        // Own keys only: `constructor` and `__proto__` are not continents
        const predicate = Object.hasOwn(CONTINENT_FILTERS, continentFilter)
          ? CONTINENT_FILTERS[continentFilter]
          : undefined;
        results = predicate ? results.filter(predicate) : [];
      }

      if (featuredOnly) {
        results = results.filter((item) => item.resort.featured);
      }

      const payload = results.map((item) => item.resort);
      return respondWithConditionalJson({ request, set, payload });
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
