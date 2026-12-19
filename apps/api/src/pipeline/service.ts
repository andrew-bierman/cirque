import type { ForecastResponse, ObservationsResponse, Resort } from "@cirque/contracts";
import { type RegionalEdgeModels, loadEdgeModelsForCountry } from "@cirque/weather-core";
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
    edgeModelsByCountry?: Map<string, Promise<RegionalEdgeModels>>;
    cacheKey?: string;
    recordRun?: boolean;
  },
): Promise<ForecastResponse> {
  const cacheKey = options?.cacheKey ?? resort.slug;
  if (!options?.refresh) {
    const cached = await getCachedForecast(env, cacheKey);
    if (cached) {
      return cached;
    }
  }

  let resolvedEdgeModels = options?.edgeModels;
  if (!resolvedEdgeModels && env.FORECAST_BUCKET && options?.edgeModelsByCountry) {
    const countryKey = resort.country.toUpperCase();
    let pending = options.edgeModelsByCountry.get(countryKey);
    if (!pending) {
      pending = loadEdgeModelsForCountry(env.FORECAST_BUCKET, resort.country);
      options.edgeModelsByCountry.set(countryKey, pending);
    }
    resolvedEdgeModels = await pending;
  }

  const forecast = await generateResortForecast(resort, env, {
    fetchFn: options?.fetchFn,
    edgeModels: resolvedEdgeModels,
  });

  const persistTasks: Promise<unknown>[] = [putCachedForecast(env, cacheKey, forecast)];
  if (options?.recordRun !== false) {
    persistTasks.push(recordForecastRun(env, forecast));
  }
  const persistTask = Promise.all(persistTasks);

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
