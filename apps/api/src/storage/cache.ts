import {
  type AccuracyScorecard,
  AccuracyScorecardSchema,
  type AlertsResponse,
  AlertsResponseSchema,
  type ForecastResponse,
  ForecastResponseSchema,
  type ObservationsResponse,
  ObservationsResponseSchema,
} from "@cirque/contracts";
import { z } from "zod";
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
const ALERTS_TTL_MS = 15 * 60 * 1000;

const memoryForecastCache = new Map<string, MemoryEntry<ForecastResponse>>();
const memoryObservationsCache = new Map<string, MemoryEntry<ObservationsResponse>>();
const memoryAlertsCache = new Map<string, MemoryEntry<AlertsResponse>>();

function getDefaultCacheApi(): Cache | null {
  try {
    const maybeCaches = (globalThis as unknown as { caches?: { default?: Cache } }).caches;
    return maybeCaches?.default ?? null;
  } catch {
    return null;
  }
}

function buildCacheUrl(kind: "forecast" | "observations" | "alerts", slug: string): string {
  return `https://cache.cirque.internal/v1/${kind}/${encodeURIComponent(slug)}`;
}

export function clearInMemoryCaches(): void {
  memoryForecastCache.clear();
  memoryObservationsCache.clear();
  memoryAlertsCache.clear();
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
        if (envelope && now - envelope.storedAt < ttlMs) {
          const parsed = schema.safeParse(envelope.data);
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
      const match = await cacheApi.match(buildCacheUrl(kind, slug));
      if (match) {
        const parsed = schema.safeParse(await match.json());
        if (parsed.success) return parsed.data;
      }
    } catch {
      // Fall through
    }
  }

  const mem = memoryMap.get(slug);
  if (mem && mem.expiresAt > now) {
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
  memoryMap.set(slug, {
    value,
    expiresAt: now + ttlMs,
  });

  if (env.FORECAST_BUCKET) {
    try {
      await env.FORECAST_BUCKET.put(
        `${kind}/${slug}.json`,
        JSON.stringify({ storedAt: now, data: value }),
        {
          httpMetadata: { contentType: "application/json" },
        },
      );
    } catch {
      // Best-effort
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
    } catch {
      // Best-effort
    }
  }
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

function parseNumericRecord(raw: unknown): Record<string, number> {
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
  } catch {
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
): Promise<void> {
  if (!env.DB) return;
  try {
    const issuedAt = forecast.provenance.generatedAt;
    const issuedMs = Date.parse(issuedAt);
    const baseMs = Number.isFinite(issuedMs) ? issuedMs : Date.now();
    const mid = forecast.bands.mid;

    const horizons = [
      {
        horizonHours: 24,
        range: mid.snow24h,
        modelTotals: Object.fromEntries(forecast.models.map((m) => [m.modelId, m.snow24hCm])),
      },
      {
        horizonHours: 48,
        range: mid.snow48h,
        modelTotals: Object.fromEntries(forecast.models.map((m) => [m.modelId, m.snow48hCm])),
      },
    ];

    for (const item of horizons) {
      const id = `${forecast.resortSlug}:${issuedAt}:${item.horizonHours}h:mid`;
      const targetWindowEnd = new Date(baseMs + item.horizonHours * 3600 * 1000).toISOString();
      await env.DB.prepare(
        `INSERT OR REPLACE INTO forecast_ledger (
          id, resort_slug, issued_at, target_window_start, target_window_end,
          horizon_hours, band_key, cirque_p10_cm, cirque_p50_cm, cirque_p90_cm,
          model_totals_json, edge_model_version
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
        .bind(
          id,
          forecast.resortSlug,
          issuedAt,
          issuedAt,
          targetWindowEnd,
          item.horizonHours,
          "mid",
          item.range.p10Cm,
          item.range.p50Cm,
          item.range.p90Cm,
          JSON.stringify(item.modelTotals),
          edgeModelVersion,
        )
        .run();
    }
  } catch {
    // Best-effort archiving: never fail scheduled refreshes if D1 is unavailable
  }
}

interface RawLedgerRow {
  id: string;
  resort_slug: string;
  issued_at: string;
  target_window_start: string;
  target_window_end: string;
  horizon_hours: number;
  band_key: string;
  cirque_p10_cm: number;
  cirque_p50_cm: number;
  cirque_p90_cm: number;
  model_totals_json: string;
  edge_model_version: string;
  created_at?: string;
}

interface RawVerificationScoreRow {
  id: string;
  ledger_id: string;
  resort_slug: string;
  observed_snow_cm: number;
  observed_swe_mm: number | null;
  cirque_error_cm: number;
  crps_cm: number;
  within_p10_p90: number | boolean;
  raw_model_errors_json: string;
  scored_at: string;
}

/**
 * Queries archived pre-event forecasts and post-event verification scores from D1,
 * returning an empty summary when D1 is unbound or unavailable.
 */
export async function getVerificationLedger(
  env: Env,
  options?: { resort?: string; limit?: number },
): Promise<VerificationLedgerResponse> {
  const resort = options?.resort?.trim() || undefined;
  const rawLimit = options?.limit;
  const limit =
    typeof rawLimit === "number" && Number.isFinite(rawLimit)
      ? Math.min(200, Math.max(1, Math.floor(rawLimit)))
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
    const ledgerSql = resort
      ? `SELECT id, resort_slug, issued_at, target_window_start, target_window_end,
          horizon_hours, band_key, cirque_p10_cm, cirque_p50_cm, cirque_p90_cm,
          model_totals_json, edge_model_version, created_at
         FROM forecast_ledger
         WHERE resort_slug = ?
         ORDER BY issued_at DESC, horizon_hours ASC
         LIMIT ?`
      : `SELECT id, resort_slug, issued_at, target_window_start, target_window_end,
          horizon_hours, band_key, cirque_p10_cm, cirque_p50_cm, cirque_p90_cm,
          model_totals_json, edge_model_version, created_at
         FROM forecast_ledger
         ORDER BY issued_at DESC, horizon_hours ASC
         LIMIT ?`;

    const ledgerResult = resort
      ? await env.DB.prepare(ledgerSql).bind(resort, limit).all<RawLedgerRow>()
      : await env.DB.prepare(ledgerSql).bind(limit).all<RawLedgerRow>();

    const entries: LedgerEntry[] = (ledgerResult?.results ?? []).map((row) =>
      LedgerEntrySchema.parse({
        id: row.id,
        resortSlug: row.resort_slug,
        issuedAt: row.issued_at,
        targetWindowStart: row.target_window_start,
        targetWindowEnd: row.target_window_end,
        horizonHours: Number(row.horizon_hours),
        bandKey: row.band_key,
        cirqueP10Cm: Number(row.cirque_p10_cm),
        cirqueP50Cm: Number(row.cirque_p50_cm),
        cirqueP90Cm: Number(row.cirque_p90_cm),
        modelTotals: parseNumericRecord(row.model_totals_json),
        edgeModelVersion: row.edge_model_version,
        ...(row.created_at ? { createdAt: row.created_at } : {}),
      }),
    );

    let scores: VerificationScoreEntry[] = [];
    try {
      const scoresSql = resort
        ? `SELECT id, ledger_id, resort_slug, observed_snow_cm, observed_swe_mm,
            cirque_error_cm, crps_cm, within_p10_p90, raw_model_errors_json, scored_at
           FROM verification_scores
           WHERE resort_slug = ?
           ORDER BY scored_at DESC
           LIMIT ?`
        : `SELECT id, ledger_id, resort_slug, observed_snow_cm, observed_swe_mm,
            cirque_error_cm, crps_cm, within_p10_p90, raw_model_errors_json, scored_at
           FROM verification_scores
           ORDER BY scored_at DESC
           LIMIT ?`;

      const scoresResult = resort
        ? await env.DB.prepare(scoresSql).bind(resort, limit).all<RawVerificationScoreRow>()
        : await env.DB.prepare(scoresSql).bind(limit).all<RawVerificationScoreRow>();

      scores = (scoresResult?.results ?? []).map((row) =>
        VerificationScoreEntrySchema.parse({
          id: row.id,
          ledgerId: row.ledger_id,
          resortSlug: row.resort_slug,
          observedSnowCm: Number(row.observed_snow_cm),
          observedSweMm:
            row.observed_swe_mm === null || row.observed_swe_mm === undefined
              ? null
              : Number(row.observed_swe_mm),
          cirqueErrorCm: Number(row.cirque_error_cm),
          crpsCm: Number(row.crps_cm),
          withinP10P90: Boolean(row.within_p10_p90),
          rawModelErrors: parseNumericRecord(row.raw_model_errors_json),
          scoredAt: row.scored_at,
        }),
      );
    } catch {
      scores = [];
    }

    let totalArchived = entries.length;
    try {
      const countSql = resort
        ? "SELECT COUNT(*) AS total FROM forecast_ledger WHERE resort_slug = ?"
        : "SELECT COUNT(*) AS total FROM forecast_ledger";
      const countRow = resort
        ? await env.DB.prepare(countSql).bind(resort).first<{ total?: number }>()
        : await env.DB.prepare(countSql).first<{ total?: number }>();
      if (typeof countRow?.total === "number" && Number.isFinite(countRow.total)) {
        totalArchived = countRow.total;
      }
    } catch {
      totalArchived = entries.length;
    }

    return VerificationLedgerResponseSchema.parse({
      entries,
      scores,
      totalArchived,
      source: "d1",
    });
  } catch {
    return {
      entries: [],
      scores: [],
      totalArchived: 0,
      source: "empty",
    };
  }
}
