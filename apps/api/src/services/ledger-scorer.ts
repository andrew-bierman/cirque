import { getResortBySlug, type Resort } from "@cirque/contracts";
import { computePinballCrpsCm, hasSnotelStation } from "@cirque/weather-core";
import { and, desc, eq, gte, lte, notExists } from "drizzle-orm";
import { createDb } from "../db/client";
import { forecastLedger, verificationScores } from "../db/schema";
import type { FetcherLike } from "../pipeline/fetch-types";
import { roundTo } from "../pipeline/physics";
import {
  computeWindowDepthDeltaCm,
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
}

function parseUtcTimestampMs(raw: unknown): number {
  if (typeof raw !== "string" || !raw) return Number.NaN;
  const normalized = /([zZ]|[+-]\d{2}:\d{2})$/.test(raw) ? raw : `${raw}Z`;
  return Date.parse(normalized);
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

  const timestampsMs = hourly.time.map(parseUtcTimestampMs);
  const snowfallCm = rawSnow.map((v) => (typeof v === "number" && Number.isFinite(v) ? v : null));
  return { timestampsMs, snowfallCm };
}

function integrateWindowSnowfallCm(
  series: OpenMeteoHourlySnowfall,
  targetWindowStart: string,
  targetWindowEnd: string,
  horizonHours: number,
): number | null {
  const startMs = Date.parse(targetWindowStart);
  const endMs = Date.parse(targetWindowEnd);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
    return null;
  }

  let sum = 0;
  let matchedHours = 0;
  const len = Math.min(series.timestampsMs.length, series.snowfallCm.length);
  for (let i = 0; i < len; i++) {
    const ts = series.timestampsMs[i]!;
    const snow = series.snowfallCm[i];
    if (Number.isFinite(ts) && ts >= startMs && ts < endMs && snow !== null) {
      sum += Math.max(0, snow);
      matchedHours += 1;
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
  const rawModelErrors = Object.fromEntries(
    Object.entries(modelTotals).map(([modelId, total]) => [
      modelId,
      roundTo(total - observedSnowCm, 2),
    ]),
  );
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
  for (let i = 0; i < scores.length; i += SCORES_PER_INSERT) {
    await db
      .insert(verificationScores)
      .values(scores.slice(i, i + SCORES_PER_INSERT))
      .onConflictDoNothing({ target: verificationScores.id });
  }
}

async function scoreResortRows(
  resort: Resort,
  rows: LedgerRow[],
  now: Date,
  fetchFn: FetcherLike,
): Promise<ScoreRow[]> {
  const nowIso = now.toISOString();
  const hours = 3600_000;
  const earliestStartMs = Math.min(
    now.getTime(),
    ...rows.map((row) => Date.parse(row.targetWindowStart)).filter(Number.isFinite),
  );

  if (!hasSnotelStation(resort)) {
    // No station to compare with: use Open-Meteo's own past hourly snowfall
    const pastDays = Math.ceil((now.getTime() - earliestStartMs) / (24 * hours)) + 1;
    const series = await fetchOpenMeteoPastSnowfall(resort, pastDays, fetchFn);
    if (!series) return [];
    return rows.flatMap((row) => {
      const observedSnowCm = integrateWindowSnowfallCm(
        series,
        row.targetWindowStart,
        row.targetWindowEnd,
        row.horizonHours,
      );
      return observedSnowCm === null ? [] : [buildScoreRow(row, observedSnowCm, null, nowIso)];
    });
  }

  const latestEndMs = Math.max(
    earliestStartMs,
    ...rows.map((row) => Date.parse(row.targetWindowEnd)).filter(Number.isFinite),
  );
  const stationSeriesList = await fetchSnotelHourlySeries(resort, {
    beginDate: new Date(earliestStartMs - 24 * hours),
    endDate: new Date(Math.min(now.getTime(), latestEndMs + 24 * hours)),
    fetchFn,
  });
  if (!stationSeriesList) return [];

  return rows.flatMap((row) => {
    const windowStartMs = Date.parse(row.targetWindowStart);
    const windowEndMs = Date.parse(row.targetWindowEnd);
    const bandElevationM = resolveBandElevationM(resort, row.bandKey);
    const nearestFirst = [...stationSeriesList].sort(
      (a, b) =>
        Math.abs(a.station.elevationM - bandElevationM) -
        Math.abs(b.station.elevationM - bandElevationM),
    );
    for (const { snwdCm, wteqMm } of nearestFirst) {
      const depthChangeCm = computeWindowDepthDeltaCm(snwdCm, windowStartMs, windowEndMs);
      if (depthChangeCm === null) continue;
      const swe = findNearestSeriesValue(wteqMm, windowEndMs);
      const sweMm = swe ? roundTo(Math.max(0, swe.value), 2) : null;
      return [buildScoreRow(row, depthChangeCm, sweMm, nowIso)];
    }
    return [];
  });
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
