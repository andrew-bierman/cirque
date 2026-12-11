import { RESORTS_CATALOG, type Resort, getResortBySlug } from "@cirque/contracts";
import { Elysia, status, t } from "elysia";
import { forecastToCompareItem } from "../pipeline/forecast";
import { getOrFetchForecast } from "../pipeline/service";
import type { RuntimeDeps } from "../types";
import { respondWithConditionalJson } from "./http-cache";
import { getRequestRuntime } from "./runtime";

const MAX_COMPARE_SLUGS = 15;

export function createCompareRouter(deps?: RuntimeDeps) {
  return new Elysia({ prefix: "/v1/compare", aot: false }).get(
    "/",
    async ({ query, request, set }) => {
      const { env } = getRequestRuntime();
      const slugsParam = query.slugs?.trim();
      const refresh = query.refresh === "true" || query.refresh === true;

      let resorts: Resort[];
      if (slugsParam) {
        const requested = slugsParam
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);
        const unique = Array.from(new Set(requested));
        const matchedResorts = unique
          .map((slug) => getResortBySlug(slug))
          .filter((r): r is Resort => Boolean(r));
        if (matchedResorts.length === 0) {
          return status(404, { error: "No matching resorts found for slugs", slugs: unique });
        }
        if (matchedResorts.length > MAX_COMPARE_SLUGS) {
          set.headers["X-Cirque-Slug-Cap"] = String(MAX_COMPARE_SLUGS);
        }
        resorts = matchedResorts.slice(0, MAX_COMPARE_SLUGS);
      } else {
        resorts = RESORTS_CATALOG.filter((r) => r.featured).slice(0, MAX_COMPARE_SLUGS);
      }

      const payload = await Promise.all(
        resorts.map(async (resort) => {
          const forecast = await getOrFetchForecast(resort, env, {
            refresh,
            fetchFn: deps?.fetchFn,
          });
          return forecastToCompareItem(forecast, resort);
        }),
      );

      return respondWithConditionalJson({ request, set, payload });
    },
    {
      query: t.Object({
        slugs: t.Optional(t.String()),
        refresh: t.Optional(t.Union([t.String(), t.Boolean()])),
      }),
    },
  );
}
