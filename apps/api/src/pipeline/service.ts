import type { ForecastResponse, ObservationsResponse, Resort } from "@cirque/contracts";
import {
  ForecastUnavailableError,
  type OnlineCalibrationProfile,
  type RegionalEdgeModels,
  hasSnotelStation,
  loadEdgeModelsForCountry,
  withRecentReadingsOnly,
} from "@cirque/weather-core";
import {
  getCachedForecast,
  getCachedObservations,
  getKeptForecast,
  getLastRealForecast,
  getResortCalibrationProfile,
  getSavedObservations,
  hasRecentForecastFailure,
  keepLastForecast,
  putCachedForecast,
  putCachedObservations,
  recordForecastFailure,
  recordForecastRun,
} from "../storage/cache";
import type { Env } from "../types";
import type { FetcherLike } from "./fetch-types";
import { generateResortForecast } from "./forecast";
import { fetchResortObservations } from "./snotel";

/** How old a forecast may be before we say "unavailable" instead of showing it. */
export const MAX_STALE_FORECAST_AGE_MS = 12 * 3600_000;

const DEFAULT_FETCH_COALESCE_KEY = {};
const inFlightForecasts = new WeakMap<object, Map<string, Promise<ForecastResponse>>>();

/**
 * Returns an unexpired forecast, else a live one, else the last real one made within
 * `MAX_STALE_FORECAST_AGE_MS`, marked `stale`. Rejects with `ForecastUnavailableError` when there
 * is none. Only live forecasts are ever stored.
 */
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
    calibration?: OnlineCalibrationProfile | null;
    cacheKey?: string;
    recordRun?: boolean;
    persistToR2?: boolean;
  },
): Promise<ForecastResponse> {
  const cacheKey = options?.cacheKey ?? resort.slug;
  const isSyntheticPoint = resort.slug.startsWith("point-");
  const shouldPersistToR2 = options?.persistToR2 ?? !isSyntheticPoint;

  if (!options?.refresh) {
    const cached = await getCachedForecast(env, cacheKey, { readFromR2: shouldPersistToR2 });
    if (cached) {
      return cached;
    }

    // Coalesce concurrent cache misses for the same resort/fetcher so stampeding requests
    // don't fan out duplicate Open-Meteo / D1 / R2 work.
    const fetcherScope: object = (options?.fetchFn as object | undefined) ?? DEFAULT_FETCH_COALESCE_KEY;
    let scopeMap = inFlightForecasts.get(fetcherScope);
    if (!scopeMap) {
      scopeMap = new Map();
      inFlightForecasts.set(fetcherScope, scopeMap);
    }
    const existing = scopeMap.get(cacheKey);
    if (existing) {
      return existing;
    }

    const pending = resolveForecastMiss(resort, env, cacheKey, isSyntheticPoint, shouldPersistToR2, options)
      .finally(() => {
        if (scopeMap.get(cacheKey) === pending) {
          scopeMap.delete(cacheKey);
        }
      });
    scopeMap.set(cacheKey, pending);
    return pending;
  }

  return resolveForecastMiss(resort, env, cacheKey, isSyntheticPoint, shouldPersistToR2, options);
}

async function resolveForecastMiss(
  resort: Resort,
  env: Env,
  cacheKey: string,
  isSyntheticPoint: boolean,
  shouldPersistToR2: boolean,
  options?: {
    refresh?: boolean;
    fetchFn?: FetcherLike;
    waitUntil?: (p: Promise<unknown>) => void;
    edgeModels?: RegionalEdgeModels;
    edgeModelsByCountry?: Map<string, Promise<RegionalEdgeModels>>;
    resolveEdgeModels?: () => Promise<RegionalEdgeModels | undefined>;
    calibration?: OnlineCalibrationProfile | null;
    cacheKey?: string;
    recordRun?: boolean;
    persistToR2?: boolean;
  },
): Promise<ForecastResponse> {
  const shouldRecordRun = options?.recordRun ?? !isSyntheticPoint;

  const lastRealOrThrow = async (error: ForecastUnavailableError): Promise<ForecastResponse> => {
    const lastReal = shouldPersistToR2
      ? await getLastRealForecast(env, cacheKey, MAX_STALE_FORECAST_AGE_MS)
      : await getKeptForecast(cacheKey, MAX_STALE_FORECAST_AGE_MS);
    if (!lastReal) throw error;
    return lastReal;
  };

  if (!options?.refresh && (await hasRecentForecastFailure(cacheKey))) {
    return lastRealOrThrow(new ForecastUnavailableError(resort.slug, "recent_failure"));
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

  const resolvedCalibration: OnlineCalibrationProfile | undefined =
    options?.calibration !== undefined
      ? (options.calibration ?? undefined)
      : env.DB && !isSyntheticPoint && hasSnotelStation(resort)
        ? await getResortCalibrationProfile(env, resort.slug)
        : undefined;

  let forecast: ForecastResponse;
  try {
    forecast = await generateResortForecast(resort, env, {
      fetchFn: options?.fetchFn,
      edgeModels: resolvedEdgeModels,
      calibration: resolvedCalibration,
    });
  } catch (error) {
    if (!(error instanceof ForecastUnavailableError)) throw error;
    // A failed `refresh` or a slow concurrent miss must never replace an unexpired real forecast.
    const cached = await getCachedForecast(env, cacheKey, { readFromR2: shouldPersistToR2 });
    if (cached) return cached;
    console.warn("[cirque:forecast] models unavailable", {
      slug: resort.slug,
      reason: error.reason,
      cause: error.cause instanceof Error ? error.cause.message : undefined,
    });
    await recordForecastFailure(cacheKey);
    return lastRealOrThrow(error);
  }

  const persistTasks: Promise<unknown>[] = [
    putCachedForecast(env, cacheKey, forecast, { writeToR2: shouldPersistToR2 }),
  ];
  if (!shouldPersistToR2) {
    persistTasks.push(keepLastForecast(cacheKey, forecast, MAX_STALE_FORECAST_AGE_MS));
  }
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
      return { observations: withRecentReadingsOnly(cached, Date.now()), live: true };
    }
  }

  const { observations, live } = await fetchResortObservations(resort, {
    fetchFn: options?.fetchFn,
  });

  // An answer without a single reading never replaces readings we already hold
  const hasReadings = observations.stations.length > 0;
  if (live && (hasReadings || !observations.unavailableStations)) {
    await putCachedObservations(env, resort.slug, observations);
    return { observations, live };
  }

  const cached = await getCachedObservations(env, resort.slug);
  if (cached) {
    return { observations: withRecentReadingsOnly(cached, Date.now()), live: true };
  }
  const saved = await getSavedObservations(env, resort.slug);
  if (saved) {
    const recent = withRecentReadingsOnly(saved, Date.now());
    if (recent.stations.length > 0) return { observations: recent, live: false };
  }

  return { observations, live: false };
}

export async function getOrFetchObservations(
  resort: Resort,
  env: Env,
  options?: { refresh?: boolean; fetchFn?: FetcherLike },
): Promise<ObservationsResponse> {
  const { observations } = await getOrFetchObservationsWithStatus(resort, env, options);
  return observations;
}
