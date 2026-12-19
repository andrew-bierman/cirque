import type { ForecastResponse, ObservationsResponse, Resort } from "@cirque/contracts";
import type { RegionalEdgeModels } from "@cirque/weather-core";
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
  options?: {
    refresh?: boolean;
    fetchFn?: FetcherLike;
    waitUntil?: (p: Promise<unknown>) => void;
    edgeModels?: RegionalEdgeModels;
  },
): Promise<ForecastResponse> {
  if (!options?.refresh) {
    const cached = await getCachedForecast(env, resort.slug);
    if (cached) {
      return cached;
    }
  }

  const forecast = await generateResortForecast(resort, env, {
    fetchFn: options?.fetchFn,
    edgeModels: options?.edgeModels,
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

export async function getOrFetchObservationsWithStatus(
  resort: Resort,
  env: Env,
  options?: { refresh?: boolean; fetchFn?: FetcherLike },
): Promise<{ observations: ObservationsResponse; live: boolean }> {
  if (!options?.refresh) {
    const cached = await getCachedObservations(env, resort.slug);
    if (cached) {
      return { observations: cached, live: true };
    }
  }

  const { observations, live } = await fetchResortObservations(resort, {
    fetchFn: options?.fetchFn,
  });

  if (live) {
    await putCachedObservations(env, resort.slug, observations);
  }

  return { observations, live };
}

export async function getOrFetchObservations(
  resort: Resort,
  env: Env,
  options?: { refresh?: boolean; fetchFn?: FetcherLike },
): Promise<ObservationsResponse> {
  const { observations } = await getOrFetchObservationsWithStatus(resort, env, options);
  return observations;
}
