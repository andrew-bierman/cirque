import {
  type AlertsResponse,
  AlertsResponseSchema,
  type ForecastCacheStatus,
  type ForecastResponse,
  ForecastResponseSchema,
  type ObservationsResponse,
  ObservationsResponseSchema,
} from "@cirque/contracts";
import type { z } from "zod";
import type { Env } from "../types";
import { clearCalibrationMemoryCache } from "./calibration";

interface MemoryEntry<T> {
  value: T;
  expiresAt: number;
}

interface StoredEnvelope<T> {
  storedAt: number;
  ttlMs?: number;
  expiresAt?: number;
  /** Set on station copies whose unreported values are named in `missing`. */
  marksMissing?: true;
  data: T;
}

/**
 * Exceeds the 2-hour `FORECAST_REFRESH_CRON` cadence with a 30-minute overlap buffer so all
 * 40 resorts stay warm in R2 between scheduled runs instead of expiring simultaneously.
 */
export const FORECAST_TTL_MS = 150 * 60 * 1000;
/** How long a failed upstream call is remembered, to spare the weather models. */
export const FORECAST_FAILURE_TTL_MS = 2 * 60 * 1000;
const OBSERVATIONS_TTL_MS = 15 * 60 * 1000;
const ALERTS_TTL_MS = 15 * 60 * 1000;
export const MAX_MEMORY_FORECAST_ENTRIES = 64;
export const MAX_MEMORY_CACHE_ENTRIES = 256;

function setBoundedMemoryEntry<T>(
  map: Map<string, MemoryEntry<T>>,
  key: string,
  entry: MemoryEntry<T>,
  now: number,
  maxEntries: number = MAX_MEMORY_CACHE_ENTRIES,
): void {
  map.delete(key);
  if (map.size >= maxEntries) {
    for (const [k, existing] of map) {
      if (existing.expiresAt <= now) {
        map.delete(k);
      }
    }
    while (map.size >= maxEntries) {
      const oldestKey = map.keys().next().value;
      if (oldestKey === undefined) break;
      map.delete(oldestKey);
    }
  }
  map.set(key, entry);
}

function resolveEnvelopeExpiresAt(envelope: StoredEnvelope<unknown>, defaultTtlMs: number): number {
  if (typeof envelope.expiresAt === "number" && Number.isFinite(envelope.expiresAt)) {
    return envelope.expiresAt;
  }
  if (typeof envelope.storedAt === "number" && Number.isFinite(envelope.storedAt)) {
    const ttlMs =
      typeof envelope.ttlMs === "number" && Number.isFinite(envelope.ttlMs) && envelope.ttlMs >= 0
        ? envelope.ttlMs
        : defaultTtlMs;
    return envelope.storedAt + ttlMs;
  }
  return -1;
}

function withCacheStatus(
  forecast: ForecastResponse,
  cacheStatus: ForecastCacheStatus,
): ForecastResponse {
  return { ...forecast, provenance: { ...forecast.provenance, cacheStatus } };
}

/** Parses a stored forecast. Made-up `fallback` copies written by older versions count as missing. */
function parseRealForecast(raw: unknown): ForecastResponse | null {
  const parsed = ForecastResponseSchema.safeParse(raw);
  return parsed.success && parsed.data.provenance.cacheStatus !== "fallback" ? parsed.data : null;
}

async function readForecastEnvelope(
  env: Env,
  slug: string,
): Promise<{ envelope: StoredEnvelope<unknown>; forecast: ForecastResponse } | null> {
  if (!env.FORECAST_BUCKET) return null;
  const key = `forecasts/${slug}.json`;
  try {
    const obj = await env.FORECAST_BUCKET.get(key);
    const envelope = obj ? ((await obj.json()) as StoredEnvelope<unknown> | null) : null;
    const forecast = parseRealForecast(envelope?.data);
    return envelope && forecast ? { envelope, forecast } : null;
  } catch (error) {
    warnStorageFailure("r2.get", error, { kind: "forecast", slug, key });
    return null;
  }
}

const memoryForecastCache = new Map<string, MemoryEntry<ForecastResponse>>();
const memoryLastForecasts = new Map<string, MemoryEntry<ForecastResponse>>();
const memoryForecastFailures = new Map<string, MemoryEntry<true>>();
const memoryObservationsCache = new Map<string, MemoryEntry<ObservationsResponse>>();
const memoryAlertsCache = new Map<string, MemoryEntry<AlertsResponse>>();

export function warnStorageFailure(
  operation: string,
  error: unknown,
  context?: Record<string, unknown>,
): void {
  const message = error instanceof Error ? error.message : String(error);
  console.warn(`[cirque:storage] ${operation} failed`, {
    ...context,
    error: message,
  });
}

function getDefaultCacheApi(): Cache | null {
  try {
    const maybeCaches = (globalThis as unknown as { caches?: { default?: Cache } }).caches;
    return maybeCaches?.default ?? null;
  } catch (error) {
    warnStorageFailure("cache_api.access", error);
    return null;
  }
}

export const CACHE_KINDS = [
  "forecast",
  "forecast-failure",
  "forecast-last",
  "observations",
  "alerts",
] as const;

export function buildCacheUrl(kind: (typeof CACHE_KINDS)[number], slug: string): string {
  return `https://cache.cirque.internal/v1/${kind}/${encodeURIComponent(slug)}`;
}

export function clearInMemoryCaches(): void {
  memoryForecastCache.clear();
  memoryLastForecasts.clear();
  memoryForecastFailures.clear();
  memoryObservationsCache.clear();
  memoryAlertsCache.clear();
  clearCalibrationMemoryCache();
}

export async function getCachedForecast(
  env: Env,
  slug: string,
  options?: { readFromR2?: boolean },
): Promise<ForecastResponse | null> {
  const now = Date.now();

  if (options?.readFromR2 !== false) {
    const stored = await readForecastEnvelope(env, slug);
    if (stored && now < resolveEnvelopeExpiresAt(stored.envelope, FORECAST_TTL_MS)) {
      return withCacheStatus(stored.forecast, "hit");
    }
  }

  const cacheApi = getDefaultCacheApi();
  if (cacheApi) {
    try {
      const match = await cacheApi.match(buildCacheUrl("forecast", slug));
      const forecast = match ? parseRealForecast(await match.json()) : null;
      if (forecast) return withCacheStatus(forecast, "hit");
    } catch (error) {
      warnStorageFailure("cache_api.match", error, { kind: "forecast", slug });
    }
  }

  const mem = memoryForecastCache.get(slug);
  if (mem && mem.expiresAt > now) {
    memoryForecastCache.delete(slug);
    memoryForecastCache.set(slug, mem);
    return withCacheStatus(mem.value, "hit");
  }
  if (mem) {
    memoryForecastCache.delete(slug);
  }

  return null;
}

/** The last real forecast in the bucket, marked `stale`, if it was made within `maxAgeMs`. */
export async function getLastRealForecast(
  env: Env,
  slug: string,
  maxAgeMs: number,
): Promise<ForecastResponse | null> {
  const stored = await readForecastEnvelope(env, slug);
  if (!stored) return null;
  const ageMs = Date.now() - Date.parse(stored.forecast.provenance.generatedAt);
  return ageMs <= maxAgeMs ? withCacheStatus(stored.forecast, "stale") : null;
}

/**
 * Keeps a real forecast that never goes to the bucket (any point on the map) for `maxAgeMs`, in the
 * edge cache and memory only, so an outage can still fall back to it.
 */
export async function keepLastForecast(
  key: string,
  forecast: ForecastResponse,
  maxAgeMs: number,
): Promise<void> {
  const now = Date.now();
  setBoundedMemoryEntry(
    memoryLastForecasts,
    key,
    { value: forecast, expiresAt: now + maxAgeMs },
    now,
    MAX_MEMORY_FORECAST_ENTRIES,
  );
  try {
    await getDefaultCacheApi()?.put(
      buildCacheUrl("forecast-last", key),
      Response.json(forecast, {
        headers: { "cache-control": `public, max-age=${Math.floor(maxAgeMs / 1000)}` },
      }),
    );
  } catch (error) {
    warnStorageFailure("cache_api.put", error, { kind: "forecast-last", slug: key });
  }
}

/** The copy kept by `keepLastForecast`, marked `stale`, if it was made within `maxAgeMs`. */
export async function getKeptForecast(
  key: string,
  maxAgeMs: number,
): Promise<ForecastResponse | null> {
  let kept = memoryLastForecasts.get(key)?.value ?? null;
  try {
    const match = await getDefaultCacheApi()?.match(buildCacheUrl("forecast-last", key));
    // Another isolate may have stored a newer copy than this one remembers
    if (match) kept = parseRealForecast(await match.json()) ?? kept;
  } catch (error) {
    warnStorageFailure("cache_api.match", error, { kind: "forecast-last", slug: key });
  }
  return kept && Date.now() - Date.parse(kept.provenance.generatedAt) <= maxAgeMs
    ? withCacheStatus(kept, "stale")
    : null;
}

/** Remembers that the models just failed for `key`. Never touches the bucket. */
export async function recordForecastFailure(key: string): Promise<void> {
  const now = Date.now();
  setBoundedMemoryEntry(
    memoryForecastFailures,
    key,
    { value: true, expiresAt: now + FORECAST_FAILURE_TTL_MS },
    now,
  );
  try {
    await getDefaultCacheApi()?.put(
      buildCacheUrl("forecast-failure", key),
      Response.json(
        { failedAt: now },
        { headers: { "cache-control": `public, max-age=${FORECAST_FAILURE_TTL_MS / 1000}` } },
      ),
    );
  } catch (error) {
    warnStorageFailure("cache_api.put", error, { kind: "forecast-failure", slug: key });
  }
}

export async function hasRecentForecastFailure(key: string): Promise<boolean> {
  const remembered = memoryForecastFailures.get(key);
  if (remembered && remembered.expiresAt > Date.now()) return true;
  try {
    const match = await getDefaultCacheApi()?.match(buildCacheUrl("forecast-failure", key));
    if (!match) return false;
    const { failedAt } = (await match.json()) as { failedAt?: unknown };
    return typeof failedAt === "number" && Date.now() < failedAt + FORECAST_FAILURE_TTL_MS;
  } catch (error) {
    warnStorageFailure("cache_api.match", error, { kind: "forecast-failure", slug: key });
    return false;
  }
}

export async function putCachedForecast(
  env: Env,
  slug: string,
  forecast: ForecastResponse,
  options?: { writeToR2?: boolean },
): Promise<void> {
  const now = Date.now();
  const ttlMs = FORECAST_TTL_MS;

  setBoundedMemoryEntry(
    memoryForecastCache,
    slug,
    {
      value: forecast,
      expiresAt: now + ttlMs,
    },
    now,
    MAX_MEMORY_FORECAST_ENTRIES,
  );

  if (options?.writeToR2 !== false && env.FORECAST_BUCKET) {
    try {
      const envelope: StoredEnvelope<ForecastResponse> = {
        storedAt: now,
        ttlMs,
        expiresAt: now + ttlMs,
        data: forecast,
      };
      await env.FORECAST_BUCKET.put(`forecasts/${slug}.json`, JSON.stringify(envelope), {
        httpMetadata: { contentType: "application/json" },
      });
    } catch (error) {
      warnStorageFailure("r2.put", error, { kind: "forecast", slug, key: `forecasts/${slug}.json` });
    }
  }

  const cacheApi = getDefaultCacheApi();
  if (cacheApi) {
    try {
      const maxAgeSec = Math.floor(ttlMs / 1000);
      await cacheApi.put(
        buildCacheUrl("forecast", slug),
        new Response(JSON.stringify(forecast), {
          headers: {
            "content-type": "application/json",
            "cache-control": `public, max-age=${maxAgeSec}`,
          },
        }),
      );
    } catch (error) {
      warnStorageFailure("cache_api.put", error, { kind: "forecast", slug });
    }
  }
}


/** Older versions stored typical values for unreported readings without saying so. */
function hidesMissingReadings(
  kind: "observations" | "alerts",
  envelope: StoredEnvelope<unknown>,
): boolean {
  return kind === "observations" && envelope.marksMissing !== true;
}

async function getCachedResource<T>(params: {
  env: Env;
  kind: "observations" | "alerts";
  slug: string;
  ttlMs: number;
  schema: z.ZodType<T>;
  memoryMap: Map<string, MemoryEntry<T>>;
}): Promise<T | null> {
  const { env, kind, slug, ttlMs, schema, memoryMap } = params;
  const now = Date.now();
  const r2Key = `${kind}/${slug}.json`;

  if (env.FORECAST_BUCKET) {
    try {
      const obj = await env.FORECAST_BUCKET.get(r2Key);
      if (obj) {
        const envelope = (await obj.json()) as StoredEnvelope<unknown>;
        if (envelope && now - envelope.storedAt < ttlMs && !hidesMissingReadings(kind, envelope)) {
          const parsed = schema.safeParse(envelope.data);
          if (parsed.success) return parsed.data;
        }
      }
    } catch (error) {
      warnStorageFailure("r2.get", error, { kind, slug, key: r2Key });
    }
  }

  const cacheApi = getDefaultCacheApi();
  if (cacheApi) {
    try {
      const match = await cacheApi.match(buildCacheUrl(kind, slug));
      if (match) {
        const parsed = schema.safeParse(await match.json());
        if (parsed.success) return parsed.data;
      }
    } catch (error) {
      warnStorageFailure("cache_api.match", error, { kind, slug });
    }
  }

  const mem = memoryMap.get(slug);
  if (mem && mem.expiresAt > now) {
    memoryMap.delete(slug);
    memoryMap.set(slug, mem);
    return mem.value;
  }
  if (mem) {
    memoryMap.delete(slug);
  }
  return null;
}

async function putCachedResource<T>(params: {
  env: Env;
  kind: "observations" | "alerts";
  slug: string;
  ttlMs: number;
  value: T;
  memoryMap: Map<string, MemoryEntry<T>>;
}): Promise<void> {
  const { env, kind, slug, ttlMs, value, memoryMap } = params;
  const now = Date.now();
  setBoundedMemoryEntry(
    memoryMap,
    slug,
    {
      value,
      expiresAt: now + ttlMs,
    },
    now,
  );

  if (env.FORECAST_BUCKET) {
    try {
      await env.FORECAST_BUCKET.put(
        `${kind}/${slug}.json`,
        JSON.stringify({
          storedAt: now,
          ...(kind === "observations" ? { marksMissing: true } : {}),
          data: value,
        }),
        {
          httpMetadata: { contentType: "application/json" },
        },
      );
    } catch (error) {
      warnStorageFailure("r2.put", error, { kind, slug, key: `${kind}/${slug}.json` });
    }
  }

  const cacheApi = getDefaultCacheApi();
  if (cacheApi) {
    try {
      await cacheApi.put(
        buildCacheUrl(kind, slug),
        new Response(JSON.stringify(value), {
          headers: {
            "content-type": "application/json",
            "cache-control": `public, max-age=${Math.floor(ttlMs / 1000)}`,
          },
        }),
      );
    } catch (error) {
      warnStorageFailure("cache_api.put", error, { kind, slug });
    }
  }
}

/** Reads a stored copy whatever its age. Callers decide what is still true in it. */
async function getSavedResource<T>(
  env: Env,
  kind: "observations" | "alerts",
  slug: string,
  schema: z.ZodType<T>,
): Promise<T | null> {
  if (!env.FORECAST_BUCKET) return null;
  const key = `${kind}/${slug}.json`;
  try {
    const obj = await env.FORECAST_BUCKET.get(key);
    const envelope = obj ? ((await obj.json()) as StoredEnvelope<unknown> | null) : null;
    if (!envelope || hidesMissingReadings(kind, envelope)) return null;
    const parsed = schema.safeParse(envelope.data);
    return parsed.success ? parsed.data : null;
  } catch (error) {
    warnStorageFailure("r2.get", error, { kind, slug, key });
    return null;
  }
}

export async function getSavedObservations(
  env: Env,
  slug: string,
): Promise<ObservationsResponse | null> {
  return getSavedResource(env, "observations", slug, ObservationsResponseSchema);
}

export async function getSavedAlerts(env: Env, slug: string): Promise<AlertsResponse | null> {
  return getSavedResource(env, "alerts", slug, AlertsResponseSchema);
}

export async function getCachedObservations(
  env: Env,
  slug: string,
): Promise<ObservationsResponse | null> {
  return getCachedResource({
    env,
    kind: "observations",
    slug,
    ttlMs: OBSERVATIONS_TTL_MS,
    schema: ObservationsResponseSchema,
    memoryMap: memoryObservationsCache,
  });
}

export async function putCachedObservations(
  env: Env,
  slug: string,
  obs: ObservationsResponse,
): Promise<void> {
  return putCachedResource({
    env,
    kind: "observations",
    slug,
    ttlMs: OBSERVATIONS_TTL_MS,
    value: obs,
    memoryMap: memoryObservationsCache,
  });
}

export async function getCachedAlerts(env: Env, slug: string): Promise<AlertsResponse | null> {
  return getCachedResource({
    env,
    kind: "alerts",
    slug,
    ttlMs: ALERTS_TTL_MS,
    schema: AlertsResponseSchema,
    memoryMap: memoryAlertsCache,
  });
}

export async function putCachedAlerts(
  env: Env,
  slug: string,
  alerts: AlertsResponse,
): Promise<void> {
  return putCachedResource({
    env,
    kind: "alerts",
    slug,
    ttlMs: ALERTS_TTL_MS,
    value: alerts,
    memoryMap: memoryAlertsCache,
  });
}


export {
  getResortCalibrationProfile,
  loadResortCalibrationProfiles,
  runD1WalkForwardBacktest,
} from "./calibration";
export {
  archiveForecastLedger,
  getLatestScorecard,
  getLiveVerificationSummary,
  getVerificationLedger,
  type LedgerEntry,
  LedgerEntrySchema,
  listR2HistoricalArchive,
  parseNumericRecord,
  type R2ArchiveEntry,
  type R2ArchiveIndexResponse,
  recordForecastRun,
  type VerificationLedgerResponse,
  VerificationLedgerResponseSchema,
  type VerificationScoreEntry,
  VerificationScoreEntrySchema,
} from "./ledger";
