import { perRequest } from "@cirque/weather-core";
import {
  type CompareResortItem,
  type DashboardResponse,
  RESORTS_CATALOG,
  type Resort,
} from "@cirque/contracts";
import { Elysia, t } from "elysia";
import { SLR_MODEL_WEIGHTS, clamp, roundTo } from "../pipeline/physics";
import { getForecastCacheGeneration } from "../storage/cache";
import type { RuntimeDeps } from "../types";
import {
  MAX_COMPARE_SLUGS,
  MAX_SLUGS_QUERY_LENGTH,
  fetchCompareForecasts,
  resolveResortsFromSlugs,
} from "./compare";
import {
  errorResponse,
  markImmutableJsonPayload,
  respondWithConditionalJson,
} from "./http-cache";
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
const DASHBOARD_L1_CACHE_TTL_MS = 30_000;
const MAX_DASHBOARD_L1_CACHE_ENTRIES = 64;
const MAX_DASHBOARD_VARIANTS_PER_ENTRY = 16;

interface DashboardCacheEntry {
  ranked: RankedDashboardData;
  expiresAt: number;
  generation: number;
  payloadByVariant: Map<string, DashboardResponse>;
}

const inFlightDashboards = perRequest(() => new WeakMap<
  object,
  WeakMap<object, Map<string, Promise<RankedDashboardData>>>
>());
const dashboardResponseCache = new WeakMap<
  object,
  WeakMap<object, Map<string, DashboardCacheEntry>>
>();

function getDashboardFlightMap(fetchScope: object, envScope: object): Map<string, Promise<RankedDashboardData>> {
  let byEnv = inFlightDashboards().get(fetchScope);
  if (!byEnv) {
    byEnv = new WeakMap();
    inFlightDashboards().set(fetchScope, byEnv);
  }
  let byKey = byEnv.get(envScope);
  if (!byKey) {
    byKey = new Map();
    byEnv.set(envScope, byKey);
  }
  return byKey;
}

function getDashboardCacheMap(
  fetchScope: object,
  envScope: object,
): Map<string, DashboardCacheEntry> {
  let byEnv = dashboardResponseCache.get(fetchScope);
  if (!byEnv) {
    byEnv = new WeakMap();
    dashboardResponseCache.set(fetchScope, byEnv);
  }
  let byKey = byEnv.get(envScope);
  if (!byKey) {
    byKey = new Map();
    byEnv.set(envScope, byKey);
  }
  return byKey;
}

function setBoundedDashboardCacheEntry(
  cache: Map<string, DashboardCacheEntry>,
  key: string,
  entry: DashboardCacheEntry,
  now: number,
  currentGen: number,
): void {
  cache.delete(key);
  if (cache.size >= MAX_DASHBOARD_L1_CACHE_ENTRIES) {
    for (const [k, existing] of cache) {
      if (existing.expiresAt <= now || existing.generation !== currentGen) {
        cache.delete(k);
      }
    }
    while (cache.size >= MAX_DASHBOARD_L1_CACHE_ENTRIES) {
      const oldestKey = cache.keys().next().value;
      if (oldestKey === undefined) break;
      cache.delete(oldestKey);
    }
  }
  cache.set(key, entry);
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
        ? unknownSlugs.length > 0
          ? `${resorts.map((r) => r.slug).sort().join(",")}|u:${[...unknownSlugs].sort().join(",")}`
          : resorts.map((r) => r.slug).sort().join(",")
        : "*";
      const fetchScope = deps?.fetchFn ?? fetch;
      const envScope = env.FORECAST_BUCKET ?? env.DB ?? DEFAULT_UNBOUND_ENV_SCOPE;
      const cacheMap = getDashboardCacheMap(fetchScope, envScope);
      const currentGen = getForecastCacheGeneration();
      const now = Date.now();
      const cachedEntry = cacheMap.get(canonicalSlugsKey);
      let resolvedEntry: DashboardCacheEntry | undefined;
      let ranked: RankedDashboardData;

      if (cachedEntry) {
        if (cachedEntry.expiresAt > now && cachedEntry.generation === currentGen) {
          cacheMap.delete(canonicalSlugsKey);
          cacheMap.set(canonicalSlugsKey, cachedEntry);
          resolvedEntry = cachedEntry;
          ranked = cachedEntry.ranked;
        } else {
          cacheMap.delete(canonicalSlugsKey);
        }
      }

      if (!resolvedEntry) {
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

        ranked = await flight;
        const postGen = getForecastCacheGeneration();
        if (ranked.complete) {
          const completedAt = Date.now();
          const freshEntry: DashboardCacheEntry = {
            ranked,
            expiresAt: completedAt + DASHBOARD_L1_CACHE_TTL_MS,
            generation: postGen,
            payloadByVariant: new Map(),
          };
          setBoundedDashboardCacheEntry(
            cacheMap,
            canonicalSlugsKey,
            freshEntry,
            completedAt,
            postGen,
          );
          resolvedEntry = freshEntry;
        }
      }

      const engineVersion = resolveEngineVersion(env);
      const mlModelVersion = env.ML_MODEL_VERSION ?? SLR_MODEL_WEIGHTS.version;
      const variantKey = `${limit}|${engineVersion}|${mlModelVersion}`;
      let payload = resolvedEntry?.payloadByVariant.get(variantKey);

      if (!payload) {
        const leaders = ranked!.sorted.slice(0, limit);
        const topResort = ranked!.sorted[0];
        const totalResortsTracked = ranked!.sorted.length;

        // Every leader item is built deterministically by forecastToCompareItem from validated
        // forecasts, so skip per-request Zod re-parsing over 70+ nested resort objects.
        payload = {
          generatedAt: ranked!.generatedAt,
          engineVersion,
          mlModelVersion,
          leaders,
          totalResortsTracked,
          activeStormCount: ranked!.activeStormCount,
          maxSnow7dCm: ranked!.maxSnow7dCm,
          topResortSlug: topResort?.slug ?? null,
          summaryHeadline: buildSummaryHeadline({
            totalResortsTracked,
            activeStormCount: ranked!.activeStormCount,
            maxSnow7dCm: ranked!.maxSnow7dCm,
            topResort,
          }),
          ...(ranked!.unavailableSlugs.length > 0
            ? { unavailableSlugs: ranked!.unavailableSlugs }
            : {}),
        };

        if (resolvedEntry) {
          markImmutableJsonPayload(payload);
          if (resolvedEntry.payloadByVariant.size >= MAX_DASHBOARD_VARIANTS_PER_ENTRY) {
            const oldestKey = resolvedEntry.payloadByVariant.keys().next().value;
            if (oldestKey !== undefined) {
              resolvedEntry.payloadByVariant.delete(oldestKey);
            }
          }
          resolvedEntry.payloadByVariant.set(variantKey, payload);
        }
      }

      return respondWithConditionalJson({
        request,
        set,
        payload,
        cacheControl: ranked!.complete ? DASHBOARD_CACHE_CONTROL : "no-store",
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
