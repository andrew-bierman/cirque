import { perRequest } from "@cirque/weather-core";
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
import { markImmutableJsonPayload } from "../routes/http-cache";
import type { Env } from "../types";
import { clearCalibrationMemoryCache } from "./calibration";

interface MemoryEntry<T> {
  value: T;
  expiresAt: number;
  /**
   * When R2 is bound, caps how long an isolate serves from L1 memory before checking L2/L3 so
   * scheduled refreshes or updates on other isolates propagate quickly.
   */
  l1ExpiresAt?: number;
  /** Strong R2 ETag (when provided by R2) to skip JSON/Zod re-parsing on unchanged L1 revalidations. */
  r2Etag?: string;
  /** Pre-serialized JSON for zero-stringify L2 promotion when available. */
  serialized?: string;
}

interface R2ObjectLike {
  etag?: unknown;
  httpEtag?: unknown;
  body?: { cancel?: () => Promise<unknown> } | null;
  json?: () => Promise<unknown>;
}

type ConditionalR2Get = (
  key: string,
  options?: { onlyIf?: { etagDoesNotMatch?: string } },
) => Promise<R2ObjectLike | null>;

function getR2Object(
  bucket: R2Bucket,
  key: string,
  conditionalEtag?: string,
): Promise<R2ObjectLike | null> {
  const getter = bucket.get.bind(bucket) as unknown as ConditionalR2Get;
  return conditionalEtag
    ? getter(key, { onlyIf: { etagDoesNotMatch: conditionalEtag } })
    : getter(key);
}

function extractR2Etag(
  obj: { etag?: unknown; httpEtag?: unknown } | null | undefined,
): string | undefined {
  if (!obj) return undefined;
  if (typeof obj.etag === "string" && obj.etag.length > 0) return obj.etag;
  if (typeof obj.httpEtag === "string" && obj.httpEtag.length > 0) return obj.httpEtag;
  return undefined;
}

function isUnchangedR2Object(obj: R2ObjectLike, expectedEtag: string | undefined): boolean {
  if (!expectedEtag) return false;
  // Cloudflare R2 returns a metadata-only R2Object (no body/json) when `onlyIf.etagDoesNotMatch` fails.
  if (typeof obj.json !== "function") return true;
  const objEtag = extractR2Etag(obj);
  return objEtag !== undefined && objEtag === expectedEtag;
}

function cancelUnusedR2Body(
  obj: { body?: { cancel?: () => Promise<unknown> } | null } | null | undefined,
): void {
  const body = obj?.body;
  const cancel = body?.cancel;
  if (body && typeof cancel === "function") {
    void Promise.resolve(cancel.call(body)).catch(() => undefined);
  }
}

const DEFAULT_CACHE_COALESCE_SCOPE = {};
let inFlightForecastReads = perRequest(() => new WeakMap<object, Map<string, Promise<ForecastResponse | null>>>());
let inFlightResourceReads = perRequest(() => new WeakMap<object, Map<string, Promise<unknown>>>());

function coalesceCacheRead<T>(
  registry: WeakMap<object, Map<string, Promise<T>>>,
  scope: object,
  key: string,
  load: () => Promise<T>,
): Promise<T> {
  let scopeMap = registry.get(scope);
  if (!scopeMap) {
    scopeMap = new Map();
    registry.set(scope, scopeMap);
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
/** How long an isolate serves L1 memory hits before revalidating against L2 Cache API / L3 R2. */
export const MEMORY_L1_TTL_MS = 60 * 1000;
/** Caps POP-local Cache API max-age when backed by R2 so cross-POP cron refreshes propagate promptly. */
export const CACHE_API_REVALIDATE_TTL_MS = 5 * 60 * 1000;
/** How long a failed upstream call is remembered, to spare the weather models. */
export const FORECAST_FAILURE_TTL_MS = 2 * 60 * 1000;
const OBSERVATIONS_TTL_MS = 15 * 60 * 1000;
const ALERTS_TTL_MS = 15 * 60 * 1000;
export const MAX_MEMORY_FORECAST_ENTRIES = 64;
export const MAX_MEMORY_CACHE_ENTRIES = 256;
const CACHE_EXPIRES_AT_HEADER = "x-cirque-expires-at";
const CACHE_R2_ETAG_HEADER = "x-cirque-r2-etag";
const CACHE_CANONICAL_HEADER = "x-cirque-canonical";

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

async function readForecastEnvelopeWithStatus(
  env: Env,
  slug: string,
  previous?: MemoryEntry<ForecastResponse>,
  now?: number,
): Promise<{
  result: { envelope: StoredEnvelope<unknown>; forecast: ForecastResponse; r2Etag?: string } | null;
  unchanged?: boolean;
  failed: boolean;
}> {
  if (!env.FORECAST_BUCKET) return { result: null, failed: false };
  const key = `forecasts/${slug}.json`;
  const conditionalEtag =
    previous?.r2Etag && now !== undefined && previous.expiresAt > now
      ? previous.r2Etag
      : undefined;
  try {
    const obj = await getR2Object(env.FORECAST_BUCKET, key, conditionalEtag);
    if (!obj) {
      return { result: null, failed: false };
    }
    if (isUnchangedR2Object(obj, conditionalEtag)) {
      cancelUnusedR2Body(obj);
      return { result: null, unchanged: true, failed: false };
    }
    const objEtag = extractR2Etag(obj);
    if (typeof obj.json !== "function") {
      return { result: null, failed: false };
    }
    const envelope = (await obj.json()) as StoredEnvelope<unknown> | null;
    const forecast = parseRealForecast(envelope?.data);
    return {
      result: envelope && forecast ? { envelope, forecast, r2Etag: objEtag } : null,
      failed: false,
    };
  } catch (error) {
    warnStorageFailure("r2.get", error, { kind: "forecast", slug, key });
    return { result: null, failed: true };
  }
}

async function readForecastEnvelope(
  env: Env,
  slug: string,
): Promise<{ envelope: StoredEnvelope<unknown>; forecast: ForecastResponse } | null> {
  return (await readForecastEnvelopeWithStatus(env, slug)).result;
}

function resolveCacheApiMaxAgeSeconds(
  expiresAt: number,
  now: number,
  backedByR2: boolean,
): number {
  const remainingMs = Math.max(1000, expiresAt - now);
  const cappedMs = backedByR2
    ? Math.min(remainingMs, CACHE_API_REVALIDATE_TTL_MS)
    : remainingMs;
  return Math.max(1, Math.floor(cappedMs / 1000));
}

function parseHeaderExpiresAt(response: Response): number | null {
  const raw = response.headers.get(CACHE_EXPIRES_AT_HEADER);
  if (!raw) return null;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function parseHeaderR2Etag(response: Response): string | undefined {
  const raw = response.headers.get(CACHE_R2_ETAG_HEADER);
  return raw && raw.length > 0 ? raw : undefined;
}

async function writeSerializedToCacheApi(params: {
  kind: "forecast" | "observations" | "alerts";
  slug: string;
  serialized: string;
  expiresAt: number;
  now: number;
  backedByR2: boolean;
  r2Etag?: string;
}): Promise<void> {
  const cacheApi = getDefaultCacheApi();
  if (!cacheApi) return;
  try {
    const maxAgeSec = resolveCacheApiMaxAgeSeconds(
      params.expiresAt,
      params.now,
      params.backedByR2,
    );
    const headers: Record<string, string> = {
      "content-type": "application/json",
      "cache-control": `public, max-age=${maxAgeSec}`,
      [CACHE_EXPIRES_AT_HEADER]: String(params.expiresAt),
      [CACHE_CANONICAL_HEADER]: "1",
    };
    if (params.r2Etag) {
      headers[CACHE_R2_ETAG_HEADER] = params.r2Etag;
    }
    await cacheApi.put(
      buildCacheUrl(params.kind, params.slug),
      new Response(params.serialized, { headers }),
    );
  } catch (error) {
    warnStorageFailure("cache_api.put", error, { kind: params.kind, slug: params.slug });
  }
}

const memoryForecastCache = new Map<string, MemoryEntry<ForecastResponse>>();
const memoryLastForecasts = new Map<string, MemoryEntry<ForecastResponse>>();
const memoryForecastFailures = new Map<string, MemoryEntry<true>>();
const memoryObservationsCache = new Map<string, MemoryEntry<ObservationsResponse>>();
const memoryAlertsCache = new Map<string, MemoryEntry<AlertsResponse>>();
let forecastCacheGeneration = 0;

/**
 * Returns a monotonic counter incremented whenever forecast cache entries are written
 * or cleared so derived multi-resort caches (compare/dashboard) stay coherent with L1.
 */
export function getForecastCacheGeneration(): number {
  return forecastCacheGeneration;
}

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
  forecastCacheGeneration += 1;
  memoryForecastCache.clear();
  memoryLastForecasts.clear();
  memoryForecastFailures.clear();
  memoryObservationsCache.clear();
  memoryAlertsCache.clear();
  inFlightForecastReads = perRequest(() => new WeakMap());
  inFlightResourceReads = perRequest(() => new WeakMap());
  clearCalibrationMemoryCache();
}

export async function getCachedForecast(
  env: Env,
  slug: string,
  options?: { readFromR2?: boolean; waitUntil?: (p: Promise<unknown>) => void },
): Promise<ForecastResponse | null> {
  const now = Date.now();
  const checkR2 = options?.readFromR2 !== false && Boolean(env.FORECAST_BUCKET);

  // L1: isolate-local LRU memory (instant, zero serialization/validation cost).
  const mem = memoryForecastCache.get(slug);
  if (mem) {
    if (mem.expiresAt <= now) {
      memoryForecastCache.delete(slug);
    } else if (!checkR2 || (mem.l1ExpiresAt ?? mem.expiresAt) > now) {
      memoryForecastCache.delete(slug);
      memoryForecastCache.set(slug, mem);
      return mem.value;
    }
  }

  const coalesceScope: object =
    checkR2 && env.FORECAST_BUCKET ? env.FORECAST_BUCKET : DEFAULT_CACHE_COALESCE_SCOPE;
  const coalesceKey = `${checkR2 ? "r2" : "edge"}:${slug}`;

  return coalesceCacheRead(inFlightForecastReads(), coalesceScope, coalesceKey, async () => {
    const readNow = Date.now();
    // L2: POP-local Cloudflare Cache API (sub-ms, avoids R2 Class B read cost).
    const cacheApi = getDefaultCacheApi();
    if (cacheApi) {
      try {
        const match = await cacheApi.match(buildCacheUrl("forecast", slug));
        if (match) {
          const headerExpiresAt = parseHeaderExpiresAt(match);
          const isExpired = headerExpiresAt !== null && headerExpiresAt <= readNow;
          if (isExpired) {
            cancelUnusedR2Body(match);
          } else {
            const rawText = await match.text();
            const forecast = parseRealForecast(JSON.parse(rawText));
            if (forecast) {
              const effectiveExpiresAt = headerExpiresAt ?? readNow + FORECAST_TTL_MS;
              const alreadyHit = forecast.provenance.cacheStatus === "hit";
              const hitValue = alreadyHit ? forecast : withCacheStatus(forecast, "hit");
              const serialized =
                alreadyHit && match.headers.get(CACHE_CANONICAL_HEADER) === "1"
                  ? rawText
                  : undefined;
              const r2Etag = parseHeaderR2Etag(match);
              markImmutableJsonPayload(hitValue, serialized);
              if (!mem || mem.value !== hitValue) {
                forecastCacheGeneration += 1;
              }
              setBoundedMemoryEntry(
                memoryForecastCache,
                slug,
                {
                  value: hitValue,
                  expiresAt: effectiveExpiresAt,
                  l1ExpiresAt: checkR2
                    ? Math.min(effectiveExpiresAt, readNow + MEMORY_L1_TTL_MS)
                    : effectiveExpiresAt,
                  ...(r2Etag ? { r2Etag } : {}),
                  ...(serialized !== undefined ? { serialized } : {}),
                },
                readNow,
                MAX_MEMORY_FORECAST_ENTRIES,
              );
              return hitValue;
            }
          }
        }
      } catch (error) {
        warnStorageFailure("cache_api.match", error, { kind: "forecast", slug });
      }
    }

    // L3: R2 origin bucket with ETag-validated skip + read-through promotion into L1 + L2.
    if (checkR2) {
      const { result: stored, unchanged, failed } = await readForecastEnvelopeWithStatus(
        env,
        slug,
        mem,
        readNow,
      );
      if (unchanged && mem && mem.expiresAt > readNow) {
        mem.l1ExpiresAt = Math.min(mem.expiresAt, readNow + MEMORY_L1_TTL_MS);
        memoryForecastCache.delete(slug);
        memoryForecastCache.set(slug, mem);
        const serialized = mem.serialized ?? JSON.stringify(mem.value);
        mem.serialized = serialized;
        markImmutableJsonPayload(mem.value, serialized);
        const promote = writeSerializedToCacheApi({
          kind: "forecast",
          slug,
          serialized,
          expiresAt: mem.expiresAt,
          now: readNow,
          backedByR2: true,
          r2Etag: mem.r2Etag,
        });
        if (options?.waitUntil) {
          options.waitUntil(promote);
        } else {
          await promote;
        }
        return mem.value;
      }
      if (stored) {
        const envelopeExpiresAt = resolveEnvelopeExpiresAt(stored.envelope, FORECAST_TTL_MS);
        if (readNow < envelopeExpiresAt) {
          const hitValue = withCacheStatus(stored.forecast, "hit");
          const serialized = JSON.stringify(hitValue);
          markImmutableJsonPayload(hitValue, serialized);
          forecastCacheGeneration += 1;
          setBoundedMemoryEntry(
            memoryForecastCache,
            slug,
            {
              value: hitValue,
              expiresAt: envelopeExpiresAt,
              l1ExpiresAt: Math.min(envelopeExpiresAt, readNow + MEMORY_L1_TTL_MS),
              r2Etag: stored.r2Etag,
              serialized,
            },
            readNow,
            MAX_MEMORY_FORECAST_ENTRIES,
          );
          const promote = writeSerializedToCacheApi({
            kind: "forecast",
            slug,
            serialized,
            expiresAt: envelopeExpiresAt,
            now: readNow,
            backedByR2: true,
            r2Etag: stored.r2Etag,
          });
          if (options?.waitUntil) {
            options.waitUntil(promote);
          } else {
            await promote;
          }
          return hitValue;
        }
      }
      if (failed && mem && mem.expiresAt > readNow) {
        memoryForecastCache.delete(slug);
        memoryForecastCache.set(slug, mem);
        return mem.value;
      }
    }

    return null;
  });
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
  const now = Date.now();
  let kept = memoryLastForecasts.get(key)?.value ?? null;
  let keptGeneratedAtMs = kept ? Date.parse(kept.provenance.generatedAt) : Number.NEGATIVE_INFINITY;
  try {
    const match = await getDefaultCacheApi()?.match(buildCacheUrl("forecast-last", key));
    // Another isolate may have stored a newer copy than this one remembers
    if (match) {
      const fromEdge = parseRealForecast(await match.json());
      if (fromEdge) {
        const edgeGeneratedAtMs = Date.parse(fromEdge.provenance.generatedAt);
        if (!kept || (Number.isFinite(edgeGeneratedAtMs) && edgeGeneratedAtMs >= keptGeneratedAtMs)) {
          kept = fromEdge;
          keptGeneratedAtMs = edgeGeneratedAtMs;
          setBoundedMemoryEntry(
            memoryLastForecasts,
            key,
            { value: fromEdge, expiresAt: now + maxAgeMs },
            now,
            MAX_MEMORY_FORECAST_ENTRIES,
          );
        }
      }
    }
  } catch (error) {
    warnStorageFailure("cache_api.match", error, { kind: "forecast-last", slug: key });
  }
  return kept && now - keptGeneratedAtMs <= maxAgeMs ? withCacheStatus(kept, "stale") : null;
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
  const now = Date.now();
  const remembered = memoryForecastFailures.get(key);
  if (remembered) {
    if (remembered.expiresAt > now) return true;
    memoryForecastFailures.delete(key);
  }
  try {
    const match = await getDefaultCacheApi()?.match(buildCacheUrl("forecast-failure", key));
    if (!match) return false;
    const { failedAt } = (await match.json()) as { failedAt?: unknown };
    if (typeof failedAt === "number" && Number.isFinite(failedAt)) {
      const expiresAt = failedAt + FORECAST_FAILURE_TTL_MS;
      if (now < expiresAt) {
        setBoundedMemoryEntry(memoryForecastFailures, key, { value: true, expiresAt }, now);
        return true;
      }
    }
    return false;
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
  const expiresAt = now + ttlMs;
  const writeR2 = options?.writeToR2 !== false && Boolean(env.FORECAST_BUCKET);
  const hitValue =
    forecast.provenance.cacheStatus === "hit" ? forecast : withCacheStatus(forecast, "hit");
  const serializedHit = JSON.stringify(hitValue);
  markImmutableJsonPayload(hitValue, serializedHit);

  const memEntry: MemoryEntry<ForecastResponse> = {
    value: hitValue,
    expiresAt,
    l1ExpiresAt: writeR2 ? Math.min(expiresAt, now + MEMORY_L1_TTL_MS) : expiresAt,
    serialized: serializedHit,
  };
  forecastCacheGeneration += 1;
  setBoundedMemoryEntry(memoryForecastCache, slug, memEntry, now, MAX_MEMORY_FORECAST_ENTRIES);

  const serializedForR2 =
    forecast.provenance.cacheStatus === "hit" ? serializedHit : JSON.stringify(forecast);
  const writes: Promise<void>[] = [];

  if (writeR2 && env.FORECAST_BUCKET) {
    const key = `forecasts/${slug}.json`;
    const envelopeJson = `{"storedAt":${now},"ttlMs":${ttlMs},"expiresAt":${expiresAt},"data":${serializedForR2}}`;
    writes.push(
      env.FORECAST_BUCKET.put(key, envelopeJson, {
        httpMetadata: { contentType: "application/json" },
      })
        .then((putObj) => {
          const etag = extractR2Etag(putObj as { etag?: unknown; httpEtag?: unknown } | null);
          if (etag) memEntry.r2Etag = etag;
        })
        .catch((error) => {
          warnStorageFailure("r2.put", error, { kind: "forecast", slug, key });
        }),
    );
  }

  writes.push(
    writeSerializedToCacheApi({
      kind: "forecast",
      slug,
      serialized: serializedHit,
      expiresAt,
      now,
      backedByR2: writeR2,
    }),
  );

  await Promise.all(writes);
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
  waitUntil?: (p: Promise<unknown>) => void;
}): Promise<T | null> {
  const { env, kind, slug, ttlMs, schema, memoryMap, waitUntil } = params;
  const now = Date.now();
  const checkR2 = Boolean(env.FORECAST_BUCKET);
  const r2Key = `${kind}/${slug}.json`;

  // L1: isolate-local LRU memory.
  const mem = memoryMap.get(slug);
  if (mem) {
    if (mem.expiresAt <= now) {
      memoryMap.delete(slug);
    } else if (!checkR2 || (mem.l1ExpiresAt ?? mem.expiresAt) > now) {
      memoryMap.delete(slug);
      memoryMap.set(slug, mem);
      return mem.value;
    }
  }

  const coalesceScope: object = env.FORECAST_BUCKET ?? DEFAULT_CACHE_COALESCE_SCOPE;
  const coalesceKey = `${kind}:${slug}`;

  return (await coalesceCacheRead(inFlightResourceReads(), coalesceScope, coalesceKey, async () => {
    const readNow = Date.now();
    // L2: POP-local Cache API.
    const cacheApi = getDefaultCacheApi();
    if (cacheApi) {
      try {
        const match = await cacheApi.match(buildCacheUrl(kind, slug));
        if (match) {
          const headerExpiresAt = parseHeaderExpiresAt(match);
          const isExpired = headerExpiresAt !== null && headerExpiresAt <= readNow;
          if (isExpired) {
            cancelUnusedR2Body(match);
          } else {
            const rawText = await match.text();
            const parsed = schema.safeParse(JSON.parse(rawText));
            if (parsed.success) {
              const effectiveExpiresAt = headerExpiresAt ?? readNow + ttlMs;
              const serialized =
                match.headers.get(CACHE_CANONICAL_HEADER) === "1" ? rawText : undefined;
              const r2Etag = parseHeaderR2Etag(match);
              if (typeof parsed.data === "object" && parsed.data !== null) {
                markImmutableJsonPayload(parsed.data, serialized);
              }
              setBoundedMemoryEntry(
                memoryMap,
                slug,
                {
                  value: parsed.data,
                  expiresAt: effectiveExpiresAt,
                  l1ExpiresAt: checkR2
                    ? Math.min(effectiveExpiresAt, readNow + MEMORY_L1_TTL_MS)
                    : effectiveExpiresAt,
                  ...(r2Etag ? { r2Etag } : {}),
                  ...(serialized !== undefined ? { serialized } : {}),
                },
                readNow,
              );
              return parsed.data;
            }
          }
        }
      } catch (error) {
        warnStorageFailure("cache_api.match", error, { kind, slug });
      }
    }

    // L3: R2 origin bucket with conditional ETag skip + read-through promotion into L1 + L2.
    if (env.FORECAST_BUCKET) {
      let r2Failed = false;
      const conditionalEtag =
        mem?.r2Etag && mem.expiresAt > readNow ? mem.r2Etag : undefined;
      try {
        const obj = await getR2Object(env.FORECAST_BUCKET, r2Key, conditionalEtag);
        if (obj) {
          if (isUnchangedR2Object(obj, conditionalEtag) && mem && mem.expiresAt > readNow) {
            cancelUnusedR2Body(obj);
            mem.l1ExpiresAt = Math.min(mem.expiresAt, readNow + MEMORY_L1_TTL_MS);
            memoryMap.delete(slug);
            memoryMap.set(slug, mem);
            const serialized = mem.serialized ?? JSON.stringify(mem.value);
            mem.serialized = serialized;
            if (typeof mem.value === "object" && mem.value !== null) {
              markImmutableJsonPayload(mem.value, serialized);
            }
            const promote = writeSerializedToCacheApi({
              kind,
              slug,
              serialized,
              expiresAt: mem.expiresAt,
              now: readNow,
              backedByR2: true,
              r2Etag: mem.r2Etag,
            });
            if (waitUntil) {
              waitUntil(promote);
            } else {
              await promote;
            }
            return mem.value;
          }
          const objEtag = extractR2Etag(obj);
          const envelope =
            typeof obj.json === "function"
              ? ((await obj.json()) as StoredEnvelope<unknown>)
              : null;
          if (
            envelope &&
            readNow - envelope.storedAt < ttlMs &&
            !hidesMissingReadings(kind, envelope)
          ) {
            const parsed = schema.safeParse(envelope.data);
            if (parsed.success) {
              const envelopeExpiresAt = envelope.storedAt + ttlMs;
              const serialized = JSON.stringify(parsed.data);
              if (typeof parsed.data === "object" && parsed.data !== null) {
                markImmutableJsonPayload(parsed.data, serialized);
              }
              setBoundedMemoryEntry(
                memoryMap,
                slug,
                {
                  value: parsed.data,
                  expiresAt: envelopeExpiresAt,
                  l1ExpiresAt: Math.min(envelopeExpiresAt, readNow + MEMORY_L1_TTL_MS),
                  r2Etag: objEtag,
                  serialized,
                },
                readNow,
              );
              const promote = writeSerializedToCacheApi({
                kind,
                slug,
                serialized,
                expiresAt: envelopeExpiresAt,
                now: readNow,
                backedByR2: true,
                r2Etag: objEtag,
              });
              if (waitUntil) {
                waitUntil(promote);
              } else {
                await promote;
              }
              return parsed.data;
            }
          }
        }
      } catch (error) {
        r2Failed = true;
        warnStorageFailure("r2.get", error, { kind, slug, key: r2Key });
      }
      if (r2Failed && mem && mem.expiresAt > readNow) {
        memoryMap.delete(slug);
        memoryMap.set(slug, mem);
        return mem.value;
      }
    }

    return null;
  })) as T | null;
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
  const expiresAt = now + ttlMs;
  const writeR2 = Boolean(env.FORECAST_BUCKET);
  const serializedValue = JSON.stringify(value);
  if (typeof value === "object" && value !== null) {
    markImmutableJsonPayload(value, serializedValue);
  }

  const memEntry: MemoryEntry<T> = {
    value,
    expiresAt,
    l1ExpiresAt: writeR2 ? Math.min(expiresAt, now + MEMORY_L1_TTL_MS) : expiresAt,
    serialized: serializedValue,
  };
  setBoundedMemoryEntry(memoryMap, slug, memEntry, now);

  const writes: Promise<void>[] = [];

  if (env.FORECAST_BUCKET) {
    const key = `${kind}/${slug}.json`;
    const envelopeJson =
      kind === "observations"
        ? `{"storedAt":${now},"marksMissing":true,"data":${serializedValue}}`
        : `{"storedAt":${now},"data":${serializedValue}}`;
    writes.push(
      env.FORECAST_BUCKET.put(key, envelopeJson, {
        httpMetadata: { contentType: "application/json" },
      })
        .then((putObj) => {
          const etag = extractR2Etag(putObj as { etag?: unknown; httpEtag?: unknown } | null);
          if (etag) memEntry.r2Etag = etag;
        })
        .catch((error) => {
          warnStorageFailure("r2.put", error, { kind, slug, key });
        }),
    );
  }

  writes.push(
    writeSerializedToCacheApi({
      kind,
      slug,
      serialized: serializedValue,
      expiresAt,
      now,
      backedByR2: writeR2,
    }),
  );

  await Promise.all(writes);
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
  options?: { waitUntil?: (p: Promise<unknown>) => void },
): Promise<ObservationsResponse | null> {
  return getCachedResource({
    env,
    kind: "observations",
    slug,
    ttlMs: OBSERVATIONS_TTL_MS,
    schema: ObservationsResponseSchema,
    memoryMap: memoryObservationsCache,
    waitUntil: options?.waitUntil,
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

export async function getCachedAlerts(
  env: Env,
  slug: string,
  options?: { waitUntil?: (p: Promise<unknown>) => void },
): Promise<AlertsResponse | null> {
  return getCachedResource({
    env,
    kind: "alerts",
    slug,
    ttlMs: ALERTS_TTL_MS,
    schema: AlertsResponseSchema,
    memoryMap: memoryAlertsCache,
    waitUntil: options?.waitUntil,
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
