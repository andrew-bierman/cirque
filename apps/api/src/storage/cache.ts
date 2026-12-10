import {
  type AccuracyScorecard,
  AccuracyScorecardSchema,
  type ForecastResponse,
  ForecastResponseSchema,
  type ObservationsResponse,
  ObservationsResponseSchema,
} from "@cirque/contracts";
import accuracyFixture from "../../../../packages/contracts/fixtures/accuracy-scorecard.json";
import type { Env } from "../types";

interface MemoryEntry<T> {
  value: T;
  expiresAt: number;
}

interface StoredEnvelope<T> {
  storedAt: number;
  data: T;
}

const FORECAST_TTL_MS = 90 * 60 * 1000;
const OBSERVATIONS_TTL_MS = 15 * 60 * 1000;

const memoryForecastCache = new Map<string, MemoryEntry<ForecastResponse>>();
const memoryObservationsCache = new Map<string, MemoryEntry<ObservationsResponse>>();

function getDefaultCacheApi(): Cache | null {
  try {
    const maybeCaches = (globalThis as unknown as { caches?: { default?: Cache } }).caches;
    return maybeCaches?.default ?? null;
  } catch {
    return null;
  }
}

function buildCacheUrl(kind: "forecast" | "observations", slug: string): string {
  return `https://cache.cirque.internal/v1/${kind}/${encodeURIComponent(slug)}`;
}

export function clearInMemoryCaches(): void {
  memoryForecastCache.clear();
  memoryObservationsCache.clear();
}

export async function getCachedForecast(env: Env, slug: string): Promise<ForecastResponse | null> {
  const now = Date.now();
  const r2Key = `forecasts/${slug}.json`;

  if (env.FORECAST_BUCKET) {
    try {
      const obj = await env.FORECAST_BUCKET.get(r2Key);
      if (obj) {
        const envelope = (await obj.json()) as StoredEnvelope<unknown>;
        if (envelope && now - envelope.storedAt < FORECAST_TTL_MS) {
          const parsed = ForecastResponseSchema.safeParse(envelope.data);
          if (parsed.success) {
            return {
              ...parsed.data,
              provenance: {
                ...parsed.data.provenance,
                cacheStatus: "hit",
              },
            };
          }
        }
      }
    } catch {
      // Fall through to Cache API / memory fallback
    }
  }

  const cacheApi = getDefaultCacheApi();
  if (cacheApi) {
    try {
      const match = await cacheApi.match(buildCacheUrl("forecast", slug));
      if (match) {
        const raw = await match.json();
        const parsed = ForecastResponseSchema.safeParse(raw);
        if (parsed.success) {
          return {
            ...parsed.data,
            provenance: {
              ...parsed.data.provenance,
              cacheStatus: "hit",
            },
          };
        }
      }
    } catch {
      // Fall through to in-memory cache
    }
  }

  const mem = memoryForecastCache.get(slug);
  if (mem && mem.expiresAt > now) {
    return {
      ...mem.value,
      provenance: {
        ...mem.value.provenance,
        cacheStatus: "hit",
      },
    };
  }
  if (mem) {
    memoryForecastCache.delete(slug);
  }

  return null;
}

export async function putCachedForecast(
  env: Env,
  slug: string,
  forecast: ForecastResponse,
): Promise<void> {
  const now = Date.now();
  const ttlMs = forecast.provenance.cacheStatus === "fallback" ? 2 * 60 * 1000 : FORECAST_TTL_MS;

  memoryForecastCache.set(slug, {
    value: forecast,
    expiresAt: now + ttlMs,
  });

  if (env.FORECAST_BUCKET) {
    try {
      const envelope: StoredEnvelope<ForecastResponse> = {
        storedAt: now,
        data: forecast,
      };
      await env.FORECAST_BUCKET.put(`forecasts/${slug}.json`, JSON.stringify(envelope), {
        httpMetadata: { contentType: "application/json" },
      });
    } catch {
      // Best-effort storage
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
    } catch {
      // Best-effort Cache API write
    }
  }
}

export async function recordForecastRun(env: Env, forecast: ForecastResponse): Promise<void> {
  if (!env.DB) return;
  try {
    const id = `${forecast.resortSlug}:${forecast.provenance.generatedAt}`;
    await env.DB.prepare(
      `INSERT OR REPLACE INTO forecast_runs (
        id, resort_slug, generated_at, engine_version, ml_model_version,
        cache_status, models_used, snow_24h_p50_cm, snow_48h_p50_cm,
        snow_7d_p50_cm, powder_score, payload_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(
        id,
        forecast.resortSlug,
        forecast.provenance.generatedAt,
        forecast.provenance.engineVersion,
        forecast.provenance.mlModelVersion,
        forecast.provenance.cacheStatus,
        JSON.stringify(forecast.provenance.modelsUsed),
        forecast.bands.mid.snow24h.p50Cm,
        forecast.bands.mid.snow48h.p50Cm,
        forecast.bands.mid.snow7d.p50Cm,
        forecast.bands.mid.powderScore,
        JSON.stringify(forecast),
      )
      .run();
  } catch {
    // Do not fail forecast responses if D1 is not migrated or unavailable
  }
}

export async function getCachedObservations(
  env: Env,
  slug: string,
): Promise<ObservationsResponse | null> {
  const now = Date.now();
  const r2Key = `observations/${slug}.json`;

  if (env.FORECAST_BUCKET) {
    try {
      const obj = await env.FORECAST_BUCKET.get(r2Key);
      if (obj) {
        const envelope = (await obj.json()) as StoredEnvelope<unknown>;
        if (envelope && now - envelope.storedAt < OBSERVATIONS_TTL_MS) {
          const parsed = ObservationsResponseSchema.safeParse(envelope.data);
          if (parsed.success) return parsed.data;
        }
      }
    } catch {
      // Fall through
    }
  }

  const cacheApi = getDefaultCacheApi();
  if (cacheApi) {
    try {
      const match = await cacheApi.match(buildCacheUrl("observations", slug));
      if (match) {
        const parsed = ObservationsResponseSchema.safeParse(await match.json());
        if (parsed.success) return parsed.data;
      }
    } catch {
      // Fall through
    }
  }

  const mem = memoryObservationsCache.get(slug);
  if (mem && mem.expiresAt > now) {
    return mem.value;
  }
  if (mem) {
    memoryObservationsCache.delete(slug);
  }
  return null;
}

export async function putCachedObservations(
  env: Env,
  slug: string,
  obs: ObservationsResponse,
): Promise<void> {
  const now = Date.now();
  memoryObservationsCache.set(slug, {
    value: obs,
    expiresAt: now + OBSERVATIONS_TTL_MS,
  });

  if (env.FORECAST_BUCKET) {
    try {
      await env.FORECAST_BUCKET.put(
        `observations/${slug}.json`,
        JSON.stringify({ storedAt: now, data: obs }),
        { httpMetadata: { contentType: "application/json" } },
      );
    } catch {
      // Best-effort
    }
  }

  const cacheApi = getDefaultCacheApi();
  if (cacheApi) {
    try {
      await cacheApi.put(
        buildCacheUrl("observations", slug),
        new Response(JSON.stringify(obs), {
          headers: {
            "content-type": "application/json",
            "cache-control": `public, max-age=${Math.floor(OBSERVATIONS_TTL_MS / 1000)}`,
          },
        }),
      );
    } catch {
      // Best-effort
    }
  }
}

export async function getLatestScorecard(env: Env): Promise<AccuracyScorecard> {
  if (env.DB) {
    try {
      const row = await env.DB.prepare(
        "SELECT scorecard_json FROM verification_snapshots ORDER BY updated_at DESC LIMIT 1",
      ).first<{ scorecard_json?: string }>();
      if (row?.scorecard_json) {
        const parsed = AccuracyScorecardSchema.safeParse(JSON.parse(row.scorecard_json));
        if (parsed.success) {
          return parsed.data;
        }
      }
    } catch {
      // Fall back to fixture when D1 snapshot table is empty or unprovisioned
    }
  }

  return AccuracyScorecardSchema.parse(accuracyFixture);
}
