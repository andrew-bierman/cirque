import { getResortBySlug, type Resort } from "@cirque/contracts";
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
import { parseNumericRecord } from "../storage/cache";
import type { Env } from "../types";

const OPEN_METEO_FORECAST_URL = "https://api.open-meteo.com/v1/forecast";
const OPEN_METEO_OBS_TIMEOUT_MS = 10_000;
/**
 * Windows still unscored after this long are given up on. One old row would otherwise stretch its
 * resort's observation request over months and time out the recent rows with it.
 */
const MAX_UNSCORED_AGE_MS = 14 * 24 * 3600_000;

export interface ScoreClosedLedgerOptions {
  now?: Date;
  maxBatch?: number;
  fetchImpl?: FetcherLike;
}

function pinballLoss(quantile: number, forecast: number, observed: number): number {
  const err = observed - forecast;
  return err >= 0 ? quantile * err : (quantile - 1) * err;
}

function resolveBandElevationM(resort: Resort, bandKey: string): number {
  if (bandKey === "base" || bandKey === "mid" || bandKey === "summit") {
    return resort.bands[bandKey].elevationM;
  }
  return resort.bands.mid.elevationM;
}

/**
 * Computes the mean quantile pinball loss across p10, p50, and p90 in cm. This is what the
 * `crps_cm` column stores; CRPS is twice this value (see `crpsFromMeanPinballCm`).
 */
export function computePinballCrpsCm(
  p10: number,
  p50: number,
  p90: number,
  observed: number,
): number {
  const loss10 = pinballLoss(0.1, p10, observed);
  const loss50 = pinballLoss(0.5, p50, observed);
  const loss90 = pinballLoss(0.9, p90, observed);
  return roundTo((loss10 + loss50 + loss90) / 3, 3);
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

async function persistVerificationScore(
  db: ReturnType<typeof createDb>,
  row: typeof forecastLedger.$inferSelect,
  observedSnowCm: number,
  observedSweMm: number | null,
  nowIso: string,
): Promise<void> {
  const cirqueErrorCm = roundTo(row.cirqueP50Cm - observedSnowCm, 2);
  const crpsCm = computePinballCrpsCm(
    row.cirqueP10Cm,
    row.cirqueP50Cm,
    row.cirqueP90Cm,
    observedSnowCm,
  );
  const withinP10P90 =
    observedSnowCm >= row.cirqueP10Cm && observedSnowCm <= row.cirqueP90Cm ? 1 : 0;

  const modelTotals = parseNumericRecord(row.modelTotalsJson);
  const rawModelErrors: Record<string, number> = {};
  for (const [modelId, modelTotal] of Object.entries(modelTotals)) {
    rawModelErrors[modelId] = roundTo(modelTotal - observedSnowCm, 2);
  }

  await db
    .insert(verificationScores)
    .values({
      id: `score:${row.id}`,
      ledgerId: row.id,
      resortSlug: row.resortSlug,
      observedSnowCm,
      observedSweMm,
      cirqueErrorCm,
      crpsCm,
      withinP10P90,
      rawModelErrorsJson: JSON.stringify(rawModelErrors),
      scoredAt: nowIso,
    })
    .onConflictDoNothing({ target: verificationScores.id });
}

/**
 * Scores closed, unverified `forecast_ledger` windows against live SNOTEL observations
 * (for US SNOTEL-backed resorts) or Open-Meteo recent hourly snowfall (for international
 * resorts) and persists results into `verification_scores`.
 */
export async function scoreClosedLedgerEntries(
  env: Env,
  options?: ScoreClosedLedgerOptions,
): Promise<{ scored: number; skipped: number }> {
  if (!env.DB) {
    return { scored: 0, skipped: 0 };
  }

  const rawMaxBatch = options?.maxBatch ?? 25;
  if (!Number.isFinite(rawMaxBatch) || rawMaxBatch <= 0) {
    return { scored: 0, skipped: 0 };
  }
  const maxBatch = Math.floor(rawMaxBatch);

  const now = options?.now ?? new Date();
  const nowIso = now.toISOString();
  const db = createDb(env.DB);

  const pendingRows = await db
    .select()
    .from(forecastLedger)
    .where(
      and(
        lte(forecastLedger.targetWindowEnd, nowIso),
        gte(
          forecastLedger.targetWindowEnd,
          new Date(now.getTime() - MAX_UNSCORED_AGE_MS).toISOString(),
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

  const byResort = new Map<string, typeof pendingRows>();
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

  for (const [resortSlug, rows] of byResort) {
    const resort = getResortBySlug(resortSlug);
    if (!resort) {
      skipped += rows.length;
      continue;
    }

    const hasSnotel = resort.stations.some((s) => s.network === "SNOTEL");

    if (hasSnotel) {
      const earliestStartMs = rows.reduce((minMs, r) => {
        const ms = Date.parse(r.targetWindowStart);
        return Number.isFinite(ms) && ms < minMs ? ms : minMs;
      }, now.getTime());
      const latestEndMs = rows.reduce((maxMs, r) => {
        const ms = Date.parse(r.targetWindowEnd);
        return Number.isFinite(ms) && ms > maxMs ? ms : maxMs;
      }, earliestStartMs);

      const beginDate = new Date(earliestStartMs - 24 * 3600_000);
      const endDate = new Date(Math.min(now.getTime(), latestEndMs + 24 * 3600_000));

      const stationSeriesList = await fetchSnotelHourlySeries(resort, {
        beginDate,
        endDate,
        fetchFn,
      });

      if (!stationSeriesList || stationSeriesList.length === 0) {
        skipped += rows.length;
        continue;
      }

      for (const row of rows) {
        const windowStartMs = Date.parse(row.targetWindowStart);
        const windowEndMs = Date.parse(row.targetWindowEnd);
        const bandElevationM = resolveBandElevationM(resort, row.bandKey);

        const rankedStations = [...stationSeriesList].sort((a, b) => {
          const diffA = Math.abs(a.station.elevationM - bandElevationM);
          const diffB = Math.abs(b.station.elevationM - bandElevationM);
          return diffA - diffB;
        });

        let observedSnowCm: number | null = null;
        let observedSweMm: number | null = null;

        for (const stationSeries of rankedStations) {
          const delta = computeWindowDepthDeltaCm(
            stationSeries.snwdCm,
            windowStartMs,
            windowEndMs,
          );
          if (delta === null) continue;

          observedSnowCm = delta;
          const swePt = findNearestSeriesValue(stationSeries.wteqMm, windowEndMs);
          observedSweMm = swePt ? roundTo(Math.max(0, swePt.value), 2) : null;
          break;
        }

        if (observedSnowCm === null) {
          skipped += 1;
          continue;
        }

        await persistVerificationScore(db, row, observedSnowCm, observedSweMm, nowIso);
        scored += 1;
      }
      continue;
    }

    // International / non-SNOTEL resorts: verify against Open-Meteo past hourly snowfall
    const earliestStartMs = rows.reduce((minMs, r) => {
      const ms = Date.parse(r.targetWindowStart);
      return Number.isFinite(ms) && ms < minMs ? ms : minMs;
    }, now.getTime());
    const pastDays = Math.ceil((now.getTime() - earliestStartMs) / 86_400_000) + 1;

    let series: OpenMeteoHourlySnowfall | null;
    try {
      series = await fetchOpenMeteoPastSnowfall(resort, pastDays, fetchFn);
    } catch {
      skipped += rows.length;
      continue;
    }

    if (!series) {
      skipped += rows.length;
      continue;
    }

    for (const row of rows) {
      const observedSnowCm = integrateWindowSnowfallCm(
        series,
        row.targetWindowStart,
        row.targetWindowEnd,
        row.horizonHours,
      );
      if (observedSnowCm === null) {
        skipped += 1;
        continue;
      }

      await persistVerificationScore(db, row, observedSnowCm, null, nowIso);
      scored += 1;
    }
  }

  return { scored, skipped };
}
