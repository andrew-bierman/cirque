import type { ForecastResponse, ObservationsResponse, Resort } from "@cirque/contracts";
import {
  ForecastUnavailableError,
  type OnlineCalibrationProfile,
  type RegionalEdgeModels,
  hasSnotelStation,
  loadEdgeModelsForCountry,
  withRecentReadingsOnly,
  perRequest,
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
const MAX_OBSERVATION_AGE_MS = 24 * 3600_000;

const DEFAULT_FETCH_COALESCE_KEY = {};
const observationEarliestExpiryMs = new WeakMap<ObservationsResponse, number>();

function getEarliestObservationExpiryMs(observations: ObservationsResponse): number {
  const cached = observationEarliestExpiryMs.get(observations);
  if (cached !== undefined) return cached;
  const stations = observations.stations;
  let earliest = Number.POSITIVE_INFINITY;
  for (let i = 0; i < stations.length; i += 1) {
    const parsed = Date.parse(stations[i]!.observedAt);
    if (!Number.isFinite(parsed)) {
      earliest = Number.NEGATIVE_INFINITY;
      break;
    }
    const expiry = parsed + MAX_OBSERVATION_AGE_MS;
    if (expiry < earliest) {
      earliest = expiry;
    }
  }
  observationEarliestExpiryMs.set(observations, earliest);
  return earliest;
}

function recentObservationsFast(
  observations: ObservationsResponse,
  nowMs: number,
): ObservationsResponse {
  if (observations.stations.length === 0) return observations;
  if (nowMs <= getEarliestObservationExpiryMs(observations)) return observations;
  return withRecentReadingsOnly(observations, nowMs);
}
const inFlightForecasts = perRequest(() => new WeakMap<object, Map<string, Promise<ForecastResponse>>>());
const inFlightObservations = perRequest(() => new WeakMap<
  object,
  Map<string, Promise<{ observations: ObservationsResponse; live: boolean }>>
>());

export function coalesceInFlight<T>(
  registry: WeakMap<object, Map<string, Promise<T>>>,
  fetchFn: FetcherLike | undefined,
  key: string,
  load: () => Promise<T>,
): Promise<T> {
  const fetcherScope: object = (fetchFn as object | undefined) ?? DEFAULT_FETCH_COALESCE_KEY;
  let scopeMap = registry.get(fetcherScope);
  if (!scopeMap) {
    scopeMap = new Map();
    registry.set(fetcherScope, scopeMap);
  }
  const existing = scopeMap.get(key);
  if (existing) {
    return existing;
  }
  const pending = load().finally(() => {
    if (scopeMap.get(key) === pending) {
      scopeMap.delete(key);
    }
  });
  scopeMap.set(key, pending);
  return pending;
}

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
    const cached = await getCachedForecast(env, cacheKey, {
      readFromR2: shouldPersistToR2,
      waitUntil: options?.waitUntil,
    });
    if (cached) {
      return cached;
    }

    // Coalesce concurrent cache misses for the same resort/fetcher so stampeding requests
    // don't fan out duplicate Open-Meteo / D1 / R2 work.
    return coalesceInFlight(inFlightForecasts(), options?.fetchFn, cacheKey, () =>
      resolveForecastMiss(resort, env, cacheKey, isSyntheticPoint, shouldPersistToR2, options),
    );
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
    const regionKey =
      resort.country === "US" || resort.country.trim().toUpperCase() === "US" ? "US" : "GLOBAL";
    let pending = options.edgeModelsByCountry.get(regionKey);
    if (!pending) {
      pending = loadEdgeModelsForCountry(env.FORECAST_BUCKET, resort.country);
      options.edgeModelsByCountry.set(regionKey, pending);
    }
    resolvedEdgeModels = pending;
  }

  // Overlap D1 online calibration lookup with Open-Meteo fetch + R2 ML weights inside generateResortForecast.
  const resolvedCalibration:
    | OnlineCalibrationProfile
    | Promise<OnlineCalibrationProfile | undefined>
    | undefined =
    options?.calibration !== undefined
      ? (options.calibration ?? undefined)
      : env.DB && !isSyntheticPoint && hasSnotelStation(resort)
        ? getResortCalibrationProfile(env, resort.slug)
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
    const cached = await getCachedForecast(env, cacheKey, {
      readFromR2: shouldPersistToR2,
      waitUntil: options?.waitUntil,
    });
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
  options?: { refresh?: boolean; fetchFn?: FetcherLike; waitUntil?: (p: Promise<unknown>) => void },
): Promise<{ observations: ObservationsResponse; live: boolean }> {
  if (!options?.refresh) {
    const cached = await getCachedObservations(env, resort.slug, {
      waitUntil: options?.waitUntil,
    });
    if (cached) {
      return { observations: recentObservationsFast(cached, Date.now()), live: true };
    }
    return coalesceInFlight(inFlightObservations(), options?.fetchFn, resort.slug, () =>
      resolveObservationsMiss(resort, env, options?.fetchFn, options?.waitUntil),
    );
  }

  return resolveObservationsMiss(resort, env, options?.fetchFn, options?.waitUntil);
}

async function resolveObservationsMiss(
  resort: Resort,
  env: Env,
  fetchFn?: FetcherLike,
  waitUntil?: (p: Promise<unknown>) => void,
): Promise<{ observations: ObservationsResponse; live: boolean }> {
  const { observations, live } = await fetchResortObservations(resort, {
    fetchFn,
  });

  // An answer without a single reading never replaces readings we already hold
  const hasReadings = observations.stations.length > 0;
  if (live && (hasReadings || !observations.unavailableStations)) {
    const persistTask = putCachedObservations(env, resort.slug, observations);
    if (waitUntil) {
      waitUntil(persistTask);
    } else {
      await persistTask;
    }
    return { observations, live };
  }

  const cached = await getCachedObservations(env, resort.slug, { waitUntil });
  if (cached) {
    return { observations: recentObservationsFast(cached, Date.now()), live: true };
  }
  const saved = await getSavedObservations(env, resort.slug);
  if (saved) {
    const recent = recentObservationsFast(saved, Date.now());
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
