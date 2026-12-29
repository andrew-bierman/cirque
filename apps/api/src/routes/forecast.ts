import { getResortBySlug } from "@cirque/contracts";
import { Elysia, t } from "elysia";
import { getOrFetchForecast } from "../pipeline/service";
import type { RuntimeDeps } from "../types";
import { errorResponse, respondWithConditionalJson } from "./http-cache";
import { getRequestRuntime, getWaitUntil } from "./runtime";

export const FORECAST_CACHE_CONTROL = "public, max-age=120, stale-while-revalidate=300";

export function createForecastRouter(deps?: RuntimeDeps) {
  return new Elysia({ prefix: "/v1/resorts", aot: false }).get(
    "/:slug/forecast",
    async ({ params, query, request, set }) => {
      const resort = getResortBySlug(params.slug);
      if (!resort) {
        return errorResponse(set, 404, { error: "Resort not found", slug: params.slug });
      }

      const { env } = getRequestRuntime();
      const refresh = query.refresh === "true" || query.refresh === true;

      const forecast = await getOrFetchForecast(resort, env, {
        refresh,
        fetchFn: deps?.fetchFn,
        waitUntil: getWaitUntil(),
      });
      const cacheControl =
        forecast.provenance.cacheStatus === "stale" ? "no-store" : FORECAST_CACHE_CONTROL;
      return respondWithConditionalJson({
        request,
        set,
        payload: forecast,
        cacheControl,
      });
    },
    {
      params: t.Object({
        slug: t.String(),
      }),
      query: t.Object({
        refresh: t.Optional(t.Union([t.String(), t.Boolean()])),
      }),
      detail: {
        summary: "Resort forecast",
        description:
          "Model output only. When the weather models cannot be reached, the last real forecast is returned for up to 12 hours after it was made, with `provenance.cacheStatus: \"stale\"`. After that the answer is 503 `forecast_unavailable` with `Retry-After`.",
      },
    },
  );
}
