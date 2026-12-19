import { RESORTS_CATALOG, type Resort } from "@cirque/contracts";
import { createApp } from "./app";
import type { FetcherLike } from "./pipeline/fetch-types";
import { getOrFetchForecast, getOrFetchObservations } from "./pipeline/service";
import { loadEdgeModelsForCountry } from "./services/edge-ml";
import { scoreClosedLedgerEntries } from "./services/ledger-scorer";
import { refreshCaltransChainSnapshot } from "./services/travel-caltrans";
import { refreshUdotTravelSnapshots } from "./services/travel-udot";
import { archiveForecastLedger } from "./storage/cache";
import type { Env } from "./types";

const app = createApp();

const DEFAULT_REFRESH_BATCH_SIZE = 4;

async function refreshResortBatch(
  resorts: Resort[],
  env: Env,
  options?: { fetchFn?: FetcherLike; batchSize?: number },
): Promise<{
  refreshed: string[];
  failed: string[];
}> {
  const refreshed: string[] = [];
  const failed: string[] = [];
  const usEdgeModels =
    env.DB || env.FORECAST_BUCKET ? await loadEdgeModelsForCountry(env.FORECAST_BUCKET, "US") : null;
  const globalEdgeModels =
    env.DB || env.FORECAST_BUCKET ? await loadEdgeModelsForCountry(env.FORECAST_BUCKET, "CH") : null;
  const batchSize = Math.max(1, Math.floor(options?.batchSize ?? DEFAULT_REFRESH_BATCH_SIZE));

  for (let i = 0; i < resorts.length; i += batchSize) {
    const batch = resorts.slice(i, i + batchSize);
    const results = await Promise.allSettled(
      batch.map(async (resort) => {
        const resortEdgeModels =
          resort.country.trim().toUpperCase() === "US" ? usEdgeModels : globalEdgeModels;
        const forecast = await getOrFetchForecast(resort, env, {
          refresh: true,
          fetchFn: options?.fetchFn,
          edgeModels: resortEdgeModels ?? undefined,
        });
        if (env.DB && resortEdgeModels) {
          await archiveForecastLedger(env, forecast, resortEdgeModels.shortHorizon.version);
        }
        if (resort.stations.some((s) => s.network === "SNOTEL")) {
          await getOrFetchObservations(resort, env, {
            refresh: true,
            fetchFn: options?.fetchFn,
          });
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
    (r) => r.stations.some((s) => s.network === "SNOTEL") && !options?.excludeSlugs?.has(r.slug),
  );
  return refreshResortBatch(snotelResorts, env, options);
}

export async function refreshInternationalResorts(
  env: Env,
  options?: { fetchFn?: FetcherLike; batchSize?: number; excludeSlugs?: Set<string> },
): Promise<{
  refreshed: string[];
  failed: string[];
}> {
  const internationalResorts = RESORTS_CATALOG.filter(
    (r) => r.country.trim().toUpperCase() !== "US" && !options?.excludeSlugs?.has(r.slug),
  );
  return refreshResortBatch(internationalResorts, env, options);
}

export const FORECAST_REFRESH_CRON = "0 */3 * * *";
export const TRAVEL_REFRESH_CRON = "*/5 * * * *";

export interface ScheduledDeps {
  refreshFeaturedResorts: typeof refreshFeaturedResorts;
  refreshSnotelResorts: typeof refreshSnotelResorts;
  refreshInternationalResorts: typeof refreshInternationalResorts;
  scoreClosedLedgerEntries: typeof scoreClosedLedgerEntries;
  refreshCaltransChainSnapshot: typeof refreshCaltransChainSnapshot;
  refreshUdotTravelSnapshots: typeof refreshUdotTravelSnapshots;
}

const defaultScheduledDeps: ScheduledDeps = {
  refreshFeaturedResorts,
  refreshSnotelResorts,
  refreshInternationalResorts,
  scoreClosedLedgerEntries,
  refreshCaltransChainSnapshot,
  refreshUdotTravelSnapshots,
};

async function refreshForecastsAndScore(env: Env, deps: ScheduledDeps): Promise<void> {
  const { refreshed } = await deps.refreshFeaturedResorts(env);
  const seen = new Set(refreshed);
  const snotel = await deps.refreshSnotelResorts(env, { excludeSlugs: seen });
  for (const slug of snotel.refreshed) seen.add(slug);
  await deps.refreshInternationalResorts(env, { excludeSlugs: seen });
  try {
    await deps.scoreClosedLedgerEntries(env, { maxBatch: 50 });
  } catch {
    // Best-effort scoring: never fail scheduled forecast refreshes
  }
}

async function refreshTravelSnapshots(env: Env, deps: ScheduledDeps): Promise<void> {
  // Best-effort travel snapshot refresh; isolate Caltrans and UDOT failures.
  await Promise.allSettled([
    deps.refreshCaltransChainSnapshot(env),
    deps.refreshUdotTravelSnapshots(env),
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

export default {
  fetch: app.fetch,
  async scheduled(
    controller: ScheduledController,
    env: Env,
    ctx: ExecutionContext,
  ): Promise<void> {
    ctx.waitUntil(runScheduled(controller, env));
  },
};
