import { RESORTS_CATALOG } from "@cirque/contracts";
import {
  type CalibrationObservationRecord,
  type FitOnlineCalibrationOptions,
  type OnlineCalibrationProfile,
  type WalkForwardBacktestOptions,
  type WalkForwardBacktestResult,
  estimateNewSnowCm,
  fitOnlineCalibrationProfile,
  hasSnotelStation,
  runWalkForwardCalibrationBacktest,
  perRequest,
} from "@cirque/weather-core";
import { desc, eq, sql } from "drizzle-orm";
import { createDb } from "../db/client";
import { forecastLedger, verificationScores } from "../db/schema";
import type { Env } from "../types";
import { warnStorageFailure } from "./cache";
import { parseNumericRecord } from "./ledger";

const CALIBRATION_TTL_MS = 30 * 60 * 1000;

interface CalibrationCacheEntry {
  value: Map<string, OnlineCalibrationProfile>;
  expiresAt: number;
}

let memoryCalibrationCache = new WeakMap<D1Database, CalibrationCacheEntry>();
let inFlightCalibrationLoads = perRequest(() => new WeakMap<
  D1Database,
  Promise<Map<string, OnlineCalibrationProfile>>
>());

export function clearCalibrationMemoryCache(): void {
  memoryCalibrationCache = new WeakMap();
  inFlightCalibrationLoads = perRequest(() => new WeakMap());
}

const CALIBRATION_LOOKBACK_DAYS = 90;
const CALIBRATION_QUERY_LIMIT = 5000;

let snotelStationSlugs: ReadonlySet<string> | undefined;

function getSnotelStationSlugs(): ReadonlySet<string> {
  if (!snotelStationSlugs) {
    const slugs = new Set<string>();
    for (const resort of RESORTS_CATALOG) {
      if (hasSnotelStation(resort)) {
        slugs.add(resort.slug);
      }
    }
    snotelStationSlugs = slugs;
  }
  return snotelStationSlugs;
}

const SWE_MATCH_TOLERANCE_MS = 3 * 3600_000;

/**
 * Reads at most one checked forecast per resort, band, horizon and day. Forecasts are issued every
 * two hours, so taking simply the newest rows covered about 2.5 days instead of 90, and counted one
 * dry spell as dozens of independent misses.
 */
async function readVerificationRecordsForCalibration(
  env: Env,
  options?: { nowMs?: number; maxAgeDays?: number; limit?: number; stationOnly?: boolean },
): Promise<CalibrationObservationRecord[]> {
  if (!env.DB) return [];
  const nowMs = options?.nowMs ?? Date.now();
  const maxAgeDays = options?.maxAgeDays ?? CALIBRATION_LOOKBACK_DAYS;
  const earliestIso = new Date(nowMs - maxAgeDays * 24 * 3600_000).toISOString();
  const db = createDb(env.DB);
  const stationSlugs = getSnotelStationSlugs();
  const stationOnly = options?.stationOnly === true;
  const stationFilter = stationOnly
    ? sql`and l.resort_slug in (${sql.join(
        [...stationSlugs].map((slug) => sql`${slug}`),
        sql`, `,
      )})`
    : sql``;
  const rows = await db
    .select({
      resortSlug: verificationScores.resortSlug,
      bandKey: forecastLedger.bandKey,
      observedSnowCm: verificationScores.observedSnowCm,
      observedSweMm: verificationScores.observedSweMm,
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
    .where(
      sql`${forecastLedger.id} in (
        select id from (
          select l.id, row_number() over (
            partition by l.resort_slug, l.band_key, l.horizon_hours, substr(l.target_window_end, 1, 10)
            order by l.target_window_end
          ) as day_rank
          from forecast_ledger l
          join verification_scores s on s.ledger_id = l.id
          where l.target_window_end >= ${earliestIso} ${stationFilter}
        ) where day_rank = 1
      )`,
    )
    .orderBy(desc(forecastLedger.targetWindowEnd))
    .limit(options?.limit ?? CALIBRATION_QUERY_LIMIT);

  // `observedSweMm` is the station's total at the window end, so an earlier row gives the start.
  const sweByStation = new Map<string, Array<{ endMs: number; sweMm: number }>>();
  for (const row of rows) {
    if (row.observedSweMm === null) continue;
    const key = `${row.resortSlug}|${row.bandKey}`;
    const list = sweByStation.get(key) ?? [];
    list.push({ endMs: Date.parse(row.targetWindowEnd), sweMm: Number(row.observedSweMm) });
    sweByStation.set(key, list);
  }
  const sweGainMm = (row: (typeof rows)[number]): number | null => {
    if (row.observedSweMm === null) return null;
    const startMs = Date.parse(row.targetWindowStart);
    let best: { offsetMs: number; sweMm: number } | null = null;
    for (const point of sweByStation.get(`${row.resortSlug}|${row.bandKey}`) ?? []) {
      const offsetMs = Math.abs(point.endMs - startMs);
      if (offsetMs <= SWE_MATCH_TOLERANCE_MS && (!best || offsetMs < best.offsetMs)) {
        best = { offsetMs, sweMm: point.sweMm };
      }
    }
    return best ? Number(row.observedSweMm) - best.sweMm : null;
  };

  const records: CalibrationObservationRecord[] = [];
  for (const row of rows) {
    // A station row stores its water reading. A row without one was scored against model analysis,
    // possibly before the resort had a station, and must not count as measured snow.
    const isStation = stationSlugs.has(row.resortSlug) && row.observedSweMm !== null;
    if (stationOnly && !isStation) continue;
    const depthChangeCm = Number(row.observedSnowCm);
    const rawModelErrors = parseNumericRecord(row.rawModelErrorsJson);
    const maxModelSnowCm = depthChangeCm + Math.max(...Object.values(rawModelErrors));
    const observedSnowCm = isStation
      ? estimateNewSnowCm(depthChangeCm, sweGainMm(row), maxModelSnowCm)
      : depthChangeCm;
    const settledCm = observedSnowCm - depthChangeCm;
    if (settledCm > 0) {
      for (const modelId of Object.keys(rawModelErrors)) rawModelErrors[modelId]! -= settledCm;
    }
    const cirqueP10Cm = Number(row.cirqueP10Cm);
    const cirqueP90Cm = Number(row.cirqueP90Cm);
    records.push({
      resortSlug: row.resortSlug,
      horizonHours: Number(row.horizonHours),
      issuedAt: row.issuedAt,
      targetWindowStart: row.targetWindowStart,
      targetWindowEnd: row.targetWindowEnd,
      scoredAt: row.scoredAt,
      observedSnowCm,
      cirqueP10Cm,
      cirqueP50Cm: Number(row.cirqueP50Cm),
      cirqueP90Cm,
      withinP10P90:
        settledCm > 0
          ? observedSnowCm >= cirqueP10Cm && observedSnowCm <= cirqueP90Cm
          : Boolean(row.withinP10P90),
      rawModelErrors,
      truthSource: isStation ? "station" : "model_analysis",
      edgeModelVersion: row.edgeModelVersion,
    });
  }
  return records;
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

  const db = env.DB;
  const activeLoads = inFlightCalibrationLoads();
  if (!options?.bypassCache) {
    const existingLoad = activeLoads.get(db);
    if (existingLoad) {
      return existingLoad;
    }
  }

  const loadPromise = (async (): Promise<Map<string, OnlineCalibrationProfile>> => {
    try {
      const records = await readVerificationRecordsForCalibration(env, {
        nowMs,
        maxAgeDays: options?.maxAgeDays ?? CALIBRATION_LOOKBACK_DAYS,
        stationOnly: true,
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

      memoryCalibrationCache.set(db, {
        value: profiles,
        expiresAt: nowMs + CALIBRATION_TTL_MS,
      });
      return profiles;
    } catch (error) {
      warnStorageFailure("d1.load_calibration_profiles", error);
      return new Map();
    } finally {
      if (!options?.bypassCache) {
        activeLoads.delete(db);
      }
    }
  })();

  if (!options?.bypassCache) {
    activeLoads.set(db, loadPromise);
  }
  return loadPromise;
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

