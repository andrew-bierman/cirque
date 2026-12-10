import { RESORTS_CATALOG } from "@cirque/contracts";
import { createApp } from "./app";
import type { FetcherLike } from "./pipeline/fetch-types";
import { getOrFetchForecast, getOrFetchObservations } from "./pipeline/service";
import type { Env } from "./types";

export const app = createApp();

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

  const results = await Promise.allSettled(
    featured.map(async (resort) => {
      await getOrFetchForecast(resort, env, {
        refresh: true,
        fetchFn: options?.fetchFn,
      });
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
    ctx.waitUntil(refreshFeaturedResorts(env));
  },
};
