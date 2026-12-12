import {
  type CompareResortItem,
  RESORTS_CATALOG,
  type Resort,
  getResortBySlug,
} from "@cirque/contracts";
import { Elysia, status, t } from "elysia";
import type { FetcherLike } from "../pipeline/fetch-types";
import { forecastToCompareItem } from "../pipeline/forecast";
import { getOrFetchForecast } from "../pipeline/service";
import type { Env, RuntimeDeps } from "../types";
import { respondWithConditionalJson } from "./http-cache";
import { getRequestRuntime } from "./runtime";

const MAX_COMPARE_SLUGS = 15;

export function resolveResortsFromSlugs(
  slugsParam: string | undefined,
): { requested: string[]; matched: Resort[] } | null {
  const trimmed = slugsParam?.trim();
  if (!trimmed) return null;

  const requested = Array.from(
    new Set(
      trimmed
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  );
  const matched = requested
    .map((slug) => getResortBySlug(slug))
    .filter((r): r is Resort => Boolean(r));
  return { requested, matched };
}

export async function fetchCompareForecasts(
  resorts: Resort[],
  env: Env,
  options?: { refresh?: boolean; fetchFn?: FetcherLike },
): Promise<Array<{ item: CompareResortItem; generatedAt: string }>> {
  return Promise.all(
    resorts.map(async (resort) => {
      const forecast = await getOrFetchForecast(resort, env, {
        refresh: options?.refresh,
        fetchFn: options?.fetchFn,
      });
      return {
        item: forecastToCompareItem(forecast, resort),
        generatedAt: forecast.provenance.generatedAt,
      };
    }),
  );
}

export async function fetchCompareItems(
  resorts: Resort[],
  env: Env,
  options?: { refresh?: boolean; fetchFn?: FetcherLike },
): Promise<CompareResortItem[]> {
  const entries = await fetchCompareForecasts(resorts, env, options);
  return entries.map((e) => e.item);
}

export function createCompareRouter(deps?: RuntimeDeps) {
  return new Elysia({ prefix: "/v1/compare", aot: false }).get(
    "/",
    async ({ query, request, set }) => {
      const { env } = getRequestRuntime();
      const refresh = query.refresh === "true" || query.refresh === true;
      const resolved = resolveResortsFromSlugs(query.slugs);

      let resorts: Resort[];
      if (resolved) {
        if (resolved.matched.length === 0) {
          return status(404, {
            error: "No matching resorts found for slugs",
            slugs: resolved.requested,
          });
        }
        if (resolved.matched.length > MAX_COMPARE_SLUGS) {
          set.headers["X-Cirque-Slug-Cap"] = String(MAX_COMPARE_SLUGS);
        }
        resorts = resolved.matched.slice(0, MAX_COMPARE_SLUGS);
      } else {
        resorts = RESORTS_CATALOG.filter((r) => r.featured).slice(0, MAX_COMPARE_SLUGS);
      }

      const payload = await fetchCompareItems(resorts, env, {
        refresh,
        fetchFn: deps?.fetchFn,
      });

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
