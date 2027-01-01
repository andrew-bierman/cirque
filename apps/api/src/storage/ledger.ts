import {
  type AccuracyScorecard,
  AccuracyScorecardSchema,
  CIRQUE_MODEL_DISPLAY_NAME,
  type ForecastResponse,
  getResortBySlug,
  type LiveModelVerification,
  type LiveVerificationBreakdown,
  type LiveVerificationSummary,
} from "@cirque/contracts";
import {
  THRESHOLD_12IN_CM,
  crpsFromMeanPinballCm,
  estimateExceedanceProbability,
  perRequest,
} from "@cirque/weather-core";
import { asc, count, desc, eq } from "drizzle-orm";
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
import { markImmutableJsonPayload } from "../routes/http-cache";
import type { Env } from "../types";
import { warnStorageFailure } from "./cache";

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


const SCORECARD_CACHE_TTL_MS = 5 * 60 * 1000;
const LIVE_SUMMARY_CACHE_TTL_MS = 5 * 60 * 1000;
const LEDGER_CACHE_TTL_MS = 60 * 1000;
const MAX_LEDGER_CACHE_ENTRIES = 128;
const PARSED_ACCURACY_FIXTURE: AccuracyScorecard = AccuracyScorecardSchema.parse(accuracyFixture);
markImmutableJsonPayload(PARSED_ACCURACY_FIXTURE);

interface TtlEntry<T> {
  value: T;
  expiresAt: number;
}

interface GenerationTtlEntry<T> extends TtlEntry<T> {
  generation: number;
}

let ledgerCacheGenerations = new WeakMap<D1Database, number>();
let scorecardCache = new WeakMap<D1Database, TtlEntry<AccuracyScorecard>>();
let inFlightScorecards = perRequest(() => new WeakMap<D1Database, Promise<AccuracyScorecard>>());
let liveSummaryCache = new WeakMap<D1Database, TtlEntry<LiveVerificationSummary>>();
let inFlightLiveSummaries = perRequest(() => new WeakMap<D1Database, Promise<LiveVerificationSummary>>());
let ledgerReadCache = new WeakMap<
  D1Database,
  Map<string, GenerationTtlEntry<VerificationLedgerResponse>>
>();
let inFlightLedgers = perRequest(() => new WeakMap<D1Database, Map<string, Promise<VerificationLedgerResponse>>>());

/**
 * Returns the monotonic write generation for a D1 binding so external read caches
 * (e.g. track-record) stay coherent with `invalidateLedgerCaches`.
 */
export function getLedgerCacheGeneration(db: D1Database): number {
  return ledgerCacheGenerations.get(db) ?? 0;
}

function setBoundedLedgerCacheEntry(
  cache: Map<string, GenerationTtlEntry<VerificationLedgerResponse>>,
  key: string,
  entry: GenerationTtlEntry<VerificationLedgerResponse>,
  now: number,
  currentGen: number,
): void {
  cache.delete(key);
  if (cache.size >= MAX_LEDGER_CACHE_ENTRIES) {
    for (const [existingKey, existing] of cache) {
      if (existing.expiresAt <= now || existing.generation !== currentGen) {
        cache.delete(existingKey);
      }
    }
    while (cache.size >= MAX_LEDGER_CACHE_ENTRIES) {
      const oldestKey = cache.keys().next().value;
      if (oldestKey === undefined) break;
      cache.delete(oldestKey);
    }
  }
  cache.set(key, entry);
}

/**
 * Invalidates isolate-local D1 ledger/summary read caches for a D1 binding after writes.
 */
export function invalidateLedgerCaches(db?: D1Database): void {
  if (!db) return;
  ledgerCacheGenerations.set(db, getLedgerCacheGeneration(db) + 1);
  scorecardCache.delete(db);
  liveSummaryCache.delete(db);
  ledgerReadCache.delete(db);
}

export function clearLedgerMemoryCaches(): void {
  ledgerCacheGenerations = new WeakMap();
  scorecardCache = new WeakMap();
  inFlightScorecards = perRequest(() => new WeakMap());
  liveSummaryCache = new WeakMap();
  inFlightLiveSummaries = perRequest(() => new WeakMap());
  ledgerReadCache = new WeakMap();
  inFlightLedgers = perRequest(() => new WeakMap());
}

export async function getLatestScorecard(env: Env): Promise<AccuracyScorecard> {
  if (!env.DB) {
    return PARSED_ACCURACY_FIXTURE;
  }

  const dbBinding = env.DB;
  const now = Date.now();
  const cached = scorecardCache.get(dbBinding);
  if (cached && cached.expiresAt > now) {
    return cached.value;
  }

  const existing = inFlightScorecards().get(dbBinding);
  if (existing) {
    return existing;
  }

  const startGen = getLedgerCacheGeneration(dbBinding);
  const loadPromise = (async (): Promise<AccuracyScorecard> => {
    try {
      const db = createDb(dbBinding);
      const rows = await db
        .select({ scorecardJson: verificationSnapshots.scorecardJson })
        .from(verificationSnapshots)
        .orderBy(desc(verificationSnapshots.updatedAt))
        .limit(1);
      const row = rows[0];
      if (row?.scorecardJson) {
        const parsed = AccuracyScorecardSchema.safeParse(JSON.parse(row.scorecardJson));
        if (parsed.success) {
          markImmutableJsonPayload(parsed.data);
          if (getLedgerCacheGeneration(dbBinding) === startGen) {
            scorecardCache.set(dbBinding, {
              value: parsed.data,
              expiresAt: Date.now() + SCORECARD_CACHE_TTL_MS,
            });
          }
          return parsed.data;
        }
      }
    } catch (error) {
      warnStorageFailure("d1.get_latest_scorecard", error);
    }
    return PARSED_ACCURACY_FIXTURE;
  })().finally(() => {
    if (inFlightScorecards().get(dbBinding) === loadPromise) {
      inFlightScorecards().delete(dbBinding);
    }
  });

  inFlightScorecards().set(dbBinding, loadPromise);
  return loadPromise;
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
    const record = parsed as Record<string, unknown>;
    const result: Record<string, number> = {};
    for (const key in record) {
      if (!Object.prototype.hasOwnProperty.call(record, key)) continue;
      const value = record[key];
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

function assertFiniteNumber(value: unknown, field: string): number {
  const num = Number(value);
  if (!Number.isFinite(num)) {
    throw new Error(`Invalid numeric value for ${field}`);
  }
  return num;
}

function assertStringField(value: unknown, field: string): string {
  if (typeof value !== "string") {
    throw new Error(`Invalid string value for ${field}`);
  }
  return value;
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

  const r2Task = (async () => {
    if (!env.FORECAST_BUCKET) return;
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
  })();

  const d1Task = (async () => {
    if (!env.DB) return;
    try {
      const db = createDb(env.DB);

      const modelTotals24: Record<string, number> = {};
      const modelTotals48: Record<string, number> = {};
      for (let i = 0; i < forecast.models.length; i += 1) {
        const m = forecast.models[i]!;
        modelTotals24[m.modelId] = m.snow24hCm;
        modelTotals48[m.modelId] = m.snow48hCm;
      }

      const horizons = [
        {
          horizonHours: 24,
          range: mid.snow24h,
          modelTotals: modelTotals24,
          modelVersion: edgeModelVersion,
        },
        {
          horizonHours: 48,
          range: mid.snow48h,
          modelTotals: modelTotals48,
          modelVersion: multiHorizonEdgeModelVersion,
        },
      ];

      await Promise.all(
        horizons.map((item) => {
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
          return db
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
        }),
      );
      invalidateLedgerCaches(env.DB);
    } catch (error) {
      warnStorageFailure("d1.archive_forecast_ledger", error, { resortSlug: forecast.resortSlug });
    }
  })();

  await Promise.all([r2Task, d1Task]);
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
      ? Math.min(500, Math.max(1, Math.floor(rawLimit)))
      : 50;

  if (!env.DB) {
    return {
      entries: [],
      scores: [],
      totalArchived: 0,
      source: "empty",
    };
  }

  const dbBinding = env.DB;
  const flightKey = `${resort ?? "*"}:${limit}`;
  const currentGen = getLedgerCacheGeneration(dbBinding);
  const now = Date.now();
  let dbCache = ledgerReadCache.get(dbBinding);
  const cached = dbCache?.get(flightKey);
  if (cached) {
    if (cached.expiresAt > now && cached.generation === currentGen) {
      dbCache?.delete(flightKey);
      dbCache?.set(flightKey, cached);
      return cached.value;
    }
    dbCache?.delete(flightKey);
  }

  let dbFlights = inFlightLedgers().get(dbBinding);
  if (!dbFlights) {
    dbFlights = new Map();
    inFlightLedgers().set(dbBinding, dbFlights);
  }
  const existingFlight = dbFlights.get(flightKey);
  if (existingFlight) {
    return existingFlight;
  }

  const startGen = currentGen;
  const loadPromise = (async (): Promise<VerificationLedgerResponse> => {
    try {
      const db = createDb(dbBinding);
      const [ledgerRows, scores, countedTotal] = await Promise.all([
        db
          .select()
          .from(forecastLedger)
          .where(resort ? eq(forecastLedger.resortSlug, resort) : undefined)
          .orderBy(desc(forecastLedger.issuedAt), asc(forecastLedger.horizonHours))
          .limit(limit),
        (async (): Promise<VerificationScoreEntry[]> => {
          try {
            const scoreRows = await db
              .select()
              .from(verificationScores)
              .where(resort ? eq(verificationScores.resortSlug, resort) : undefined)
              .orderBy(desc(verificationScores.scoredAt))
              .limit(limit);

            return scoreRows.map((row): VerificationScoreEntry => ({
              id: assertStringField(row.id, "verification_scores.id"),
              ledgerId: assertStringField(row.ledgerId, "verification_scores.ledgerId"),
              resortSlug: assertStringField(row.resortSlug, "verification_scores.resortSlug"),
              observedSnowCm: assertFiniteNumber(
                row.observedSnowCm,
                "verification_scores.observedSnowCm",
              ),
              observedSweMm:
                row.observedSweMm === null || row.observedSweMm === undefined
                  ? null
                  : assertFiniteNumber(row.observedSweMm, "verification_scores.observedSweMm"),
              cirqueErrorCm: assertFiniteNumber(
                row.cirqueErrorCm,
                "verification_scores.cirqueErrorCm",
              ),
              crpsCm: crpsFromMeanPinballCm(
                assertFiniteNumber(row.crpsCm, "verification_scores.crpsCm"),
              ),
              withinP10P90: Boolean(row.withinP10P90),
              rawModelErrors: parseNumericRecord(row.rawModelErrorsJson),
              scoredAt: assertStringField(row.scoredAt, "verification_scores.scoredAt"),
            }));
          } catch (error) {
            warnStorageFailure("d1.get_verification_scores", error, { resort });
            return [];
          }
        })(),
        (async (): Promise<number | null> => {
          try {
            const countRows = await db
              .select({ total: count() })
              .from(forecastLedger)
              .where(resort ? eq(forecastLedger.resortSlug, resort) : undefined);
            const total = countRows[0]?.total;
            return typeof total === "number" && Number.isFinite(total) ? total : null;
          } catch (error) {
            warnStorageFailure("d1.count_forecast_ledger", error, { resort });
            return null;
          }
        })(),
      ]);

      const entries: LedgerEntry[] = ledgerRows.map((row): LedgerEntry => {
        const horizonHours = assertFiniteNumber(row.horizonHours, "forecast_ledger.horizonHours");
        if (!Number.isInteger(horizonHours) || horizonHours <= 0) {
          throw new Error("Invalid positive integer for forecast_ledger.horizonHours");
        }
        return {
          id: assertStringField(row.id, "forecast_ledger.id"),
          resortSlug: assertStringField(row.resortSlug, "forecast_ledger.resortSlug"),
          issuedAt: assertStringField(row.issuedAt, "forecast_ledger.issuedAt"),
          targetWindowStart: assertStringField(
            row.targetWindowStart,
            "forecast_ledger.targetWindowStart",
          ),
          targetWindowEnd: assertStringField(
            row.targetWindowEnd,
            "forecast_ledger.targetWindowEnd",
          ),
          horizonHours,
          bandKey: assertStringField(row.bandKey, "forecast_ledger.bandKey"),
          cirqueP10Cm: assertFiniteNumber(row.cirqueP10Cm, "forecast_ledger.cirqueP10Cm"),
          cirqueP50Cm: assertFiniteNumber(row.cirqueP50Cm, "forecast_ledger.cirqueP50Cm"),
          cirqueP90Cm: assertFiniteNumber(row.cirqueP90Cm, "forecast_ledger.cirqueP90Cm"),
          modelTotals: parseNumericRecord(row.modelTotalsJson),
          edgeModelVersion: assertStringField(
            row.edgeModelVersion,
            "forecast_ledger.edgeModelVersion",
          ),
          ...(row.createdAt ? { createdAt: assertStringField(row.createdAt, "forecast_ledger.createdAt") } : {}),
        };
      });

      const totalArchived =
        countedTotal !== null && Number.isInteger(countedTotal) && countedTotal >= 0
          ? countedTotal
          : entries.length;

      const response: VerificationLedgerResponse = {
        entries,
        scores,
        totalArchived,
        source: "d1",
      };
      if (
        (entries.length > 0 || scores.length > 0) &&
        getLedgerCacheGeneration(dbBinding) === startGen
      ) {
        markImmutableJsonPayload(response);
        if (!dbCache) {
          dbCache = new Map();
          ledgerReadCache.set(dbBinding, dbCache);
        }
        const completedAt = Date.now();
        setBoundedLedgerCacheEntry(
          dbCache,
          flightKey,
          {
            value: response,
            expiresAt: completedAt + LEDGER_CACHE_TTL_MS,
            generation: startGen,
          },
          completedAt,
          startGen,
        );
      }
      return response;
    } catch (error) {
      warnStorageFailure("d1.get_verification_ledger", error, { resort });
      return {
        entries: [],
        scores: [],
        totalArchived: 0,
        source: "empty",
      };
    }
  })().finally(() => {
    if (dbFlights?.get(flightKey) === loadPromise) {
      dbFlights.delete(flightKey);
    }
  });

  dbFlights.set(flightKey, loadPromise);
  return loadPromise;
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
  "slr-rf-lgbm-v2": "Weather-model blend (trained layer off)",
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
  coverageCount: number;
  brierSum: number;
}

function accumulateBreakdown(
  map: Map<string, BreakdownAccumulator>,
  key: string,
  label: string,
  absErr: number,
  crps: number,
  covered: number | null,
  brier: number,
): void {
  let entry = map.get(key);
  if (!entry) {
    entry = {
      label,
      count: 0,
      absErrSum: 0,
      crpsSum: 0,
      coverageSum: 0,
      coverageCount: 0,
      brierSum: 0,
    };
    map.set(key, entry);
  }
  entry.count += 1;
  entry.absErrSum += absErr;
  entry.crpsSum += crps;
  if (covered !== null) {
    entry.coverageSum += covered;
    entry.coverageCount += 1;
  }
  entry.brierSum += brier;
}

function finalizeBreakdowns(map: Map<string, BreakdownAccumulator>): LiveVerificationBreakdown[] {
  return Array.from(map.entries())
    .map(([key, agg]) => ({
      key,
      label: agg.label,
      sampleCount: agg.count,
      maeCm: roundTo(agg.absErrSum / agg.count, 2),
      crpsCm: roundTo(agg.crpsSum / agg.count, 3),
      coverage80pct:
        agg.coverageCount > 0 ? roundTo(agg.coverageSum / agg.coverageCount, 3) : null,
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

  const dbBinding = env.DB;
  const now = Date.now();
  const cached = liveSummaryCache.get(dbBinding);
  if (cached && cached.expiresAt > now) {
    return cached.value;
  }

  const existing = inFlightLiveSummaries().get(dbBinding);
  if (existing) {
    return existing;
  }

  const startGen = getLedgerCacheGeneration(dbBinding);
  const loadPromise = (async (): Promise<LiveVerificationSummary> => {
    try {
      const db = createDb(dbBinding);
      const rows = await db
        .select({
          resortSlug: verificationScores.resortSlug,
          observedSnowCm: verificationScores.observedSnowCm,
          observedSweMm: verificationScores.observedSweMm,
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
      let cirqueCoverageCount = 0;
      let cirqueBrierSum = 0;

      const rawAgg = new Map<string, { count: number; absErrSum: number; brierSum: number }>();
      const regionAgg = new Map<string, BreakdownAccumulator>();
      const edgeModelAgg = new Map<string, BreakdownAccumulator>();
      const regionBySlug = new Map<string, { key: string; label: string }>();

      for (const row of rows) {
        const obs = Number(row.observedSnowCm);
        const cirqueErr = Number(row.cirqueErrorCm);
        const absErr = Math.abs(cirqueErr);
        const crps = crpsFromMeanPinballCm(Number(row.crpsCm));
        // Only a station that registered new snow can say whether a forecast landed
        const covered = row.observedSweMm !== null && obs > 0 ? (row.withinP10P90 ? 1 : 0) : null;
        const y12 = obs >= THRESHOLD_12IN_CM ? 1 : 0;

        cirqueAbsErrSum += absErr;
        cirqueCrpsSum += crps;
        if (covered !== null) {
          cirqueCoverageSum += covered;
          cirqueCoverageCount += 1;
        }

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

        let region = regionBySlug.get(row.resortSlug);
        if (!region) {
          region = classifyVerificationRegion(row.resortSlug);
          regionBySlug.set(row.resortSlug, region);
        }
        accumulateBreakdown(regionAgg, region.key, region.label, absErr, crps, covered, brier);

        const edgeModelKey = row.edgeModelVersion?.trim() || "unknown";
        const edgeModelLabel = EDGE_MODEL_DISPLAY_NAMES[edgeModelKey] ?? edgeModelKey;
        accumulateBreakdown(edgeModelAgg, edgeModelKey, edgeModelLabel, absErr, crps, covered, brier);

        const rawErrors = parseNumericRecord(row.rawModelErrorsJson);
        for (const modelId in rawErrors) {
          if (!Object.prototype.hasOwnProperty.call(rawErrors, modelId)) continue;
          const errCm = rawErrors[modelId]!;
          let entry = rawAgg.get(modelId);
          if (!entry) {
            entry = { count: 0, absErrSum: 0, brierSum: 0 };
            rawAgg.set(modelId, entry);
          }
          const modelTotalCm = obs + errCm;
          const pModel12 = modelTotalCm >= THRESHOLD_12IN_CM ? 1 : 0;
          entry.count += 1;
          entry.absErrSum += Math.abs(errCm);
          entry.brierSum += (pModel12 - y12) ** 2;
        }
      }

      const n = rows.length;
      const cirqueMetric: LiveModelVerification = {
        modelId: "cirque",
        displayName: MODEL_DISPLAY_NAMES.cirque,
        sampleCount: n,
        maeCm: roundTo(cirqueAbsErrSum / n, 2),
        crpsCm: roundTo(cirqueCrpsSum / n, 3),
        coverage80pct:
          cirqueCoverageCount > 0 ? roundTo(cirqueCoverageSum / cirqueCoverageCount, 3) : null,
        coverageSampleCount: cirqueCoverageCount,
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

      const summary: LiveVerificationSummary = {
        sampleCount: n,
        lastVerifiedAt: rows[0]?.scoredAt ?? null,
        source: "d1",
        models: [cirqueMetric, ...rawMetrics],
        regions: finalizeBreakdowns(regionAgg),
        edgeModels: finalizeBreakdowns(edgeModelAgg),
      };
      markImmutableJsonPayload(summary);

      if (getLedgerCacheGeneration(dbBinding) === startGen) {
        liveSummaryCache.set(dbBinding, {
          value: summary,
          expiresAt: Date.now() + LIVE_SUMMARY_CACHE_TTL_MS,
        });
      }

      return summary;
    } catch (error) {
      warnStorageFailure("d1.get_live_verification_summary", error);
      return {
        sampleCount: 0,
        lastVerifiedAt: null,
        source: "empty",
        models: [],
      };
    }
  })().finally(() => {
    if (inFlightLiveSummaries().get(dbBinding) === loadPromise) {
      inFlightLiveSummaries().delete(dbBinding);
    }
  });

  inFlightLiveSummaries().set(dbBinding, loadPromise);
  return loadPromise;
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

const inFlightR2ArchiveListings = perRequest(() => new WeakMap<
  object,
  Map<string, Promise<R2ArchiveIndexResponse>>
>());

/**
 * Lists archived NWP forecast runs or scored verification batches in R2 under
 * `archive/{forecasts|verification}/[YYYY-MM-DD/[resort/]]`.
 * Coalesces concurrent identical listings per R2 bucket to avoid duplicate Class A `list()` calls.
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

  let bucketFlights = inFlightR2ArchiveListings().get(bucket);
  if (!bucketFlights) {
    bucketFlights = new Map();
    inFlightR2ArchiveListings().set(bucket, bucketFlights);
  }
  const flightKey = `${prefix}:${limit}`;
  const existingFlight = bucketFlights.get(flightKey);
  if (existingFlight) {
    return existingFlight;
  }

  const listPromise = (async (): Promise<R2ArchiveIndexResponse> => {
    try {
      const listed = await bucket.list!({ prefix, limit });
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
  })().finally(() => {
    if (bucketFlights?.get(flightKey) === listPromise) {
      bucketFlights.delete(flightKey);
    }
  });

  bucketFlights.set(flightKey, listPromise);
  return listPromise;
}
