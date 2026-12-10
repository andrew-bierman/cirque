import type { ForecastResponse, ObservationsResponse, Resort } from "@cirque/contracts";
import {
  getCachedForecast,
  getCachedObservations,
  putCachedForecast,
  putCachedObservations,
  recordForecastRun,
} from "../storage/cache";
import type { Env } from "../types";
import type { FetcherLike } from "./fetch-types";
import { generateResortForecast } from "./forecast";
import { fetchResortObservations } from "./snotel";

export async function getOrFetchForecast(
  resort: Resort,
  env: Env,
  options?: { refresh?: boolean; fetchFn?: FetcherLike; waitUntil?: (p: Promise<unknown>) => void },
): Promise<ForecastResponse> {
  if (!options?.refresh) {
    const cached = await getCachedForecast(env, resort.slug);
    if (cached) {
      return cached;
    }
  }

  const forecast = await generateResortForecast(resort, env, {
    fetchFn: options?.fetchFn,
  });

  const persistTask = Promise.all([
    putCachedForecast(env, resort.slug, forecast),
    recordForecastRun(env, forecast),
  ]);

  if (options?.waitUntil) {
    options.waitUntil(persistTask);
  } else {
    await persistTask;
  }

  return forecast;
}

export async function getOrFetchObservations(
  resort: Resort,
  env: Env,
  options?: { refresh?: boolean; fetchFn?: FetcherLike },
): Promise<ObservationsResponse> {
  if (!options?.refresh) {
    const cached = await getCachedObservations(env, resort.slug);
    if (cached) {
      return cached;
    }
  }

  const { observations, live } = await fetchResortObservations(resort, {
    fetchFn: options?.fetchFn,
  });

  if (live) {
    await putCachedObservations(env, resort.slug, observations);
  }

  return observations;
}
