import { getResortBySlug } from "@cirque/contracts";
import {
  assessWindLoading,
  findStormWindows,
  scoreTrip,
} from "@cirque/weather-core";
import { Elysia, t } from "elysia";
import { getOrFetchForecast } from "../pipeline/service";
import type { RuntimeDeps } from "../types";
import { errorResponse, respondWithConditionalJson } from "./http-cache";
import { getRequestRuntime, getWaitUntil } from "./runtime";

export const STORM_CACHE_CONTROL =
  "public, max-age=120, stale-while-revalidate=300";

/**
 * Creates the resort storm-analysis router (`GET /v1/resorts/:slug/storm`).
 * Derives storm windows, wind-loading indicators, and a trip score from the
 * mid-band hourly forecast, so clients decode one shape instead of re-running
 * the analyzers themselves.
 */
export function createStormRouter(deps?: RuntimeDeps) {
  return new Elysia({ prefix: "/v1/resorts", aot: false }).get(
    "/:slug/storm",
    async ({ params, query, request, set }) => {
      const resort = getResortBySlug(params.slug);
      if (!resort) {
        return errorResponse(set, 404, {
          error: "Resort not found",
          slug: params.slug,
        });
      }

      const { env } = getRequestRuntime();
      const refresh = query.refresh === "true" || query.refresh === true;

      const forecast = await getOrFetchForecast(resort, env, {
        refresh,
        fetchFn: deps?.fetchFn,
        waitUntil: getWaitUntil(),
      });
      const hourly = forecast.bands.mid.hourly;
      const payload = {
        resortSlug: resort.slug,
        resortName: resort.name,
        band: "mid" as const,
        stormWindows: findStormWindows(hourly),
        windLoading: assessWindLoading(hourly),
        tripScore: scoreTrip(hourly),
      };
      const cacheControl =
        forecast.provenance.cacheStatus === "stale"
          ? "no-store"
          : STORM_CACHE_CONTROL;
      return respondWithConditionalJson({
        request,
        set,
        payload,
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
        summary: "Resort storm analysis",
        description:
          "Storm windows, wind-loading indicators, and a trip score computed from the mid-band hourly forecast. `tripScore` is built from the deepest storm window; its avalanche risk only counts wind-loading runs overlapping that window.",
      },
    },
  );
}
