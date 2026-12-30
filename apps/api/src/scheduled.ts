import { RESORTS_CATALOG, type Resort } from "@cirque/contracts";
import { hasSnotelStation } from "@cirque/weather-core";
import type { FetcherLike } from "./pipeline/fetch-types";
import { getOrFetchForecast, getOrFetchObservations } from "./pipeline/service";
import { loadEdgeModelsForCountry } from "./services/edge-ml";
import { scoreClosedLedgerEntries } from "./services/ledger-scorer";
import {
  refreshCaltransChainSnapshot,
  refreshCaltransNwsSnapshot,
} from "./services/travel-caltrans";
import { refreshCdotNwsSnapshot } from "./services/travel-status";
import { refreshUdotTravelSnapshots } from "./services/travel-udot";
import { archiveForecastLedger, loadResortCalibrationProfiles } from "./storage/cache";
import type { Env } from "./types";

const DEFAULT_REFRESH_BATCH_SIZE = 4;
/**
 * Each run archives a 24h and a 48h window per resort, and scoring takes the newest first. The
 * batch must exceed that, or the same resorts are never scored; double leaves room to catch up.
 */
const LEDGER_SCORE_BATCH_SIZE = RESORTS_CATALOG.length * 2 * 2;

async function refreshResortBatch(
  resorts: Resort[],
  env: Env,
  options?: { fetchFn?: FetcherLike; batchSize?: number },
): Promise<{
  refreshed: string[];
  failed: string[];
}> {
  if (resorts.length === 0) {
    return { refreshed: [], failed: [] };
  }
  const refreshed: string[] = [];
  const failed: string[] = [];
  const shouldLoadEdgeModels = Boolean(env.DB || env.FORECAST_BUCKET);
  let hasUsResort = false;
  let hasGlobalResort = false;
  for (const resort of resorts) {
    if (resort.country.trim().toUpperCase() === "US") {
      hasUsResort = true;
    } else {
      hasGlobalResort = true;
    }
    if (hasUsResort && hasGlobalResort) break;
  }

  const [usEdgeModels, globalEdgeModels, calibrationProfiles] = await Promise.all([
    shouldLoadEdgeModels && hasUsResort
      ? loadEdgeModelsForCountry(env.FORECAST_BUCKET, "US")
      : Promise.resolve(null),
    shouldLoadEdgeModels && hasGlobalResort
      ? loadEdgeModelsForCountry(env.FORECAST_BUCKET, "CH")
      : Promise.resolve(null),
    env.DB ? loadResortCalibrationProfiles(env) : Promise.resolve(null),
  ]);
  const batchSize = Math.max(1, Math.floor(options?.batchSize ?? DEFAULT_REFRESH_BATCH_SIZE));

  for (let i = 0; i < resorts.length; i += batchSize) {
    const batch = resorts.slice(i, i + batchSize);
    const results = await Promise.allSettled(
      batch.map(async (resort) => {
        const resortEdgeModels =
          resort.country.trim().toUpperCase() === "US" ? usEdgeModels : globalEdgeModels;
        const forecastTask = getOrFetchForecast(resort, env, {
          refresh: true,
          fetchFn: options?.fetchFn,
          edgeModels: resortEdgeModels ?? undefined,
          calibration: calibrationProfiles?.get(resort.slug) ?? null,
        });
        // Stations are a separate feed: refresh them in parallel even if the models fail.
        const observationsTask = hasSnotelStation(resort)
          ? getOrFetchObservations(resort, env, {
              refresh: true,
              fetchFn: options?.fetchFn,
            })
          : null;

        const [forecast, observations] = observationsTask
          ? await Promise.allSettled([forecastTask, observationsTask])
          : [await Promise.allSettled([forecastTask]).then(([res]) => res), null];

        if (observations?.status === "rejected") throw observations.reason;
        if (forecast.status === "rejected") throw forecast.reason;
        if (forecast.value.provenance.cacheStatus !== "live") {
          throw new Error(`Models unavailable for ${resort.slug}; kept the earlier forecast`);
        }
        if (env.DB && resortEdgeModels) {
          await archiveForecastLedger(
            env,
            forecast.value,
            resortEdgeModels.shortHorizon.version,
            resortEdgeModels.multiHorizon.version,
          );
        }
        return resort.slug;
      }),
    );

    results.forEach((res, idx) => {
      const slug = batch[idx]?.slug ?? "unknown";
      if (res.status === "fulfilled") {
        refreshed.push(slug);
      } else {
        failed.push(slug);
      }
    });
  }

  return { refreshed, failed };
}

export async function refreshFeaturedResorts(
  env: Env,
  options?: { fetchFn?: FetcherLike; batchSize?: number },
): Promise<{
  refreshed: string[];
  failed: string[];
}> {
  const featured = RESORTS_CATALOG.filter((r) => r.featured);
  return refreshResortBatch(featured, env, options);
}

export async function refreshSnotelResorts(
  env: Env,
  options?: { fetchFn?: FetcherLike; batchSize?: number; excludeSlugs?: Set<string> },
): Promise<{
  refreshed: string[];
  failed: string[];
}> {
  const snotelResorts = RESORTS_CATALOG.filter(
    (r) => hasSnotelStation(r) && !options?.excludeSlugs?.has(r.slug),
  );
  return refreshResortBatch(snotelResorts, env, options);
}

/** Resorts with no SNOTEL station, in any country. */
export async function refreshModelOnlyResorts(
  env: Env,
  options?: { fetchFn?: FetcherLike; batchSize?: number; excludeSlugs?: Set<string> },
): Promise<{
  refreshed: string[];
  failed: string[];
}> {
  const modelOnlyResorts = RESORTS_CATALOG.filter(
    (r) => !hasSnotelStation(r) && !options?.excludeSlugs?.has(r.slug),
  );
  return refreshResortBatch(modelOnlyResorts, env, options);
}

export const FORECAST_REFRESH_CRON = "0 */2 * * *";
export const TRAVEL_REFRESH_CRON = "*/5 * * * *";

export interface ScheduledDeps {
  refreshFeaturedResorts: typeof refreshFeaturedResorts;
  refreshSnotelResorts: typeof refreshSnotelResorts;
  refreshModelOnlyResorts: typeof refreshModelOnlyResorts;
  scoreClosedLedgerEntries: typeof scoreClosedLedgerEntries;
  refreshCaltransChainSnapshot: typeof refreshCaltransChainSnapshot;
  refreshCaltransNwsSnapshot: typeof refreshCaltransNwsSnapshot;
  refreshUdotTravelSnapshots: typeof refreshUdotTravelSnapshots;
  refreshCdotNwsSnapshot: typeof refreshCdotNwsSnapshot;
}

const defaultScheduledDeps: ScheduledDeps = {
  refreshFeaturedResorts,
  refreshSnotelResorts,
  refreshModelOnlyResorts,
  scoreClosedLedgerEntries,
  refreshCaltransChainSnapshot,
  refreshCaltransNwsSnapshot,
  refreshUdotTravelSnapshots,
  refreshCdotNwsSnapshot,
};

async function refreshForecasts(env: Env, deps: ScheduledDeps): Promise<void> {
  // A resort that failed is not retried in a later group: the next run asks again
  const featured = await deps.refreshFeaturedResorts(env);
  const seen = new Set([...featured.refreshed, ...featured.failed]);
  const snotel = await deps.refreshSnotelResorts(env, { excludeSlugs: seen });
  for (const slug of [...snotel.refreshed, ...snotel.failed]) seen.add(slug);
  await deps.refreshModelOnlyResorts(env, { excludeSlugs: seen });
}

async function refreshForecastsAndScore(env: Env, deps: ScheduledDeps): Promise<void> {
  try {
    await refreshForecasts(env, deps);
  } finally {
    // Neither job may cost the other its work
    await deps
      .scoreClosedLedgerEntries(env, { maxBatch: LEDGER_SCORE_BATCH_SIZE })
      .catch((error: unknown) => {
        console.warn("[ledger-scorer] run failed", {
          error: error instanceof Error ? error.message : String(error),
        });
      });
  }
}

async function refreshTravelSnapshots(env: Env, deps: ScheduledDeps): Promise<void> {
  // Best-effort travel snapshot refresh; isolate Caltrans, UDOT, and CDOT/NWS failures.
  await Promise.allSettled([
    deps.refreshCaltransChainSnapshot(env),
    deps.refreshCaltransNwsSnapshot(env),
    deps.refreshUdotTravelSnapshots(env),
    deps.refreshCdotNwsSnapshot(env),
  ]);
}

export async function runScheduled(
  controller: Pick<ScheduledController, "cron">,
  env: Env,
  deps: ScheduledDeps = defaultScheduledDeps,
): Promise<void> {
  if (controller.cron === TRAVEL_REFRESH_CRON) {
    await refreshTravelSnapshots(env, deps);
    return;
  }
  await refreshForecastsAndScore(env, deps);
}
