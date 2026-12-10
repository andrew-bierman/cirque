import { getResortBySlug } from "@cirque/contracts";
import { Elysia, status, t } from "elysia";
import { getOrFetchObservations } from "../pipeline/service";
import type { RuntimeDeps } from "../types";
import { getRequestRuntime } from "./runtime";

export function createObservationsRouter(deps?: RuntimeDeps) {
  return new Elysia({ prefix: "/v1/resorts", aot: false }).get(
    "/:slug/observations",
    async ({ params, query }) => {
      const resort = getResortBySlug(params.slug);
      if (!resort) {
        return status(404, { error: "Resort not found", slug: params.slug });
      }

      const { env } = getRequestRuntime();
      const refresh = query.refresh === "true" || query.refresh === true;

      return getOrFetchObservations(resort, env, {
        refresh,
        fetchFn: deps?.fetchFn,
      });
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
