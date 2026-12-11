import { getResortBySlug } from "@cirque/contracts";
import { and, desc, eq, lte, notExists } from "drizzle-orm";
import { createDb } from "../db/client";
import { forecastLedger, verificationScores } from "../db/schema";
import type { FetcherLike } from "../pipeline/fetch-types";
import { roundTo } from "../pipeline/physics";
import { fetchResortObservations } from "../pipeline/snotel";
import { parseNumericRecord } from "../storage/cache";
import type { Env } from "../types";

export interface ScoreClosedLedgerOptions {
  now?: Date;
  maxBatch?: number;
  fetchImpl?: FetcherLike;
}

function pinballLoss(quantile: number, forecast: number, observed: number): number {
  const err = observed - forecast;
  return err >= 0 ? quantile * err : (quantile - 1) * err;
}

/**
 * Computes the mean quantile pinball loss across p10, p50, and p90 in cm.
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

/**
 * Scores closed, unverified `forecast_ledger` windows against live SNOTEL observations
 * and persists results into `verification_scores`.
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

  for (const [resortSlug, rows] of byResort) {
    const resort = getResortBySlug(resortSlug);
    if (!resort || !resort.stations.some((s) => s.network === "SNOTEL")) {
      skipped += rows.length;
      continue;
    }

    let observationsResult: Awaited<ReturnType<typeof fetchResortObservations>>;
    try {
      observationsResult = await fetchResortObservations(resort, {
        fetchFn: options?.fetchImpl,
        now,
      });
    } catch {
      skipped += rows.length;
      continue;
    }

    const primary = observationsResult.observations.stations[0];
    if (!observationsResult.live || !primary) {
      skipped += rows.length;
      continue;
    }

    for (const row of rows) {
      const rawObservedSnow =
        row.horizonHours <= 24
          ? primary.snow24hCm
          : primary.snow72hCm != null
            ? primary.snow72hCm * (row.horizonHours / 72)
            : primary.snow24hCm;

      if (rawObservedSnow == null || !Number.isFinite(rawObservedSnow)) {
        skipped += 1;
        continue;
      }

      const observedSnowCm = roundTo(rawObservedSnow, 2);
      const observedSweMm = roundTo(primary.sweMm ?? 0, 2);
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

      scored += 1;
    }
  }

  return { scored, skipped };
}
