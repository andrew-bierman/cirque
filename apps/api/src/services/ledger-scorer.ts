import { getResortBySlug, type Resort } from "@cirque/contracts";
import {
  computePinballCrpsCm,
  despikeSnowDepthSeries,
  hasSnotelStation,
  type SnotelTimestampedValue,
} from "@cirque/weather-core";
import { and, desc, eq, gte, lte, notExists } from "drizzle-orm";
import { createDb } from "../db/client";
import { forecastLedger, verificationScores } from "../db/schema";
import type { FetcherLike } from "../pipeline/fetch-types";
import { roundTo } from "../pipeline/physics";
import {
  fetchSnotelHourlySeries,
  findNearestSeriesValue,
} from "../pipeline/snotel";
import { invalidateLedgerCaches, parseNumericRecord } from "../storage/ledger";
import type { Env } from "../types";

const OPEN_METEO_FORECAST_URL = "https://api.open-meteo.com/v1/forecast";
const OPEN_METEO_OBS_TIMEOUT_MS = 10_000;
/** A run archives two rows for each of the 40 resorts, so this also works off a missed run. */
const DEFAULT_MAX_BATCH = 200;
/** A row that still cannot be scored by then never will be, so stop asking. */
const MAX_ROW_AGE_MS = 10 * 24 * 3600_000;
/** D1 allows 100 bound values in a statement, and a score has 10 columns. */
const SCORES_PER_INSERT = 10;
/** Stations report late, and a saved score is never revised, so a closed window waits this long. */
const READINGS_DUE_MS = 3 * 3600_000;
/** Bounded parallel resort scoring stays under Open-Meteo's concurrency cap while avoiding serial cron stalls. */
export const MAX_CONCURRENT_RESORT_SCORING = 4;

export interface ScoreClosedLedgerOptions {
  now?: Date;
  maxBatch?: number;
  fetchImpl?: FetcherLike;
  concurrency?: number;
}

export { computePinballCrpsCm };

function resolveBandElevationM(resort: Resort, bandKey: string): number {
  if (bandKey === "base" || bandKey === "mid" || bandKey === "summit") {
    return resort.bands[bandKey].elevationM;
  }
  return resort.bands.mid.elevationM;
}

interface OpenMeteoHourlySnowfall {
  timestampsMs: number[];
  snowfallCm: Array<number | null>;
  isSorted: boolean;
}

const EXPLICIT_UTC_ZONE_RE = /([zZ]|[+-]\d{2}:\d{2})$/;

function parseAsciiInt(raw: string, start: number, len: number): number {
  let out = 0;
  for (let i = start; i < start + len; i++) {
    const d = raw.charCodeAt(i) - 48;
    if (d < 0 || d > 9) return -1;
    out = out * 10 + d;
  }
  return out;
}

function daysInGregorianMonth(year: number, month: number): number {
  switch (month) {
    case 2:
      return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0 ? 29 : 28;
    case 4:
    case 6:
    case 9:
    case 11:
      return 30;
    default:
      return 31;
  }
}

/**
 * Parses Open-Meteo UTC timestamps (`YYYY-MM-DDTHH:MM`, `YYYY-MM-DDTHH:MM:SS`, optional trailing `Z`)
 * with an integer fast path and calendar validation before falling back to `Date.parse`.
 */
export function parseUtcTimestampMs(raw: unknown): number {
  if (typeof raw !== "string" || !raw) return Number.NaN;
  const last = raw.charCodeAt(raw.length - 1);
  const coreLen = last === 90 || last === 122 ? raw.length - 1 : raw.length;
  if (
    (coreLen === 16 || coreLen === 19) &&
    raw.charCodeAt(4) === 45 &&
    raw.charCodeAt(7) === 45 &&
    raw.charCodeAt(10) === 84 &&
    raw.charCodeAt(13) === 58 &&
    (coreLen === 16 || raw.charCodeAt(16) === 58)
  ) {
    const year = parseAsciiInt(raw, 0, 4);
    const month = parseAsciiInt(raw, 5, 2);
    const day = parseAsciiInt(raw, 8, 2);
    const hour = parseAsciiInt(raw, 11, 2);
    const minute = parseAsciiInt(raw, 14, 2);
    const second = coreLen === 19 ? parseAsciiInt(raw, 17, 2) : 0;
    if (
      year >= 1900 &&
      month >= 1 &&
      month <= 12 &&
      day >= 1 &&
      hour >= 0 &&
      hour <= 23 &&
      minute >= 0 &&
      minute <= 59 &&
      second >= 0 &&
      second <= 59
    ) {
      if (day > daysInGregorianMonth(year, month)) {
        return Number.NaN;
      }
      return Date.UTC(year, month - 1, day, hour, minute, second);
    }
    return Number.NaN;
  }
  const normalized = EXPLICIT_UTC_ZONE_RE.test(raw) ? raw : `${raw}Z`;
  return Date.parse(normalized);
}

function computeDespikedWindowDepthDeltaCm(
  cleanedSnwdCm: SnotelTimestampedValue[],
  windowStartMs: number,
  windowEndMs: number,
): number | null {
  if (!Number.isFinite(windowStartMs) || !Number.isFinite(windowEndMs) || windowEndMs <= windowStartMs) {
    return null;
  }
  const startPt = findNearestSeriesValue(cleanedSnwdCm, windowStartMs);
  const endPt = findNearestSeriesValue(cleanedSnwdCm, windowEndMs);
  if (!startPt || !endPt || endPt.timestampMs <= startPt.timestampMs) {
    return null;
  }
  return roundTo(Math.max(0, endPt.value - startPt.value), 2);
}

async function fetchOpenMeteoPastSnowfall(
  resort: Resort,
  pastDays: number,
  fetchFn: FetcherLike,
): Promise<OpenMeteoHourlySnowfall | null> {
  const url = new URL(OPEN_METEO_FORECAST_URL);
  url.searchParams.set("latitude", String(resort.latitude));
  url.searchParams.set("longitude", String(resort.longitude));
  url.searchParams.set("hourly", "snowfall");
  url.searchParams.set("past_days", String(Math.min(92, Math.max(1, pastDays))));
  url.searchParams.set("forecast_days", "1");
  url.searchParams.set("timezone", "UTC");

  const response = await fetchFn(url.toString(), {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(OPEN_METEO_OBS_TIMEOUT_MS),
  });
  if (!response.ok) {
    return null;
  }

  const payload = (await response.json()) as {
    hourly?: Record<string, unknown>;
  };
  const hourly = payload?.hourly;
  if (!hourly || !Array.isArray(hourly.time)) {
    return null;
  }

  let rawSnow: unknown[] | undefined;
  if (Array.isArray(hourly.snowfall)) {
    rawSnow = hourly.snowfall;
  } else {
    const firstSnowKey = Object.keys(hourly).find(
      (key) => key.startsWith("snowfall_") && Array.isArray(hourly[key]),
    );
    if (firstSnowKey) {
      rawSnow = hourly[firstSnowKey] as unknown[];
    }
  }

  if (!rawSnow || rawSnow.length === 0) {
    return null;
  }

  const len = Math.min(hourly.time.length, rawSnow.length);
  const timestampsMs = new Array<number>(len);
  const snowfallCm = new Array<number | null>(len);
  let isSorted = true;
  let prevTs = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < len; i++) {
    const ts = parseUtcTimestampMs(hourly.time[i]);
    timestampsMs[i] = ts;
    if (!Number.isFinite(ts) || ts < prevTs) {
      isSorted = false;
    } else {
      prevTs = ts;
    }
    const v = rawSnow[i];
    snowfallCm[i] = typeof v === "number" && Number.isFinite(v) ? v : null;
  }
  return { timestampsMs, snowfallCm, isSorted };
}

function lowerBoundTimestamp(timestampsMs: readonly number[], targetMs: number): number {
  let lo = 0;
  let hi = timestampsMs.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (timestampsMs[mid]! < targetMs) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
}

function integrateWindowSnowfallCm(
  series: OpenMeteoHourlySnowfall,
  startMs: number,
  endMs: number,
  horizonHours: number,
): number | null {
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
    return null;
  }

  let sum = 0;
  let matchedHours = 0;
  const len = Math.min(series.timestampsMs.length, series.snowfallCm.length);
  if (series.isSorted) {
    for (let i = lowerBoundTimestamp(series.timestampsMs, startMs); i < len; i++) {
      const ts = series.timestampsMs[i]!;
      if (ts >= endMs) break;
      const snow = series.snowfallCm[i];
      if (snow !== null) {
        sum += snow > 0 ? snow : 0;
        matchedHours += 1;
      }
    }
  } else {
    for (let i = 0; i < len; i++) {
      const ts = series.timestampsMs[i]!;
      const snow = series.snowfallCm[i];
      if (Number.isFinite(ts) && ts >= startMs && ts < endMs && snow !== null) {
        sum += snow > 0 ? snow : 0;
        matchedHours += 1;
      }
    }
  }

  const minRequiredHours = Math.max(1, Math.floor(horizonHours * 0.5));
  if (matchedHours < minRequiredHours) {
    return null;
  }

  return roundTo(sum, 2);
}

type LedgerRow = typeof forecastLedger.$inferSelect;
type ScoreRow = typeof verificationScores.$inferInsert;

function buildScoreRow(
  row: LedgerRow,
  observedSnowCm: number,
  observedSweMm: number | null,
  nowIso: string,
): ScoreRow {
  const modelTotals = parseNumericRecord(row.modelTotalsJson);
  const rawModelErrors: Record<string, number> = {};
  for (const modelId in modelTotals) {
    if (Object.hasOwn(modelTotals, modelId)) {
      rawModelErrors[modelId] = roundTo(modelTotals[modelId]! - observedSnowCm, 2);
    }
  }
  return {
    id: `score:${row.id}`,
    ledgerId: row.id,
    resortSlug: row.resortSlug,
    observedSnowCm,
    observedSweMm,
    cirqueErrorCm: roundTo(row.cirqueP50Cm - observedSnowCm, 2),
    crpsCm: computePinballCrpsCm(
      row.cirqueP10Cm,
      row.cirqueP50Cm,
      row.cirqueP90Cm,
      observedSnowCm,
    ),
    withinP10P90: observedSnowCm >= row.cirqueP10Cm && observedSnowCm <= row.cirqueP90Cm ? 1 : 0,
    rawModelErrorsJson: JSON.stringify(rawModelErrors),
    scoredAt: nowIso,
  };
}

async function saveScores(db: ReturnType<typeof createDb>, scores: ScoreRow[]): Promise<void> {
  if (scores.length === 0) return;
  if (scores.length <= SCORES_PER_INSERT) {
    await db
      .insert(verificationScores)
      .values(scores)
      .onConflictDoNothing({ target: verificationScores.id });
    return;
  }
  const inserts: Promise<unknown>[] = [];
  for (let i = 0; i < scores.length; i += SCORES_PER_INSERT) {
    inserts.push(
      db
        .insert(verificationScores)
        .values(scores.slice(i, i + SCORES_PER_INSERT))
        .onConflictDoNothing({ target: verificationScores.id }),
    );
  }
  await Promise.all(inserts);
}

async function scoreResortRows(
  resort: Resort,
  rows: LedgerRow[],
  now: Date,
  fetchFn: FetcherLike,
): Promise<ScoreRow[]> {
  const nowIso = now.toISOString();
  const hours = 3600_000;
  const parsedRows = new Array<{ row: LedgerRow; startMs: number; endMs: number }>(rows.length);
  let earliestStartMs = now.getTime();
  let latestEndMs = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!;
    const startMs = Date.parse(row.targetWindowStart);
    const endMs = Date.parse(row.targetWindowEnd);
    parsedRows[i] = { row, startMs, endMs };
    if (Number.isFinite(startMs) && startMs < earliestStartMs) earliestStartMs = startMs;
    if (Number.isFinite(endMs) && endMs > latestEndMs) latestEndMs = endMs;
  }
  if (latestEndMs < earliestStartMs) latestEndMs = earliestStartMs;

  if (!hasSnotelStation(resort)) {
    // No station to compare with: use Open-Meteo's own past hourly snowfall
    const pastDays = Math.ceil((now.getTime() - earliestStartMs) / (24 * hours)) + 1;
    const series = await fetchOpenMeteoPastSnowfall(resort, pastDays, fetchFn);
    if (!series) return [];
    const scored: ScoreRow[] = [];
    for (let i = 0; i < parsedRows.length; i++) {
      const { row, startMs, endMs } = parsedRows[i]!;
      const observedSnowCm = integrateWindowSnowfallCm(series, startMs, endMs, row.horizonHours);
      if (observedSnowCm !== null) {
        scored.push(buildScoreRow(row, observedSnowCm, null, nowIso));
      }
    }
    return scored;
  }

  const stationSeriesList = await fetchSnotelHourlySeries(resort, {
    beginDate: new Date(earliestStartMs - 24 * hours),
    endDate: new Date(Math.min(now.getTime(), latestEndMs + 24 * hours)),
    fetchFn,
  });
  if (!stationSeriesList) return [];

  // Despike each station's snow-depth series once per resort instead of re-despiking on every ledger row.
  const preparedStations = stationSeriesList.map((entry) => ({
    station: entry.station,
    cleanedSnwdCm: despikeSnowDepthSeries(entry.snwdCm),
    wteqMm: entry.wteqMm,
  }));

  // Cache station distance order per elevation band instead of re-sorting on every ledger row.
  const stationsByBandElev = new Map<number, typeof preparedStations>();
  const scored: ScoreRow[] = [];
  for (let i = 0; i < parsedRows.length; i++) {
    const { row, startMs, endMs } = parsedRows[i]!;
    const bandElevationM = resolveBandElevationM(resort, row.bandKey);
    let nearestFirst = stationsByBandElev.get(bandElevationM);
    if (!nearestFirst) {
      nearestFirst = [...preparedStations].sort(
        (a, b) =>
          Math.abs(a.station.elevationM - bandElevationM) -
          Math.abs(b.station.elevationM - bandElevationM),
      );
      stationsByBandElev.set(bandElevationM, nearestFirst);
    }
    for (let s = 0; s < nearestFirst.length; s++) {
      const { cleanedSnwdCm, wteqMm } = nearestFirst[s]!;
      const depthChangeCm = computeDespikedWindowDepthDeltaCm(cleanedSnwdCm, startMs, endMs);
      if (depthChangeCm === null) continue;
      const swe = findNearestSeriesValue(wteqMm, endMs);
      const sweMm = swe ? roundTo(Math.max(0, swe.value), 2) : null;
      scored.push(buildScoreRow(row, depthChangeCm, sweMm, nowIso));
      break;
    }
  }
  return scored;
}

/**
 * Scores closed, unverified `forecast_ledger` windows against live SNOTEL observations, or
 * Open-Meteo recent hourly snowfall for a resort without a SNOTEL station, and persists the
 * results into `verification_scores`.
 */
export async function scoreClosedLedgerEntries(
  env: Env,
  options?: ScoreClosedLedgerOptions,
): Promise<{ scored: number; skipped: number }> {
  if (!env.DB) {
    return { scored: 0, skipped: 0 };
  }

  const rawMaxBatch = options?.maxBatch ?? DEFAULT_MAX_BATCH;
  if (!Number.isFinite(rawMaxBatch) || rawMaxBatch <= 0) {
    return { scored: 0, skipped: 0 };
  }
  const maxBatch = Math.floor(rawMaxBatch);

  const now = options?.now ?? new Date();
  const db = createDb(env.DB);

  const pendingRows = await db
    .select()
    .from(forecastLedger)
    .where(
      and(
        lte(
          forecastLedger.targetWindowEnd,
          new Date(now.getTime() - READINGS_DUE_MS).toISOString(),
        ),
        gte(
          forecastLedger.targetWindowEnd,
          new Date(now.getTime() - MAX_ROW_AGE_MS).toISOString(),
        ),
        notExists(
          db
            .select({ id: verificationScores.id })
            .from(verificationScores)
            .where(eq(verificationScores.ledgerId, forecastLedger.id)),
        ),
      ),
    )
    .orderBy(desc(forecastLedger.targetWindowEnd))
    .limit(maxBatch);

  if (pendingRows.length === 0) {
    return { scored: 0, skipped: 0 };
  }

  const byResort = new Map<string, LedgerRow[]>();
  for (const row of pendingRows) {
    const existing = byResort.get(row.resortSlug);
    if (existing) {
      existing.push(row);
    } else {
      byResort.set(row.resortSlug, [row]);
    }
  }

  let scored = 0;
  let skipped = 0;
  const fetchFn: FetcherLike = options?.fetchImpl ?? fetch;
  const resortEntries = Array.from(byResort.entries());
  const requestedConcurrency = options?.concurrency ?? MAX_CONCURRENT_RESORT_SCORING;
  const concurrency = Number.isFinite(requestedConcurrency)
    ? Math.max(1, Math.min(resortEntries.length, Math.floor(requestedConcurrency)))
    : Math.min(resortEntries.length, MAX_CONCURRENT_RESORT_SCORING);

  let nextIndex = 0;
  const workers = Array.from({ length: concurrency }, async () => {
    for (;;) {
      const idx = nextIndex++;
      if (idx >= resortEntries.length) break;
      const [resortSlug, rows] = resortEntries[idx]!;
      const resort = getResortBySlug(resortSlug);
      try {
        const scores = resort ? await scoreResortRows(resort, rows, now, fetchFn) : [];
        await saveScores(db, scores);
        if (env.FORECAST_BUCKET && scores.length > 0) {
          const datePrefix = now.toISOString().slice(0, 10);
          const batchKey = now.toISOString().replace(/[:.]/g, "-");
          const archiveKey = `archive/verification/${datePrefix}/${resortSlug}/${batchKey}.json`;
          try {
            await env.FORECAST_BUCKET.put(
              archiveKey,
              JSON.stringify({
                resortSlug,
                scoredAt: now.toISOString(),
                scores,
              }),
              { httpMetadata: { contentType: "application/json" } },
            );
          } catch (archiveError) {
            console.warn("[ledger-scorer] r2 archive failed", {
              resortSlug,
              key: archiveKey,
              error: archiveError instanceof Error ? archiveError.message : String(archiveError),
            });
          }
        }
        scored += scores.length;
        skipped += rows.length - scores.length;
      } catch (error) {
        // One resort's feed or write must not cost the others their scores; the next run retries it
        console.warn("[ledger-scorer] resort not scored", {
          resortSlug,
          rows: rows.length,
          error: error instanceof Error ? error.message : String(error),
        });
        skipped += rows.length;
      }
    }
  });

  await Promise.all(workers);

  if (scored > 0) {
    invalidateLedgerCaches(env.DB);
  }
  if (skipped > 0) console.warn("[ledger-scorer] rows left unscored", { scored, skipped });
  return { scored, skipped };
}
