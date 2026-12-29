import { getResortBySlug } from "@cirque/contracts";
import { Elysia, t } from "elysia";
import { getOrFetchObservationsWithStatus } from "../pipeline/service";
import type { RuntimeDeps } from "../types";
import { errorResponse, respondWithConditionalJson } from "./http-cache";
import { getRequestRuntime, getWaitUntil } from "./runtime";

export const OBSERVATIONS_CACHE_CONTROL = "public, max-age=120, stale-while-revalidate=300";

export function createObservationsRouter(deps?: RuntimeDeps) {
  return new Elysia({ prefix: "/v1/resorts", aot: false }).get(
    "/:slug/observations",
    async ({ params, query, request, set }) => {
      const resort = getResortBySlug(params.slug);
      if (!resort) {
        return errorResponse(set, 404, { error: "Resort not found", slug: params.slug });
      }

      const { env } = getRequestRuntime();
      const refresh = query.refresh === "true" || query.refresh === true;

      const { observations, live } = await getOrFetchObservationsWithStatus(resort, env, {
        refresh,
        fetchFn: deps?.fetchFn,
        waitUntil: getWaitUntil(),
      });
      return respondWithConditionalJson({
        request,
        set,
        payload: observations,
        cacheControl: live ? OBSERVATIONS_CACHE_CONTROL : "no-store",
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
        summary: "Station observations",
        description:
          "Only stations that reported snow depth in the last 24 hours. `missing` names fields a station did not report; their numbers are placeholders. `unavailableStations` names silent stations.",
      },
    },
  );
}
