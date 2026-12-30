import {
  type CompareResortItem,
  type DashboardResponse,
  RESORTS_CATALOG,
  type Resort,
} from "@cirque/contracts";
import { Elysia, t } from "elysia";
import { SLR_MODEL_WEIGHTS, clamp, roundTo } from "../pipeline/physics";
import type { RuntimeDeps } from "../types";
import {
  MAX_COMPARE_SLUGS,
  MAX_SLUGS_QUERY_LENGTH,
  fetchCompareForecasts,
  resolveResortsFromSlugs,
} from "./compare";
import { errorResponse, respondWithConditionalJson } from "./http-cache";
import { parseDecimalNumber } from "./query-number";
import { getRequestRuntime, getWaitUntil } from "./runtime";
import { resolveEngineVersion } from "../version";

const DEFAULT_DASHBOARD_LIMIT = 20;
const ACTIVE_STORM_THRESHOLD_CM = 15;
export const DASHBOARD_CACHE_CONTROL = "public, max-age=300, stale-while-revalidate=900";

interface RankedDashboardData {
  sorted: CompareResortItem[];
  unavailableSlugs: string[];
  complete: boolean;
  generatedAt: string;
  activeStormCount: number;
  maxSnow7dCm: number;
}

const DEFAULT_UNBOUND_ENV_SCOPE = {};
const inFlightDashboards = new WeakMap<
  object,
  WeakMap<object, Map<string, Promise<RankedDashboardData>>>
>();

function getDashboardFlightMap(fetchScope: object, envScope: object): Map<string, Promise<RankedDashboardData>> {
  let byEnv = inFlightDashboards.get(fetchScope);
  if (!byEnv) {
    byEnv = new WeakMap();
    inFlightDashboards.set(fetchScope, byEnv);
  }
  let byKey = byEnv.get(envScope);
  if (!byKey) {
    byKey = new Map();
    byEnv.set(envScope, byKey);
  }
  return byKey;
}

export function parseDashboardLimit(raw: string | number | undefined): number {
  if (raw === undefined || (typeof raw === "string" && raw.trim() === "")) {
    return DEFAULT_DASHBOARD_LIMIT;
  }
  const parsed = parseDecimalNumber(raw);
  if (!Number.isFinite(parsed)) return DEFAULT_DASHBOARD_LIMIT;
  return Math.round(clamp(parsed, 1, RESORTS_CATALOG.length));
}

function buildSummaryHeadline(params: {
  totalResortsTracked: number;
  activeStormCount: number;
  maxSnow7dCm: number;
  topResort: CompareResortItem | undefined;
}): string {
  const { totalResortsTracked, activeStormCount, maxSnow7dCm, topResort } = params;
  if (!topResort || totalResortsTracked === 0) {
    return "No resorts tracked.";
  }
  if (activeStormCount === 0) {
    return `Quiet pattern across ${totalResortsTracked} tracked resorts; max 7d forecast ${maxSnow7dCm} cm at ${topResort.name}.`;
  }
  const stormLabel = activeStormCount === 1 ? "1 active storm" : `${activeStormCount} active storms`;
  return `${stormLabel} (>=${ACTIVE_STORM_THRESHOLD_CM} cm 7d) across ${totalResortsTracked} tracked resorts; ${topResort.name} leads with ${maxSnow7dCm} cm.`;
}

export function createDashboardRouter(deps?: RuntimeDeps) {
  return new Elysia({ prefix: "/v1/dashboard", aot: false }).get(
    "/",
    async ({ query, request, set }) => {
      const { env } = getRequestRuntime();
      const limit = parseDashboardLimit(query.limit);
      const resolved = resolveResortsFromSlugs(query.slugs);

      let resorts: Resort[];
      if (resolved) {
        if (resolved.matched.length === 0) {
          return errorResponse(set, 404, {
            error: "No matching resorts found for slugs",
            slugs: resolved.requested,
          });
        }
        if (resolved.matched.length > MAX_COMPARE_SLUGS) {
          set.headers["X-Cirque-Slug-Cap"] = String(MAX_COMPARE_SLUGS);
        }
        resorts = resolved.matched.slice(0, MAX_COMPARE_SLUGS);
      } else {
        resorts = RESORTS_CATALOG;
      }

      const unknownSlugs = resolved?.unknown ?? [];
      const canonicalSlugsKey = resolved
        ? `${resorts.map((r) => r.slug).sort().join(",")}|u:${[...new Set(unknownSlugs)].sort().join(",")}`
        : "*";
      const fetchScope = deps?.fetchFn ?? fetch;
      const envScope = env.FORECAST_BUCKET ?? env.DB ?? DEFAULT_UNBOUND_ENV_SCOPE;
      const flightMap = getDashboardFlightMap(fetchScope, envScope);

      let flight = flightMap.get(canonicalSlugsKey);
      if (!flight) {
        const computePromise = (async (): Promise<RankedDashboardData> => {
          // Multi-resort fan-out routes always read through cache to prevent unauthenticated ?refresh=true DoS amplification.
          const {
            items,
            unavailableSlugs: failedSlugs,
            complete: forecastsComplete,
          } = await fetchCompareForecasts(resorts, env, {
            refresh: false,
            fetchFn: deps?.fetchFn,
            waitUntil: getWaitUntil(),
          });
          const unavailableSlugs =
            unknownSlugs.length === 0
              ? failedSlugs
              : failedSlugs.length === 0
                ? unknownSlugs
                : [...new Set([...unknownSlugs, ...failedSlugs])];
          // A requested slug that names no tracked resort makes the answer incomplete, so it is never cached.
          const complete = forecastsComplete && unknownSlugs.length === 0;

          let generatedAt = items[0]?.generatedAt ?? new Date().toISOString();
          let activeStormCount = 0;
          for (let i = 0; i < items.length; i += 1) {
            const item = items[i]!;
            if (item.generatedAt && item.generatedAt > generatedAt) {
              generatedAt = item.generatedAt;
            }
            if (item.snow7d.p50Cm >= ACTIVE_STORM_THRESHOLD_CM) {
              activeStormCount += 1;
            }
          }

          items.sort((a, b) => {
            const snowDiff = b.snow7d.p50Cm - a.snow7d.p50Cm;
            if (snowDiff !== 0) return snowDiff;
            const scoreDiff = b.powderScore - a.powderScore;
            if (scoreDiff !== 0) return scoreDiff;
            return a.name.localeCompare(b.name);
          });

          const topResort = items[0];
          const maxSnow7dCm = topResort ? roundTo(topResort.snow7d.p50Cm, 1) : 0;

          return {
            sorted: items,
            unavailableSlugs,
            complete,
            generatedAt,
            activeStormCount,
            maxSnow7dCm,
          };
        })().finally(() => {
          if (flightMap.get(canonicalSlugsKey) === computePromise) {
            flightMap.delete(canonicalSlugsKey);
          }
        });
        flightMap.set(canonicalSlugsKey, computePromise);
        flight = computePromise;
      }

      const ranked = await flight;
      const leaders = ranked.sorted.slice(0, limit);
      const topResort = ranked.sorted[0];
      const totalResortsTracked = ranked.sorted.length;

      // Every leader item is built deterministically by forecastToCompareItem from validated
      // forecasts, so skip per-request Zod re-parsing over 70+ nested resort objects.
      const payload: DashboardResponse = {
        generatedAt: ranked.generatedAt,
        engineVersion: resolveEngineVersion(env),
        mlModelVersion: env.ML_MODEL_VERSION ?? SLR_MODEL_WEIGHTS.version,
        leaders,
        totalResortsTracked,
        activeStormCount: ranked.activeStormCount,
        maxSnow7dCm: ranked.maxSnow7dCm,
        topResortSlug: topResort?.slug ?? null,
        summaryHeadline: buildSummaryHeadline({
          totalResortsTracked,
          activeStormCount: ranked.activeStormCount,
          maxSnow7dCm: ranked.maxSnow7dCm,
          topResort,
        }),
        ...(ranked.unavailableSlugs.length > 0 ? { unavailableSlugs: ranked.unavailableSlugs } : {}),
      };

      return respondWithConditionalJson({
        request,
        set,
        payload,
        cacheControl: ranked.complete ? DASHBOARD_CACHE_CONTROL : "no-store",
      });
    },
    {
      query: t.Object({
        slugs: t.Optional(t.String({ maxLength: MAX_SLUGS_QUERY_LENGTH })),
        limit: t.Optional(t.Union([t.String(), t.Number()])),
        refresh: t.Optional(
          t.Union([t.String(), t.Boolean()], {
            description: "Ignored on multi-resort dashboard requests; responses read through cache.",
          }),
        ),
      }),
      detail: {
        summary: "Ranked snowfall dashboard",
        description:
          "Resorts with no current forecast, and requested slugs that match no tracked resort, are left out of `leaders` and all totals and listed in `unavailableSlugs`. 503 `forecast_unavailable` when every resort fails.",
      },
    },
  );
}
