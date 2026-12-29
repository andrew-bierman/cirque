import { RESORTS_CATALOG, type Resort, ResortSchema } from "@cirque/contracts";
import { Elysia, t } from "elysia";
import { EUROPEAN_COUNTRIES } from "../pipeline/forecast";
import { respondWithConditionalJson } from "./http-cache";

const SOUTHERN_HEMISPHERE_COUNTRIES = new Set(["CL", "AR", "NZ", "AU"]);

const CONTINENT_FILTERS: Record<string, (resort: Resort) => boolean> = {
  wasatch: (r) => r.region.toLowerCase().includes("wasatch"),
  "north-america": (r) => r.country === "US" || r.country === "CA",
  europe: (r) => EUROPEAN_COUNTRIES.has(r.country),
  japan: (r) => r.country === "JP",
  "southern-hemisphere": (r) => r.latitude < 0 || SOUTHERN_HEMISPHERE_COUNTRIES.has(r.country),
};

export function createResortsRouter() {
  return new Elysia({ prefix: "/v1/resorts", aot: false }).get(
    "/",
    async ({ query, request, set }) => {
      const regionFilter = query.region?.trim().toLowerCase();
      const continentFilter = query.continent?.trim().toLowerCase();
      const featuredParam = query.featured;

      let results = RESORTS_CATALOG;

      if (regionFilter) {
        results = results.filter((r) => r.region.toLowerCase().includes(regionFilter));
      }

      if (continentFilter) {
        // Own keys only: `constructor` and `__proto__` are not continents
        const predicate = Object.hasOwn(CONTINENT_FILTERS, continentFilter)
          ? CONTINENT_FILTERS[continentFilter]
          : undefined;
        results = predicate ? results.filter(predicate) : [];
      }

      if (featuredParam === "true" || featuredParam === true) {
        results = results.filter((r) => r.featured);
      }

      const payload = results.map((r) => ResortSchema.parse(r));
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
