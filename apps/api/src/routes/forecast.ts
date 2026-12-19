import { getResortBySlug } from "@cirque/contracts";
import { Elysia, status, t } from "elysia";
import { getOrFetchForecast } from "../pipeline/service";
import type { RuntimeDeps } from "../types";
import { getRequestRuntime, getWaitUntil } from "./runtime";

export const FORECAST_CACHE_CONTROL = "public, max-age=120, stale-while-revalidate=300";

export function createForecastRouter(deps?: RuntimeDeps) {
  return new Elysia({ prefix: "/v1/resorts", aot: false }).get(
    "/:slug/forecast",
    async ({ params, query, set }) => {
      const resort = getResortBySlug(params.slug);
      if (!resort) {
        return status(404, { error: "Resort not found", slug: params.slug });
      }

      const { env } = getRequestRuntime();
      const refresh = query.refresh === "true" || query.refresh === true;

      const forecast = await getOrFetchForecast(resort, env, {
        refresh,
        fetchFn: deps?.fetchFn,
        waitUntil: getWaitUntil(),
      });
      set.headers["Cache-Control"] =
        forecast.provenance.cacheStatus === "fallback" ? "no-store" : FORECAST_CACHE_CONTROL;
      return forecast;
    },
    {
      params: t.Object({
        slug: t.String(),
      }),
      query: t.Object({
        refresh: t.Optional(t.Union([t.String(), t.Boolean()])),
      }),
    },
  );
}
