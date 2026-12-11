import { RESORTS_CATALOG } from "@cirque/contracts";
import { createApp } from "./app";
import type { FetcherLike } from "./pipeline/fetch-types";
import { getOrFetchForecast, getOrFetchObservations } from "./pipeline/service";
import { loadEdgeModelV3 } from "./services/edge-ml";
import { scoreClosedLedgerEntries } from "./services/ledger-scorer";
import { archiveForecastLedger } from "./storage/cache";
import type { Env } from "./types";

export const app = createApp();
export {
  EDGE_SW_CACHE_CONTROL,
  computeEtag,
  matchesIfNoneMatch,
  respondWithConditionalJson,
} from "./routes/http-cache";

export async function refreshFeaturedResorts(
  env: Env,
  options?: { fetchFn?: FetcherLike },
): Promise<{
  refreshed: string[];
  failed: string[];
}> {
  const featured = RESORTS_CATALOG.filter((r) => r.featured);
  const refreshed: string[] = [];
  const failed: string[] = [];
  const edgeModel = env.DB ? await loadEdgeModelV3(env.FORECAST_BUCKET) : null;

  const results = await Promise.allSettled(
    featured.map(async (resort) => {
      const forecast = await getOrFetchForecast(resort, env, {
        refresh: true,
        fetchFn: options?.fetchFn,
      });
      if (env.DB && edgeModel) {
        await archiveForecastLedger(env, forecast, edgeModel.version);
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
    const slug = featured[idx]?.slug ?? "unknown";
    if (res.status === "fulfilled") {
      refreshed.push(slug);
    } else {
      failed.push(slug);
    }
  });

  return { refreshed, failed };
}

export default {
  fetch: app.fetch,
  async scheduled(
    _controller: ScheduledController,
    env: Env,
    ctx: ExecutionContext,
  ): Promise<void> {
    ctx.waitUntil(
      (async () => {
        await refreshFeaturedResorts(env);
        try {
          await scoreClosedLedgerEntries(env);
        } catch {
          // Best-effort scoring: never fail scheduled forecast refreshes
        }
      })(),
    );
  },
};
