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
    resolveEdgeModels?: () => Promise<RegionalEdgeModels | undefined>;
    cacheKey?: string;
    recordRun?: boolean;
    persistToR2?: boolean;
  },
): Promise<ForecastResponse> {
  const cacheKey = options?.cacheKey ?? resort.slug;
  const isSyntheticPoint = resort.slug.startsWith("point-");
  const shouldPersistToR2 = options?.persistToR2 ?? !isSyntheticPoint;
  const shouldRecordRun = options?.recordRun ?? !isSyntheticPoint;

  if (!options?.refresh) {
    const cached = await getCachedForecast(env, cacheKey, { readFromR2: shouldPersistToR2 });
    if (cached) {
      return cached;
    }
  }

  let resolvedEdgeModels: RegionalEdgeModels | Promise<RegionalEdgeModels | undefined> | undefined =
    options?.edgeModels;
  if (!resolvedEdgeModels && options?.resolveEdgeModels) {
    resolvedEdgeModels = options.resolveEdgeModels();
  } else if (!resolvedEdgeModels && env.FORECAST_BUCKET && options?.edgeModelsByCountry) {
    const regionKey = resort.country.trim().toUpperCase() === "US" ? "US" : "GLOBAL";
    let pending = options.edgeModelsByCountry.get(regionKey);
    if (!pending) {
      pending = loadEdgeModelsForCountry(env.FORECAST_BUCKET, resort.country);
      options.edgeModelsByCountry.set(regionKey, pending);
    }
    resolvedEdgeModels = pending;
  }

  const forecast = await generateResortForecast(resort, env, {
    fetchFn: options?.fetchFn,
    edgeModels: resolvedEdgeModels,
  });

  // A failed `refresh` or a slow concurrent miss must never replace an unexpired real forecast.
  if (forecast.provenance.cacheStatus === "fallback") {
    const cached = await getCachedForecast(env, cacheKey, { readFromR2: shouldPersistToR2 });
    if (cached && cached.provenance.cacheStatus !== "fallback") {
      return cached;
    }
  }

  const persistTasks: Promise<unknown>[] = [
    putCachedForecast(env, cacheKey, forecast, { writeToR2: shouldPersistToR2 }),
  ];
  if (shouldRecordRun) {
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
  } else {
    // Only live observations are cached, so an unexpired copy beats synthetic station estimates.
    const cached = await getCachedObservations(env, resort.slug);
    if (cached) {
      return { observations: cached, live: true };
    }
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
