import {
  type AccuracyScorecard,
  AccuracyScorecardSchema,
  type AlertsResponse,
  AlertsResponseSchema,
  CIRQUE_MODEL_DISPLAY_NAME,
  type ForecastCacheStatus,
  type ForecastResponse,
  ForecastResponseSchema,
  getResortBySlug,
  type LiveModelVerification,
  type LiveVerificationBreakdown,
  type LiveVerificationSummary,
  LiveVerificationSummarySchema,
  type ObservationsResponse,
  ObservationsResponseSchema,
} from "@cirque/contracts";
import {
  type CalibrationObservationRecord,
  type FitOnlineCalibrationOptions,
  type OnlineCalibrationProfile,
  THRESHOLD_12IN_CM,
  type WalkForwardBacktestOptions,
  type WalkForwardBacktestResult,
  crpsFromMeanPinballCm,
  estimateExceedanceProbability,
  fitOnlineCalibrationProfile,
  hasSnotelStation,
  runWalkForwardCalibrationBacktest,
} from "@cirque/weather-core";
import { asc, count, desc, eq, gte } from "drizzle-orm";
import { z } from "zod";
import accuracyFixture from "../../../../packages/contracts/fixtures/accuracy-scorecard.json";
import { createDb } from "../db/client";
import {
  forecastLedger,
  forecastRuns,
  verificationScores,
  verificationSnapshots,
} from "../db/schema";
import { roundTo } from "../pipeline/physics";
import type { Env } from "../types";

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
const CALIBRATION_TTL_MS = 30 * 60 * 1000;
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
let memoryCalibrationCache = new WeakMap<D1Database, MemoryEntry<Map<string, OnlineCalibrationProfile>>>();

function warnStorageFailure(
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
  memoryCalibrationCache = new WeakMap();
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

export async function recordForecastRun(env: Env, forecast: ForecastResponse): Promise<void> {
  if (!env.DB) return;
  try {
    const db = createDb(env.DB);
    const id = `${forecast.resortSlug}:${forecast.provenance.generatedAt}`;
    const values = {
      id,
      resortSlug: forecast.resortSlug,
      generatedAt: forecast.provenance.generatedAt,
      engineVersion: forecast.provenance.engineVersion,
      mlModelVersion: forecast.provenance.mlModelVersion,
      cacheStatus: forecast.provenance.cacheStatus,
      modelsUsed: JSON.stringify(forecast.provenance.modelsUsed),
      snow24hP50Cm: forecast.bands.mid.snow24h.p50Cm,
      snow48hP50Cm: forecast.bands.mid.snow48h.p50Cm,
      snow7dP50Cm: forecast.bands.mid.snow7d.p50Cm,
      powderScore: forecast.bands.mid.powderScore,
      payloadJson: JSON.stringify(forecast),
    };
    await db
      .insert(forecastRuns)
      .values(values)
      .onConflictDoUpdate({
        target: forecastRuns.id,
        set: {
          resortSlug: values.resortSlug,
          generatedAt: values.generatedAt,
          engineVersion: values.engineVersion,
          mlModelVersion: values.mlModelVersion,
          cacheStatus: values.cacheStatus,
          modelsUsed: values.modelsUsed,
          snow24hP50Cm: values.snow24hP50Cm,
          snow48hP50Cm: values.snow48hP50Cm,
          snow7dP50Cm: values.snow7dP50Cm,
          powderScore: values.powderScore,
          payloadJson: values.payloadJson,
        },
      });
  } catch (error) {
    warnStorageFailure("d1.record_forecast_run", error, {
      resortSlug: forecast.resortSlug,
      id: `${forecast.resortSlug}:${forecast.provenance.generatedAt}`,
    });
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

export async function getLatestScorecard(env: Env): Promise<AccuracyScorecard> {
  if (env.DB) {
    try {
      const db = createDb(env.DB);
      const rows = await db
        .select({ scorecardJson: verificationSnapshots.scorecardJson })
        .from(verificationSnapshots)
        .orderBy(desc(verificationSnapshots.updatedAt))
        .limit(1);
      const row = rows[0];
      if (row?.scorecardJson) {
        const parsed = AccuracyScorecardSchema.safeParse(JSON.parse(row.scorecardJson));
        if (parsed.success) {
          return parsed.data;
        }
      }
    } catch (error) {
      warnStorageFailure("d1.get_latest_scorecard", error);
    }
  }

  return AccuracyScorecardSchema.parse(accuracyFixture);
}

export const LedgerEntrySchema = z.object({
  id: z.string(),
  resortSlug: z.string(),
  issuedAt: z.string(),
  targetWindowStart: z.string(),
  targetWindowEnd: z.string(),
  horizonHours: z.number().int().positive(),
  bandKey: z.string(),
  cirqueP10Cm: z.number(),
  cirqueP50Cm: z.number(),
  cirqueP90Cm: z.number(),
  modelTotals: z.record(z.string(), z.number()),
  edgeModelVersion: z.string(),
  createdAt: z.string().optional(),
});
export type LedgerEntry = z.infer<typeof LedgerEntrySchema>;

export const VerificationScoreEntrySchema = z.object({
  id: z.string(),
  ledgerId: z.string(),
  resortSlug: z.string(),
  observedSnowCm: z.number(),
  observedSweMm: z.number().nullable(),
  cirqueErrorCm: z.number(),
  crpsCm: z.number(),
  withinP10P90: z.boolean(),
  rawModelErrors: z.record(z.string(), z.number()),
  scoredAt: z.string(),
});
export type VerificationScoreEntry = z.infer<typeof VerificationScoreEntrySchema>;

export const VerificationLedgerResponseSchema = z.object({
  entries: z.array(LedgerEntrySchema),
  scores: z.array(VerificationScoreEntrySchema),
  totalArchived: z.number().int().min(0),
  source: z.enum(["d1", "empty"]),
});
export type VerificationLedgerResponse = z.infer<typeof VerificationLedgerResponseSchema>;

export function parseNumericRecord(raw: unknown): Record<string, number> {
  if (typeof raw !== "string" || !raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const result: Record<string, number> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value === "number" && Number.isFinite(value)) {
        result[key] = value;
      }
    }
    return result;
  } catch (error) {
    warnStorageFailure("d1.parse_numeric_record", error);
    return {};
  }
}

/**
 * Archives pre-event 24h and 48h mid-band predictions and per-model totals into
 * `forecast_ledger` for post-event verification. Best-effort: D1 failures never propagate.
 */
export async function archiveForecastLedger(
  env: Env,
  forecast: ForecastResponse,
  edgeModelVersion: string,
  multiHorizonEdgeModelVersion: string = edgeModelVersion,
): Promise<void> {
  // Only a forecast made now is a new prediction; a replayed or made-up one is not
  if (forecast.provenance.cacheStatus !== "live") return;
  const issuedAt = forecast.provenance.generatedAt;
  const issuedMs = Date.parse(issuedAt);
  const baseMs = Number.isFinite(issuedMs) ? issuedMs : Date.now();
  const mid = forecast.bands.mid;

  if (env.FORECAST_BUCKET) {
    const datePrefix = new Date(baseMs).toISOString().slice(0, 10);
    const issuedKey = issuedAt.replace(/[:.]/g, "-");
    const archiveKey = `archive/forecasts/${datePrefix}/${forecast.resortSlug}/${issuedKey}.json`;
    const snapshot = {
      resortSlug: forecast.resortSlug,
      issuedAt,
      edgeModelVersion,
      multiHorizonEdgeModelVersion,
      models: forecast.models,
      bands: {
        base: {
          snow24h: forecast.bands.base.snow24h,
          snow48h: forecast.bands.base.snow48h,
          snow7d: forecast.bands.base.snow7d,
        },
        mid: {
          snow24h: mid.snow24h,
          snow48h: mid.snow48h,
          snow7d: mid.snow7d,
        },
        summit: {
          snow24h: forecast.bands.summit.snow24h,
          snow48h: forecast.bands.summit.snow48h,
          snow7d: forecast.bands.summit.snow7d,
        },
      },
    };
    try {
      await env.FORECAST_BUCKET.put(archiveKey, JSON.stringify(snapshot), {
        httpMetadata: { contentType: "application/json" },
      });
    } catch (error) {
      warnStorageFailure("r2.archive_forecast", error, {
        resortSlug: forecast.resortSlug,
        key: archiveKey,
      });
    }
  }

  if (!env.DB) return;
  try {
    const db = createDb(env.DB);

    const horizons = [
      {
        horizonHours: 24,
        range: mid.snow24h,
        modelTotals: Object.fromEntries(forecast.models.map((m) => [m.modelId, m.snow24hCm])),
        modelVersion: edgeModelVersion,
      },
      {
        horizonHours: 48,
        range: mid.snow48h,
        modelTotals: Object.fromEntries(forecast.models.map((m) => [m.modelId, m.snow48hCm])),
        modelVersion: multiHorizonEdgeModelVersion,
      },
    ];

    for (const item of horizons) {
      const id = `${forecast.resortSlug}:${issuedAt}:${item.horizonHours}h:mid`;
      const targetWindowEnd = new Date(baseMs + item.horizonHours * 3600 * 1000).toISOString();
      const values = {
        id,
        resortSlug: forecast.resortSlug,
        issuedAt,
        targetWindowStart: issuedAt,
        targetWindowEnd,
        horizonHours: item.horizonHours,
        bandKey: "mid",
        cirqueP10Cm: item.range.p10Cm,
        cirqueP50Cm: item.range.p50Cm,
        cirqueP90Cm: item.range.p90Cm,
        modelTotalsJson: JSON.stringify(item.modelTotals),
        edgeModelVersion: item.modelVersion,
      };
      await db
        .insert(forecastLedger)
        .values(values)
        .onConflictDoUpdate({
          target: forecastLedger.id,
          set: {
            resortSlug: values.resortSlug,
            issuedAt: values.issuedAt,
            targetWindowStart: values.targetWindowStart,
            targetWindowEnd: values.targetWindowEnd,
            horizonHours: values.horizonHours,
            bandKey: values.bandKey,
            cirqueP10Cm: values.cirqueP10Cm,
            cirqueP50Cm: values.cirqueP50Cm,
            cirqueP90Cm: values.cirqueP90Cm,
            modelTotalsJson: values.modelTotalsJson,
            edgeModelVersion: values.edgeModelVersion,
          },
        });
    }
  } catch (error) {
    warnStorageFailure("d1.archive_forecast_ledger", error, { resortSlug: forecast.resortSlug });
  }
}

/**
 * Queries archived pre-event forecasts and post-event verification scores from D1,
 * returning an empty summary when D1 is unbound or unavailable.
 */
export async function getVerificationLedger(
  env: Env,
  options?: { resort?: string; limit?: number },
): Promise<VerificationLedgerResponse> {
  const resort = options?.resort?.trim().toLowerCase() || undefined;
  const rawLimit = options?.limit;
  const limit =
    typeof rawLimit === "number" && Number.isFinite(rawLimit)
      ? Math.min(100, Math.max(1, Math.floor(rawLimit)))
      : 50;

  if (!env.DB) {
    return {
      entries: [],
      scores: [],
      totalArchived: 0,
      source: "empty",
    };
  }

  try {
    const db = createDb(env.DB);
    const ledgerRows = await db
      .select()
      .from(forecastLedger)
      .where(resort ? eq(forecastLedger.resortSlug, resort) : undefined)
      .orderBy(desc(forecastLedger.issuedAt), asc(forecastLedger.horizonHours))
      .limit(limit);

    const entries: LedgerEntry[] = ledgerRows.map((row) =>
      LedgerEntrySchema.parse({
        id: row.id,
        resortSlug: row.resortSlug,
        issuedAt: row.issuedAt,
        targetWindowStart: row.targetWindowStart,
        targetWindowEnd: row.targetWindowEnd,
        horizonHours: Number(row.horizonHours),
        bandKey: row.bandKey,
        cirqueP10Cm: Number(row.cirqueP10Cm),
        cirqueP50Cm: Number(row.cirqueP50Cm),
        cirqueP90Cm: Number(row.cirqueP90Cm),
        modelTotals: parseNumericRecord(row.modelTotalsJson),
        edgeModelVersion: row.edgeModelVersion,
        ...(row.createdAt ? { createdAt: row.createdAt } : {}),
      }),
    );

    let scores: VerificationScoreEntry[] = [];
    try {
      const scoreRows = await db
        .select()
        .from(verificationScores)
        .where(resort ? eq(verificationScores.resortSlug, resort) : undefined)
        .orderBy(desc(verificationScores.scoredAt))
        .limit(limit);

      scores = scoreRows.map((row) =>
        VerificationScoreEntrySchema.parse({
          id: row.id,
          ledgerId: row.ledgerId,
          resortSlug: row.resortSlug,
          observedSnowCm: Number(row.observedSnowCm),
          observedSweMm:
            row.observedSweMm === null || row.observedSweMm === undefined
              ? null
              : Number(row.observedSweMm),
          cirqueErrorCm: Number(row.cirqueErrorCm),
          crpsCm: crpsFromMeanPinballCm(Number(row.crpsCm)),
          withinP10P90: Boolean(row.withinP10P90),
          rawModelErrors: parseNumericRecord(row.rawModelErrorsJson),
          scoredAt: row.scoredAt,
        }),
      );
    } catch (error) {
      warnStorageFailure("d1.get_verification_scores", error, { resort });
      scores = [];
    }

    let totalArchived = entries.length;
    try {
      const countRows = await db
        .select({ total: count() })
        .from(forecastLedger)
        .where(resort ? eq(forecastLedger.resortSlug, resort) : undefined);
      const total = countRows[0]?.total;
      if (typeof total === "number" && Number.isFinite(total)) {
        totalArchived = total;
      }
    } catch (error) {
      warnStorageFailure("d1.count_forecast_ledger", error, { resort });
      totalArchived = entries.length;
    }

    return VerificationLedgerResponseSchema.parse({
      entries,
      scores,
      totalArchived,
      source: "d1",
    });
  } catch (error) {
    warnStorageFailure("d1.get_verification_ledger", error, { resort });
    return {
      entries: [],
      scores: [],
      totalArchived: 0,
      source: "empty",
    };
  }
}

const MODEL_DISPLAY_NAMES: Record<string, string> = {
  cirque: CIRQUE_MODEL_DISPLAY_NAME,
  ecmwf_ifs: "ECMWF IFS",
  noaa_hrrr: "NOAA HRRR",
  noaa_nbm: "NOAA NBM",
  dwd_icon: "DWD ICON",
  noaa_gfs: "NOAA GFS",
  msc_gem: "GEM Regional",
  meteofrance_arome: "Météo-France AROME/ARPEGE",
  jma_msm: "JMA GSM/MSM",
};

const EUROPEAN_REGION_COUNTRIES = new Set(["FR", "CH", "AT", "IT", "NO", "SE", "AD", "ES", "DE"]);
const SOUTHERN_HEMISPHERE_COUNTRIES = new Set(["CL", "AR", "NZ", "AU"]);

const EDGE_MODEL_DISPLAY_NAMES: Record<string, string> = {
  "cirque-3.2-global-residual": "Cirque-3.2 Global (Residual)",
  "cirque-3.1-conus-mh": "Cirque-3.1 CONUS (48h/72h)",
  "cirque-3.0-conus": "Cirque-3.0 CONUS",
  "cirque-3.0-global": "Cirque-3.0 Global",
  "cirque-2.4-conus": "Cirque-2.4 CONUS",
  "cirque-2.3-global": "Cirque-2.3 Global",
  "cirque-2.2-global": "Cirque-2.2 Global",
  "cirque-2.1-global": "Cirque-2.1 Global",
  "edge-ml-global-v8-arco-era5": "Cirque-2.1 Global",
  "cirque-2.0-conus": "Cirque-2.0 CONUS",
  "cirque-2.0-global": "Cirque-2.0 Global",
  "cirque-2.0-prior": "Cirque-2.0 (Prior)",
  "edge-ml-v5-mondrian": "Cirque-2.0 CONUS",
  "edge-ml-global-v7-mondrian": "Cirque-2.0 Global",
  "edge-ml-v3": "Cirque-1.0 CONUS (Prior)",
  "edge-ml-global-v6": "Cirque-1.6 Global",
  "edge-ml-global-v5": "Cirque-1.5 Global",
  "edge-ml-global-v4": "Cirque-1.4 Global",
};

function classifyVerificationRegion(resortSlug: string): { key: string; label: string } {
  const resort = getResortBySlug(resortSlug);
  if (!resort) {
    return { key: "global", label: "Global" };
  }
  const country = resort.country.trim().toUpperCase();
  if (country === "US") return { key: "us", label: "United States" };
  if (country === "CA") return { key: "ca", label: "Canada" };
  if (EUROPEAN_REGION_COUNTRIES.has(country)) return { key: "eu", label: "Europe" };
  if (country === "JP") return { key: "jp", label: "Japan" };
  if (resort.latitude < 0 || SOUTHERN_HEMISPHERE_COUNTRIES.has(country)) {
    return { key: "sh", label: "Southern Hemisphere" };
  }
  return { key: "global", label: "Global" };
}

interface BreakdownAccumulator {
  label: string;
  count: number;
  absErrSum: number;
  crpsSum: number;
  coverageSum: number;
  brierSum: number;
}

function accumulateBreakdown(
  map: Map<string, BreakdownAccumulator>,
  key: string,
  label: string,
  absErr: number,
  crps: number,
  covered: number,
  brier: number,
): void {
  const entry = map.get(key) ?? {
    label,
    count: 0,
    absErrSum: 0,
    crpsSum: 0,
    coverageSum: 0,
    brierSum: 0,
  };
  entry.count += 1;
  entry.absErrSum += absErr;
  entry.crpsSum += crps;
  entry.coverageSum += covered;
  entry.brierSum += brier;
  map.set(key, entry);
}

function finalizeBreakdowns(map: Map<string, BreakdownAccumulator>): LiveVerificationBreakdown[] {
  return Array.from(map.entries())
    .map(([key, agg]) => ({
      key,
      label: agg.label,
      sampleCount: agg.count,
      maeCm: roundTo(agg.absErrSum / agg.count, 2),
      crpsCm: roundTo(agg.crpsSum / agg.count, 3),
      coverage80pct: roundTo(agg.coverageSum / agg.count, 3),
      brier12in: roundTo(agg.brierSum / agg.count, 4),
    }))
    .sort((a, b) => b.sampleCount - a.sampleCount || a.key.localeCompare(b.key));
}

/**
 * Aggregates live WeatherBench-style verification metrics from D1 `verification_scores`
 * joined with `forecast_ledger`, returning an empty summary when D1 is unbound or empty.
 */
export async function getLiveVerificationSummary(env: Env): Promise<LiveVerificationSummary> {
  if (!env.DB) {
    return {
      sampleCount: 0,
      lastVerifiedAt: null,
      source: "empty",
      models: [],
    };
  }

  try {
    const db = createDb(env.DB);
    const rows = await db
      .select({
        resortSlug: verificationScores.resortSlug,
        observedSnowCm: verificationScores.observedSnowCm,
        cirqueErrorCm: verificationScores.cirqueErrorCm,
        crpsCm: verificationScores.crpsCm,
        withinP10P90: verificationScores.withinP10P90,
        rawModelErrorsJson: verificationScores.rawModelErrorsJson,
        scoredAt: verificationScores.scoredAt,
        cirqueP10Cm: forecastLedger.cirqueP10Cm,
        cirqueP50Cm: forecastLedger.cirqueP50Cm,
        cirqueP90Cm: forecastLedger.cirqueP90Cm,
        edgeModelVersion: forecastLedger.edgeModelVersion,
      })
      .from(verificationScores)
      .leftJoin(forecastLedger, eq(verificationScores.ledgerId, forecastLedger.id))
      .orderBy(desc(verificationScores.scoredAt))
      .limit(5000);

    if (rows.length === 0) {
      return {
        sampleCount: 0,
        lastVerifiedAt: null,
        source: "d1",
        models: [],
      };
    }

    let cirqueAbsErrSum = 0;
    let cirqueCrpsSum = 0;
    let cirqueCoverageSum = 0;
    let cirqueBrierSum = 0;

    const rawAgg = new Map<string, { count: number; absErrSum: number; brierSum: number }>();
    const regionAgg = new Map<string, BreakdownAccumulator>();
    const edgeModelAgg = new Map<string, BreakdownAccumulator>();

    for (const row of rows) {
      const obs = Number(row.observedSnowCm);
      const cirqueErr = Number(row.cirqueErrorCm);
      const absErr = Math.abs(cirqueErr);
      const crps = crpsFromMeanPinballCm(Number(row.crpsCm));
      const covered = row.withinP10P90 ? 1 : 0;
      const y12 = obs >= THRESHOLD_12IN_CM ? 1 : 0;

      cirqueAbsErrSum += absErr;
      cirqueCrpsSum += crps;
      cirqueCoverageSum += covered;

      const p12 =
        row.cirqueP10Cm !== null && row.cirqueP50Cm !== null && row.cirqueP90Cm !== null
          ? estimateExceedanceProbability(
              THRESHOLD_12IN_CM,
              Number(row.cirqueP10Cm),
              Number(row.cirqueP50Cm),
              Number(row.cirqueP90Cm),
            )
          : obs + cirqueErr >= THRESHOLD_12IN_CM
            ? 1
            : 0;
      const brier = (p12 - y12) ** 2;
      cirqueBrierSum += brier;

      const region = classifyVerificationRegion(row.resortSlug);
      accumulateBreakdown(regionAgg, region.key, region.label, absErr, crps, covered, brier);

      const edgeModelKey = row.edgeModelVersion?.trim() || "unknown";
      const edgeModelLabel = EDGE_MODEL_DISPLAY_NAMES[edgeModelKey] ?? edgeModelKey;
      accumulateBreakdown(edgeModelAgg, edgeModelKey, edgeModelLabel, absErr, crps, covered, brier);

      const rawErrors = parseNumericRecord(row.rawModelErrorsJson);
      for (const [modelId, errCm] of Object.entries(rawErrors)) {
        const entry = rawAgg.get(modelId) ?? { count: 0, absErrSum: 0, brierSum: 0 };
        const modelTotalCm = obs + errCm;
        const pModel12 = modelTotalCm >= THRESHOLD_12IN_CM ? 1 : 0;
        entry.count += 1;
        entry.absErrSum += Math.abs(errCm);
        entry.brierSum += (pModel12 - y12) ** 2;
        rawAgg.set(modelId, entry);
      }
    }

    const n = rows.length;
    const cirqueMetric: LiveModelVerification = {
      modelId: "cirque",
      displayName: MODEL_DISPLAY_NAMES.cirque,
      sampleCount: n,
      maeCm: roundTo(cirqueAbsErrSum / n, 2),
      crpsCm: roundTo(cirqueCrpsSum / n, 3),
      coverage80pct: roundTo(cirqueCoverageSum / n, 3),
      brier12in: roundTo(cirqueBrierSum / n, 4),
    };

    const rawMetrics: LiveModelVerification[] = Array.from(rawAgg.entries())
      .map(([modelId, agg]) => {
        const mae = roundTo(agg.absErrSum / agg.count, 2);
        return {
          modelId,
          displayName: MODEL_DISPLAY_NAMES[modelId] ?? modelId,
          sampleCount: agg.count,
          maeCm: mae,
          crpsCm: mae,
          coverage80pct: null,
          brier12in: roundTo(agg.brierSum / agg.count, 4),
        };
      })
      .sort((a, b) => a.maeCm - b.maeCm);

    return LiveVerificationSummarySchema.parse({
      sampleCount: n,
      lastVerifiedAt: rows[0]?.scoredAt ?? null,
      source: "d1",
      models: [cirqueMetric, ...rawMetrics],
      regions: finalizeBreakdowns(regionAgg),
      edgeModels: finalizeBreakdowns(edgeModelAgg),
    });
  } catch (error) {
    warnStorageFailure("d1.get_live_verification_summary", error);
    return {
      sampleCount: 0,
      lastVerifiedAt: null,
      source: "empty",
      models: [],
    };
  }
}

const CALIBRATION_LOOKBACK_DAYS = 90;
const CALIBRATION_QUERY_LIMIT = 2000;

async function readVerificationRecordsForCalibration(
  env: Env,
  options?: { nowMs?: number; maxAgeDays?: number; limit?: number },
): Promise<CalibrationObservationRecord[]> {
  if (!env.DB) return [];
  const nowMs = options?.nowMs ?? Date.now();
  const maxAgeDays = options?.maxAgeDays ?? CALIBRATION_LOOKBACK_DAYS;
  const earliestIso = new Date(nowMs - maxAgeDays * 24 * 3600_000).toISOString();
  const db = createDb(env.DB);
  const rows = await db
    .select({
      resortSlug: verificationScores.resortSlug,
      observedSnowCm: verificationScores.observedSnowCm,
      withinP10P90: verificationScores.withinP10P90,
      rawModelErrorsJson: verificationScores.rawModelErrorsJson,
      scoredAt: verificationScores.scoredAt,
      issuedAt: forecastLedger.issuedAt,
      targetWindowStart: forecastLedger.targetWindowStart,
      targetWindowEnd: forecastLedger.targetWindowEnd,
      horizonHours: forecastLedger.horizonHours,
      cirqueP10Cm: forecastLedger.cirqueP10Cm,
      cirqueP50Cm: forecastLedger.cirqueP50Cm,
      cirqueP90Cm: forecastLedger.cirqueP90Cm,
      edgeModelVersion: forecastLedger.edgeModelVersion,
    })
    .from(verificationScores)
    .innerJoin(forecastLedger, eq(verificationScores.ledgerId, forecastLedger.id))
    .where(gte(forecastLedger.targetWindowEnd, earliestIso))
    .orderBy(desc(forecastLedger.targetWindowEnd))
    .limit(options?.limit ?? CALIBRATION_QUERY_LIMIT);

  return rows.map((row) => {
    const resort = getResortBySlug(row.resortSlug);
    const truthSource = resort && hasSnotelStation(resort) ? "station" : "model_analysis";
    return {
      resortSlug: row.resortSlug,
      horizonHours: Number(row.horizonHours),
      issuedAt: row.issuedAt,
      targetWindowStart: row.targetWindowStart,
      targetWindowEnd: row.targetWindowEnd,
      scoredAt: row.scoredAt,
      observedSnowCm: Number(row.observedSnowCm),
      cirqueP10Cm: Number(row.cirqueP10Cm),
      cirqueP50Cm: Number(row.cirqueP50Cm),
      cirqueP90Cm: Number(row.cirqueP90Cm),
      withinP10P90: Boolean(row.withinP10P90),
      rawModelErrors: parseNumericRecord(row.rawModelErrorsJson),
      truthSource,
      edgeModelVersion: row.edgeModelVersion,
    };
  });
}

/**
 * Loads rolling empirical-Bayes online calibration profiles for all SNOTEL-backed resorts in a
 * single D1 query, cached per D1 binding for 30 minutes. Best-effort: D1 failures return an empty
 * map so live forecast serving never blocks or degrades.
 */
export async function loadResortCalibrationProfiles(
  env: Env,
  options?: FitOnlineCalibrationOptions & { bypassCache?: boolean },
): Promise<Map<string, OnlineCalibrationProfile>> {
  if (!env.DB) return new Map();

  const nowMs = Date.now();
  if (!options?.bypassCache) {
    const cached = memoryCalibrationCache.get(env.DB);
    if (cached && cached.expiresAt > nowMs) {
      return cached.value;
    }
  }

  try {
    const records = await readVerificationRecordsForCalibration(env, {
      nowMs,
      maxAgeDays: options?.maxAgeDays ?? CALIBRATION_LOOKBACK_DAYS,
    });
    const byResort = new Map<string, CalibrationObservationRecord[]>();
    for (const record of records) {
      if (record.truthSource !== "station") continue;
      const list = byResort.get(record.resortSlug);
      if (list) list.push(record);
      else byResort.set(record.resortSlug, [record]);
    }

    const profiles = new Map<string, OnlineCalibrationProfile>();
    for (const [slug, resortRecords] of byResort.entries()) {
      const profile = fitOnlineCalibrationProfile(resortRecords, {
        ...options,
        asOf: options?.asOf ?? nowMs,
        resortSlug: slug,
        stationOnly: true,
      });
      if (
        profile.horizons.short.active ||
        profile.horizons.mid.active ||
        profile.horizons.extended.active
      ) {
        profiles.set(slug, profile);
      }
    }

    memoryCalibrationCache.set(env.DB, {
      value: profiles,
      expiresAt: nowMs + CALIBRATION_TTL_MS,
    });
    return profiles;
  } catch (error) {
    warnStorageFailure("d1.load_calibration_profiles", error);
    return new Map();
  }
}

/**
 * Returns the active rolling online calibration profile for a single resort (backed by the shared
 * 30-minute isolate cache), or `undefined` when D1 is unbound or sample size is below threshold.
 */
export async function getResortCalibrationProfile(
  env: Env,
  resortSlug: string,
  options?: FitOnlineCalibrationOptions & { bypassCache?: boolean },
): Promise<OnlineCalibrationProfile | undefined> {
  if (!env.DB) return undefined;
  const profiles = await loadResortCalibrationProfiles(env, options);
  return profiles.get(resortSlug.trim().toLowerCase());
}

/**
 * Runs a strictly causal walk-forward calibration hindcast backtest directly over D1
 * `verification_scores` joined with `forecast_ledger`.
 */
export async function runD1WalkForwardBacktest(
  env: Env,
  options?: WalkForwardBacktestOptions & { maxAgeDays?: number; limit?: number },
): Promise<WalkForwardBacktestResult> {
  if (!env.DB) {
    return runWalkForwardCalibrationBacktest([], options);
  }
  try {
    const records = await readVerificationRecordsForCalibration(env, {
      maxAgeDays: options?.maxAgeDays ?? 365,
      limit: options?.limit ?? 5000,
    });
    return runWalkForwardCalibrationBacktest(records, options);
  } catch (error) {
    warnStorageFailure("d1.run_walk_forward_backtest", error);
    return runWalkForwardCalibrationBacktest([], options);
  }
}

export interface R2ArchiveEntry {
  key: string;
  size: number;
  uploadedAt: string | null;
}

export interface R2ArchiveIndexResponse {
  kind: "forecasts" | "verification";
  prefix: string;
  entries: R2ArchiveEntry[];
  truncated: boolean;
}

/**
 * Lists archived NWP forecast runs or scored verification batches in R2 under
 * `archive/{forecasts|verification}/[YYYY-MM-DD/[resort/]]`.
 */
export async function listR2HistoricalArchive(
  env: Env,
  options?: {
    kind?: "forecasts" | "verification";
    date?: string;
    resort?: string;
    limit?: number;
  },
): Promise<R2ArchiveIndexResponse> {
  const kind = options?.kind ?? "forecasts";
  const parts: string[] = ["archive", kind];
  if (options?.date) {
    parts.push(options.date);
    if (options.resort) {
      parts.push(options.resort);
    }
  }
  const prefix = `${parts.join("/")}/`;
  const limit = Math.min(200, Math.max(1, Math.floor(options?.limit ?? 50)));

  const bucket = env.FORECAST_BUCKET as
    | {
        list?: (opts: {
          prefix: string;
          limit: number;
        }) => Promise<{
          objects?: Array<{ key: string; size?: number; uploaded?: Date }>;
          truncated?: boolean;
        }>;
      }
    | undefined;

  if (!bucket || typeof bucket.list !== "function") {
    return { kind, prefix, entries: [], truncated: false };
  }

  try {
    const listed = await bucket.list({ prefix, limit });
    const entries: R2ArchiveEntry[] = (listed.objects ?? []).map((obj) => ({
      key: obj.key,
      size: obj.size ?? 0,
      uploadedAt:
        obj.uploaded instanceof Date ? obj.uploaded.toISOString() : null,
    }));
    return {
      kind,
      prefix,
      entries,
      truncated: Boolean(listed.truncated),
    };
  } catch (error) {
    warnStorageFailure("r2.list_archive", error, { prefix });
    return { kind, prefix, entries: [], truncated: false };
  }
}
