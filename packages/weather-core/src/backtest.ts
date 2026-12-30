import {
  type CalibrationObservationRecord,
  type FitOnlineCalibrationOptions,
  applyCalibratedSnowRange,
  fitOnlineCalibrationProfile,
  resolveCalibratedHorizonModelWeights,
} from "./calibration";
import { clamp, roundTo } from "./physics";

export const THRESHOLD_6IN_CM = 15.24;
export const THRESHOLD_12IN_CM = 30.48;
export const SNOW_DAY_THRESHOLD_CM = 2.5;

export type StormIntensityRegime = "dry" | "light" | "moderate" | "heavy";

function pinballLoss(quantile: number, forecast: number, observed: number): number {
  const err = observed - forecast;
  return err >= 0 ? quantile * err : (quantile - 1) * err;
}

/**
 * Mean quantile pinball loss across `{0.1, 0.5, 0.9}` in cm. Stored in D1 `verification_scores.crps_cm`.
 * Multiply by 2 (`crpsFromMeanPinballCm`) to place it on the exact CRPS scale matching deterministic MAE.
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
 * Converts stored mean pinball loss to the full CRPS scale (2x pinball loss) so probabilistic
 * forecasts and deterministic NWP models (whose CRPS equals their MAE) compare directly.
 */
export function crpsFromMeanPinballCm(meanPinballCm: number): number {
  return roundTo(2 * meanPinballCm, 3);
}

/**
 * Proper Winkler interval score for an 80% prediction interval (`alpha = 0.20`).
 * Rewards sharper `[p10, p90]` ranges while penalizing misses by `2 / alpha = 10x` the shortfall.
 */
export function computeWinklerScore80(
  p10: number,
  p90: number,
  observed: number,
  alpha = 0.2,
): number {
  const low = Math.min(p10, p90);
  const high = Math.max(p10, p90);
  const width = high - low;
  const penaltyFactor = 2 / clamp(alpha, 0.01, 0.99);
  const below = observed < low ? penaltyFactor * (low - observed) : 0;
  const above = observed > high ? penaltyFactor * (observed - high) : 0;
  return roundTo(width + below + above, 3);
}

/**
 * Continuous piecewise-linear + exponential-tail exceedance probability `P(Y >= threshold)`
 * anchored exactly at `p10 -> 0.90`, `p50 -> 0.50`, and `p90 -> 0.10`.
 */
export function estimateExceedanceProbability(
  threshold: number,
  p10: number,
  p50: number,
  p90: number,
): number {
  if (!Number.isFinite(threshold) || !Number.isFinite(p50)) return 0;
  const safeP50 = Math.max(0, p50);
  const safeP10 = Number.isFinite(p10) ? clamp(p10, 0, safeP50) : safeP50;
  const safeP90 = Number.isFinite(p90) ? Math.max(safeP50, p90) : safeP50;

  if (threshold <= 0) return 1;
  if (safeP90 <= 0) return 0;

  if (threshold <= safeP10) {
    if (threshold === safeP10) return 0.9;
    const lowerScale = Math.max(2, safeP50 - safeP10);
    return clamp(1 - 0.1 * Math.exp(-(safeP10 - threshold) / lowerScale), 0.9, 1);
  }
  if (threshold <= safeP50) {
    const span = safeP50 - safeP10;
    if (span <= 1e-9) return 0.5;
    return clamp(0.9 - 0.4 * ((threshold - safeP10) / span), 0.5, 0.9);
  }
  if (threshold <= safeP90) {
    const span = safeP90 - safeP50;
    if (span <= 1e-9) return 0.1;
    return clamp(0.5 - 0.4 * ((threshold - safeP50) / span), 0.1, 0.5);
  }
  const upperScale = Math.max(2, safeP90 - safeP50);
  return clamp(0.1 * Math.exp(-(threshold - safeP90) / upperScale), 0, 0.1);
}

export function classifyStormIntensityRegime(observedSnowCm: number): StormIntensityRegime {
  if (!Number.isFinite(observedSnowCm) || observedSnowCm < SNOW_DAY_THRESHOLD_CM) return "dry";
  if (observedSnowCm < 10) return "light";
  if (observedSnowCm < 25) return "moderate";
  return "heavy";
}

export interface VerificationMetrics {
  sampleCount: number;
  maeCm: number;
  rmseCm: number;
  biasCm: number;
  crpsCm: number;
  winkler80Cm: number;
  coverage80pct: number;
  lowerMissRate: number;
  upperMissRate: number;
  meanWidthCm: number;
  brier6in: number;
  brier12in: number;
  snowDayCount: number;
  snowDayMaeCm: number | null;
  snowDayCoverage80pct: number | null;
}

export interface ModelSkillRow {
  modelId: string;
  sampleCount: number;
  maeCm: number;
  rmseCm: number;
  biasCm: number;
  crpsCm: number;
  brier6in: number;
  brier12in: number;
  coverage80pct: number | null;
  maeSkillVsEnsemble: number | null;
  crpsSkillVsEnsemble: number | null;
}

export interface VerificationDatasetSummary {
  sampleCount: number;
  overall: VerificationMetrics | null;
  byHorizon: Record<string, VerificationMetrics>;
  byRegime: Record<StormIntensityRegime, VerificationMetrics | null>;
  byTruthSource: Record<"station" | "model_analysis", VerificationMetrics | null>;
  modelLeaderboard: ModelSkillRow[];
  cirqueMaeSkillVsEnsemble: number | null;
  cirqueCrpsSkillVsEnsemble: number | null;
  integrityIssues: string[];
}

export interface ForecastEvalSample {
  observedSnowCm: number;
  p10Cm: number;
  p50Cm: number;
  p90Cm: number;
}

export function computeVerificationMetrics(
  samples: readonly ForecastEvalSample[],
): VerificationMetrics | null {
  if (samples.length === 0) return null;

  let absErrSum = 0;
  let sqErrSum = 0;
  let biasSum = 0;
  let crpsSum = 0;
  let winklerSum = 0;
  let coveredCount = 0;
  let lowerMissCount = 0;
  let upperMissCount = 0;
  let widthSum = 0;
  let brier6Sum = 0;
  let brier12Sum = 0;
  let snowDayCount = 0;
  let snowDayAbsErrSum = 0;
  let snowDayCoveredCount = 0;

  for (const s of samples) {
    const err = s.p50Cm - s.observedSnowCm;
    const absErr = Math.abs(err);
    absErrSum += absErr;
    sqErrSum += err * err;
    biasSum += err;
    crpsSum += crpsFromMeanPinballCm(
      computePinballCrpsCm(s.p10Cm, s.p50Cm, s.p90Cm, s.observedSnowCm),
    );
    winklerSum += computeWinklerScore80(s.p10Cm, s.p90Cm, s.observedSnowCm);
    const covered = s.observedSnowCm >= s.p10Cm && s.observedSnowCm <= s.p90Cm;
    if (covered) coveredCount += 1;
    if (s.observedSnowCm < s.p10Cm) lowerMissCount += 1;
    if (s.observedSnowCm > s.p90Cm) upperMissCount += 1;
    widthSum += Math.max(0, s.p90Cm - s.p10Cm);

    const p6 = estimateExceedanceProbability(THRESHOLD_6IN_CM, s.p10Cm, s.p50Cm, s.p90Cm);
    const y6 = s.observedSnowCm >= THRESHOLD_6IN_CM ? 1 : 0;
    brier6Sum += (p6 - y6) ** 2;

    const p12 = estimateExceedanceProbability(THRESHOLD_12IN_CM, s.p10Cm, s.p50Cm, s.p90Cm);
    const y12 = s.observedSnowCm >= THRESHOLD_12IN_CM ? 1 : 0;
    brier12Sum += (p12 - y12) ** 2;

    if (Math.max(s.observedSnowCm, s.p50Cm) >= SNOW_DAY_THRESHOLD_CM) {
      snowDayCount += 1;
      snowDayAbsErrSum += absErr;
      if (covered) snowDayCoveredCount += 1;
    }
  }

  const n = samples.length;
  return {
    sampleCount: n,
    maeCm: roundTo(absErrSum / n, 3),
    rmseCm: roundTo(Math.sqrt(sqErrSum / n), 3),
    biasCm: roundTo(biasSum / n, 3),
    crpsCm: roundTo(crpsSum / n, 3),
    winkler80Cm: roundTo(winklerSum / n, 3),
    coverage80pct: roundTo(coveredCount / n, 4),
    lowerMissRate: roundTo(lowerMissCount / n, 4),
    upperMissRate: roundTo(upperMissCount / n, 4),
    meanWidthCm: roundTo(widthSum / n, 3),
    brier6in: roundTo(brier6Sum / n, 4),
    brier12in: roundTo(brier12Sum / n, 4),
    snowDayCount,
    snowDayMaeCm: snowDayCount > 0 ? roundTo(snowDayAbsErrSum / snowDayCount, 3) : null,
    snowDayCoverage80pct:
      snowDayCount > 0 ? roundTo(snowDayCoveredCount / snowDayCount, 4) : null,
  };
}

function computeSkillScore(modelError: number, referenceError: number): number | null {
  if (!Number.isFinite(modelError) || !Number.isFinite(referenceError) || referenceError <= 1e-9) {
    return null;
  }
  return roundTo(1 - modelError / referenceError, 4);
}

function validateRecordIntegrity(record: CalibrationObservationRecord): string[] {
  const issues: string[] = [];
  const endMs = Date.parse(record.targetWindowEnd);
  if (!Number.isFinite(endMs)) {
    issues.push(`${record.resortSlug}: invalid targetWindowEnd "${record.targetWindowEnd}"`);
    return issues;
  }
  if (record.issuedAt) {
    const issuedMs = Date.parse(record.issuedAt);
    if (Number.isFinite(issuedMs) && issuedMs > endMs) {
      issues.push(
        `${record.resortSlug}: forecast issuedAt (${record.issuedAt}) is after targetWindowEnd (${record.targetWindowEnd})`,
      );
    }
  }
  if (record.targetWindowStart) {
    const startMs = Date.parse(record.targetWindowStart);
    if (Number.isFinite(startMs)) {
      const actualHours = (endMs - startMs) / 3600_000;
      if (Math.abs(actualHours - record.horizonHours) > 0.25) {
        issues.push(
          `${record.resortSlug}: window duration ${roundTo(actualHours, 2)}h does not match horizonHours=${record.horizonHours}h`,
        );
      }
    }
  }
  if (record.cirqueP10Cm > record.cirqueP50Cm || record.cirqueP50Cm > record.cirqueP90Cm) {
    issues.push(
      `${record.resortSlug}: crossed quantiles [${record.cirqueP10Cm}, ${record.cirqueP50Cm}, ${record.cirqueP90Cm}]`,
    );
  }
  return issues;
}

/**
 * Produces a stratified WeatherBench-style verification summary across horizons, storm-intensity
 * regimes, truth sources (`station` vs `model_analysis`), and individual NWP models.
 */
export function summarizeVerificationDataset(
  records: readonly CalibrationObservationRecord[],
): VerificationDatasetSummary {
  const integrityIssues: string[] = [];
  const allSamples: ForecastEvalSample[] = [];
  const byHorizonMap = new Map<string, ForecastEvalSample[]>();
  const byRegimeMap: Record<StormIntensityRegime, ForecastEvalSample[]> = {
    dry: [],
    light: [],
    moderate: [],
    heavy: [],
  };
  const byTruthMap: Record<"station" | "model_analysis", ForecastEvalSample[]> = {
    station: [],
    model_analysis: [],
  };

  interface DetAgg {
    count: number;
    absErrSum: number;
    sqErrSum: number;
    biasSum: number;
    brier6Sum: number;
    brier12Sum: number;
  }
  const modelAggs = new Map<string, DetAgg>();
  const accumulateModel = (modelId: string, predCm: number, obsCm: number) => {
    const err = predCm - obsCm;
    const agg = modelAggs.get(modelId) ?? {
      count: 0,
      absErrSum: 0,
      sqErrSum: 0,
      biasSum: 0,
      brier6Sum: 0,
      brier12Sum: 0,
    };
    agg.count += 1;
    agg.absErrSum += Math.abs(err);
    agg.sqErrSum += err * err;
    agg.biasSum += err;
    const p6 = predCm >= THRESHOLD_6IN_CM ? 1 : 0;
    const y6 = obsCm >= THRESHOLD_6IN_CM ? 1 : 0;
    agg.brier6Sum += (p6 - y6) ** 2;
    const p12 = predCm >= THRESHOLD_12IN_CM ? 1 : 0;
    const y12 = obsCm >= THRESHOLD_12IN_CM ? 1 : 0;
    agg.brier12Sum += (p12 - y12) ** 2;
    modelAggs.set(modelId, agg);
  };

  for (const r of records) {
    integrityIssues.push(...validateRecordIntegrity(r));
    if (
      !Number.isFinite(r.observedSnowCm) ||
      !Number.isFinite(r.cirqueP10Cm) ||
      !Number.isFinite(r.cirqueP50Cm) ||
      !Number.isFinite(r.cirqueP90Cm)
    ) {
      continue;
    }

    const sample: ForecastEvalSample = {
      observedSnowCm: r.observedSnowCm,
      p10Cm: r.cirqueP10Cm,
      p50Cm: r.cirqueP50Cm,
      p90Cm: r.cirqueP90Cm,
    };
    allSamples.push(sample);

    const hKey = `${r.horizonHours}h`;
    const hBucket = byHorizonMap.get(hKey);
    if (hBucket) hBucket.push(sample);
    else byHorizonMap.set(hKey, [sample]);

    byRegimeMap[classifyStormIntensityRegime(r.observedSnowCm)].push(sample);
    byTruthMap[r.truthSource ?? "station"].push(sample);

    const rawErrors = r.rawModelErrors;
    let ensSum = 0;
    let ensCount = 0;
    for (const modelId in rawErrors) {
      if (!Object.prototype.hasOwnProperty.call(rawErrors, modelId)) continue;
      const errCm = rawErrors[modelId]!;
      if (!Number.isFinite(errCm)) continue;
      const predCm = Math.max(0, r.observedSnowCm + errCm);
      accumulateModel(modelId, predCm, r.observedSnowCm);
      ensSum += predCm;
      ensCount += 1;
    }
    if (ensCount > 0) {
      accumulateModel("raw_ensemble_mean", ensSum / ensCount, r.observedSnowCm);
    }
  }

  const overall = computeVerificationMetrics(allSamples);
  const byHorizon: Record<string, VerificationMetrics> = {};
  for (const [key, samples] of [...byHorizonMap.entries()].sort(
    ([a], [b]) => Number.parseInt(a, 10) - Number.parseInt(b, 10),
  )) {
    const m = computeVerificationMetrics(samples);
    if (m) byHorizon[key] = m;
  }

  const ensembleAgg = modelAggs.get("raw_ensemble_mean");
  const ensembleMae = ensembleAgg ? ensembleAgg.absErrSum / ensembleAgg.count : null;

  const modelLeaderboard: ModelSkillRow[] = [];
  if (overall) {
    modelLeaderboard.push({
      modelId: "cirque",
      sampleCount: overall.sampleCount,
      maeCm: overall.maeCm,
      rmseCm: overall.rmseCm,
      biasCm: overall.biasCm,
      crpsCm: overall.crpsCm,
      brier6in: overall.brier6in,
      brier12in: overall.brier12in,
      coverage80pct: overall.coverage80pct,
      maeSkillVsEnsemble: ensembleMae !== null ? computeSkillScore(overall.maeCm, ensembleMae) : null,
      crpsSkillVsEnsemble:
        ensembleMae !== null ? computeSkillScore(overall.crpsCm, ensembleMae) : null,
    });
  }

  for (const [modelId, agg] of modelAggs.entries()) {
    const mae = roundTo(agg.absErrSum / agg.count, 3);
    modelLeaderboard.push({
      modelId,
      sampleCount: agg.count,
      maeCm: mae,
      rmseCm: roundTo(Math.sqrt(agg.sqErrSum / agg.count), 3),
      biasCm: roundTo(agg.biasSum / agg.count, 3),
      crpsCm: mae,
      brier6in: roundTo(agg.brier6Sum / agg.count, 4),
      brier12in: roundTo(agg.brier12Sum / agg.count, 4),
      coverage80pct: null,
      maeSkillVsEnsemble: ensembleMae !== null ? computeSkillScore(mae, ensembleMae) : null,
      crpsSkillVsEnsemble: ensembleMae !== null ? computeSkillScore(mae, ensembleMae) : null,
    });
  }

  modelLeaderboard.sort((a, b) => a.crpsCm - b.crpsCm || a.maeCm - b.maeCm);

  return {
    sampleCount: allSamples.length,
    overall,
    byHorizon,
    byRegime: {
      dry: computeVerificationMetrics(byRegimeMap.dry),
      light: computeVerificationMetrics(byRegimeMap.light),
      moderate: computeVerificationMetrics(byRegimeMap.moderate),
      heavy: computeVerificationMetrics(byRegimeMap.heavy),
    },
    byTruthSource: {
      station: computeVerificationMetrics(byTruthMap.station),
      model_analysis: computeVerificationMetrics(byTruthMap.model_analysis),
    },
    modelLeaderboard,
    cirqueMaeSkillVsEnsemble:
      overall && ensembleMae !== null ? computeSkillScore(overall.maeCm, ensembleMae) : null,
    cirqueCrpsSkillVsEnsemble:
      overall && ensembleMae !== null ? computeSkillScore(overall.crpsCm, ensembleMae) : null,
    integrityIssues,
  };
}

export interface WalkForwardBacktestOptions extends Omit<FitOnlineCalibrationOptions, "asOf"> {
  /**
   * When true (default), falls back to a pooled station calibration profile across resorts if
   * a specific resort has not yet reached `minEffectiveSamples`.
   */
  allowPooledFallback?: boolean;
}

export interface WalkForwardComparison {
  deltaMaeCm: number;
  deltaRmseCm: number;
  deltaCrpsCm: number;
  deltaWinkler80Cm: number;
  deltaAbsBiasCm: number;
  coverageBefore: number;
  coverageAfter: number;
  /** Positive z-score indicates calibrated CRPS improves over baseline (`mean(diff) / se`). */
  pairedCrpsZScore: number | null;
  /** Fraction of evaluated windows where online calibration had active adjustments. */
  calibratedWindowFraction: number;
}

export interface WalkForwardEnsembleComparison {
  sampleCount: number;
  equalWeightMaeCm: number;
  skillWeightedMaeCm: number;
  deltaMaeCm: number;
}

export interface WalkForwardBacktestResult {
  evaluatedCount: number;
  calibratedWindowCount: number;
  baseline: VerificationDatasetSummary;
  calibrated: VerificationDatasetSummary;
  comparison: WalkForwardComparison | null;
  ensembleWeighting: WalkForwardEnsembleComparison | null;
}

function resolveCausalIssueMs(record: CalibrationObservationRecord, endMs: number): number {
  if (record.issuedAt) {
    const parsed = Date.parse(record.issuedAt);
    if (Number.isFinite(parsed)) return parsed;
  }
  if (Number.isFinite(endMs)) {
    return endMs - record.horizonHours * 3600_000;
  }
  return Number.NaN;
}

interface EligibleBacktestEntry {
  index: number;
  resortKey: string;
  record: CalibrationObservationRecord;
  issueMs: number;
  endMs: number;
}

const BACKTEST_DAY_MS = 24 * 3600_000;

/**
 * Replays verified ledger records strictly chronologically with zero future leakage:
 * at each forecast issuance time `t`, fits online calibration ONLY from observations whose
 * `targetWindowEnd <= t`, then compares uncalibrated baseline vs calibrated predictions and
 * equal-weight vs skill-weighted raw NWP ensembles.
 */
export function runWalkForwardCalibrationBacktest(
  records: readonly CalibrationObservationRecord[],
  options: WalkForwardBacktestOptions = {},
): WalkForwardBacktestResult {
  const allowPooledFallback = options.allowPooledFallback ?? true;
  const stationOnly = options.stationOnly ?? true;
  const resortFilter = options.resortSlug?.trim().toLowerCase() || undefined;
  const maxAgeDays = clamp(
    options.maxAgeDays !== undefined && Number.isFinite(options.maxAgeDays)
      ? options.maxAgeDays
      : 90,
    1,
    365,
  );
  const maxAgeMs = maxAgeDays * BACKTEST_DAY_MS;

  const eligible: EligibleBacktestEntry[] = [];
  for (const record of records) {
    const resortKey = record.resortSlug.trim().toLowerCase();
    if (resortFilter && resortKey !== resortFilter) continue;
    if (stationOnly && record.truthSource === "model_analysis") continue;
    const endMs = Date.parse(record.targetWindowEnd);
    if (!Number.isFinite(endMs)) continue;
    const issueMs = resolveCausalIssueMs(record, endMs);
    if (!Number.isFinite(issueMs)) continue;
    eligible.push({ index: 0, resortKey, record, issueMs, endMs });
  }
  eligible.sort((a, b) => a.issueMs - b.issueMs || a.endMs - b.endMs);

  let hasOutOfOrderIssue = false;
  for (let i = 0; i < eligible.length; i++) {
    const entry = eligible[i]!;
    entry.index = i;
    if (entry.issueMs > entry.endMs) {
      hasOutOfOrderIssue = true;
    }
  }

  // Sliding causal window sorted by targetWindowEnd so each observation enters & expires O(1) amortized.
  const eligibleByEndMs = [...eligible].sort((a, b) => a.endMs - b.endMs || a.index - b.index);
  let closedCursor = 0;
  const pooledClosed: EligibleBacktestEntry[] = [];
  let pooledWindowStart = 0;
  const byResortClosed = new Map<string, { items: EligibleBacktestEntry[]; start: number }>();

  const baselineRecords: CalibrationObservationRecord[] = [];
  const calibratedRecords: CalibrationObservationRecord[] = [];
  const crpsDiffs: number[] = [];
  let calibratedWindowCount = 0;

  let ensembleCount = 0;
  let equalWeightAbsErrSum = 0;
  let skillWeightedAbsErrSum = 0;

  // Reuse profile fits across records issued at the exact same timestamp (e.g., 24h & 48h horizons).
  let cachedPooledIssueMs = Number.NaN;
  let cachedPooledProfile: ReturnType<typeof fitOnlineCalibrationProfile> | null = null;
  let cachedResortIssueMs = Number.NaN;
  const cachedResortProfiles = new Map<string, ReturnType<typeof fitOnlineCalibrationProfile>>();

  const sliceActiveRecords = (
    items: readonly EligibleBacktestEntry[],
    start: number,
    currentIndex: number,
  ): CalibrationObservationRecord[] => {
    const active: CalibrationObservationRecord[] = [];
    for (let k = start; k < items.length; k++) {
      const entry = items[k]!;
      if (!hasOutOfOrderIssue || entry.index < currentIndex) {
        active.push(entry.record);
      }
    }
    return active;
  };

  for (let i = 0; i < eligible.length; i++) {
    const current = eligible[i]!;
    const { record, issueMs, resortKey } = current;
    const minEndMs = issueMs - maxAgeMs;

    while (closedCursor < eligibleByEndMs.length && eligibleByEndMs[closedCursor]!.endMs <= issueMs) {
      const closed = eligibleByEndMs[closedCursor++]!;
      pooledClosed.push(closed);
      let resortBucket = byResortClosed.get(closed.resortKey);
      if (!resortBucket) {
        resortBucket = { items: [], start: 0 };
        byResortClosed.set(closed.resortKey, resortBucket);
      }
      resortBucket.items.push(closed);
    }

    while (pooledWindowStart < pooledClosed.length && pooledClosed[pooledWindowStart]!.endMs < minEndMs) {
      pooledWindowStart++;
    }

    const resortBucket = byResortClosed.get(resortKey);
    if (resortBucket) {
      while (
        resortBucket.start < resortBucket.items.length &&
        resortBucket.items[resortBucket.start]!.endMs < minEndMs
      ) {
        resortBucket.start++;
      }
    }

    if (cachedResortIssueMs !== issueMs) {
      cachedResortIssueMs = issueMs;
      cachedResortProfiles.clear();
    }

    let profile = !hasOutOfOrderIssue ? cachedResortProfiles.get(resortKey) : undefined;
    if (!profile) {
      const resortHistory = resortBucket
        ? sliceActiveRecords(resortBucket.items, resortBucket.start, i)
        : [];
      profile = fitOnlineCalibrationProfile(resortHistory, {
        ...options,
        asOf: issueMs,
        resortSlug: record.resortSlug,
      });
      if (!hasOutOfOrderIssue) {
        cachedResortProfiles.set(resortKey, profile);
      }
    }

    const bucket = record.horizonHours <= 24 ? "short" : record.horizonHours <= 48 ? "mid" : "extended";
    if (!profile.horizons[bucket].active && allowPooledFallback) {
      if (!hasOutOfOrderIssue && cachedPooledIssueMs === issueMs && cachedPooledProfile) {
        profile = cachedPooledProfile;
      } else {
        const pooledHistory = sliceActiveRecords(pooledClosed, pooledWindowStart, i);
        profile = fitOnlineCalibrationProfile(pooledHistory, {
          ...options,
          asOf: issueMs,
          resortSlug: undefined,
        });
        if (!hasOutOfOrderIssue) {
          cachedPooledIssueMs = issueMs;
          cachedPooledProfile = profile;
        }
      }
    }

    const adjusted = applyCalibratedSnowRange(
      {
        p10Cm: record.cirqueP10Cm,
        p50Cm: record.cirqueP50Cm,
        p90Cm: record.cirqueP90Cm,
      },
      profile,
      record.horizonHours,
    );
    if (profile.horizons[bucket].active) {
      calibratedWindowCount += 1;
    }

    baselineRecords.push(record);
    calibratedRecords.push({
      ...record,
      cirqueP10Cm: adjusted.p10Cm,
      cirqueP50Cm: adjusted.p50Cm,
      cirqueP90Cm: adjusted.p90Cm,
      withinP10P90:
        record.observedSnowCm >= adjusted.p10Cm && record.observedSnowCm <= adjusted.p90Cm,
    });

    const baseCrps = crpsFromMeanPinballCm(
      computePinballCrpsCm(
        record.cirqueP10Cm,
        record.cirqueP50Cm,
        record.cirqueP90Cm,
        record.observedSnowCm,
      ),
    );
    const calCrps = crpsFromMeanPinballCm(
      computePinballCrpsCm(adjusted.p10Cm, adjusted.p50Cm, adjusted.p90Cm, record.observedSnowCm),
    );
    crpsDiffs.push(baseCrps - calCrps);

    // Evaluate skill-weighted NWP ensemble vs equal-weight raw ensemble
    const rawErrors = record.rawModelErrors;
    const validModelIds: string[] = [];
    const validPreds: number[] = [];
    let equalSum = 0;
    for (const modelId in rawErrors) {
      if (!Object.prototype.hasOwnProperty.call(rawErrors, modelId)) continue;
      const err = rawErrors[modelId]!;
      if (!Number.isFinite(err)) continue;
      const pred = Math.max(0, record.observedSnowCm + err);
      validModelIds.push(modelId);
      validPreds.push(pred);
      equalSum += pred;
    }
    if (validModelIds.length >= 2) {
      const equalPred = equalSum / validModelIds.length;
      const baseWeight = 1 / validModelIds.length;
      const weights = resolveCalibratedHorizonModelWeights(
        validModelIds.map((modelId) => ({ modelId, baseWeight })),
        record.horizonHours,
        profile,
      );
      let skillPred = 0;
      for (let m = 0; m < validModelIds.length; m++) {
        skillPred += (weights.get(validModelIds[m]!) ?? 0) * validPreds[m]!;
      }
      ensembleCount += 1;
      equalWeightAbsErrSum += Math.abs(equalPred - record.observedSnowCm);
      skillWeightedAbsErrSum += Math.abs(skillPred - record.observedSnowCm);
    }
  }

  const baseline = summarizeVerificationDataset(baselineRecords);
  const calibrated = summarizeVerificationDataset(calibratedRecords);

  let comparison: WalkForwardComparison | null = null;
  if (baseline.overall && calibrated.overall) {
    let pairedCrpsZScore: number | null = null;
    if (crpsDiffs.length >= 5) {
      const meanDiff = crpsDiffs.reduce((s, d) => s + d, 0) / crpsDiffs.length;
      const variance =
        crpsDiffs.reduce((s, d) => s + (d - meanDiff) ** 2, 0) / (crpsDiffs.length - 1);
      const se = Math.sqrt(variance / crpsDiffs.length);
      if (se > 1e-9) {
        pairedCrpsZScore = roundTo(meanDiff / se, 3);
      }
    }
    comparison = {
      deltaMaeCm: roundTo(calibrated.overall.maeCm - baseline.overall.maeCm, 3),
      deltaRmseCm: roundTo(calibrated.overall.rmseCm - baseline.overall.rmseCm, 3),
      deltaCrpsCm: roundTo(calibrated.overall.crpsCm - baseline.overall.crpsCm, 3),
      deltaWinkler80Cm: roundTo(calibrated.overall.winkler80Cm - baseline.overall.winkler80Cm, 3),
      deltaAbsBiasCm: roundTo(
        Math.abs(calibrated.overall.biasCm) - Math.abs(baseline.overall.biasCm),
        3,
      ),
      coverageBefore: baseline.overall.coverage80pct,
      coverageAfter: calibrated.overall.coverage80pct,
      pairedCrpsZScore,
      calibratedWindowFraction: roundTo(
        eligible.length > 0 ? calibratedWindowCount / eligible.length : 0,
        4,
      ),
    };
  }

  const ensembleWeighting: WalkForwardEnsembleComparison | null =
    ensembleCount > 0
      ? (() => {
          const equalWeightMaeCm = roundTo(equalWeightAbsErrSum / ensembleCount, 3);
          const skillWeightedMaeCm = roundTo(skillWeightedAbsErrSum / ensembleCount, 3);
          return {
            sampleCount: ensembleCount,
            equalWeightMaeCm,
            skillWeightedMaeCm,
            deltaMaeCm: roundTo(skillWeightedMaeCm - equalWeightMaeCm, 3),
          };
        })()
      : null;

  return {
    evaluatedCount: eligible.length,
    calibratedWindowCount,
    baseline,
    calibrated,
    comparison,
    ensembleWeighting,
  };
}

/**
 * Formats a `WalkForwardBacktestResult` as a readable Markdown report for CLI and audit logs.
 */
export function formatBacktestMarkdownReport(result: WalkForwardBacktestResult): string {
  const lines: string[] = [
    "# Cirque Walk-Forward Hindcast Calibration Report",
    "",
    `- **Evaluated windows**: ${result.evaluatedCount} (${result.calibratedWindowCount} calibrated causally)`,
  ];

  const base = result.baseline.overall;
  const cal = result.calibrated.overall;
  if (!base || !cal || !result.comparison) {
    lines.push("- No valid verification windows found.");
    return lines.join("\n");
  }

  const fmtDelta = (val: number) => `${val > 0 ? "+" : ""}${val.toFixed(3)}`;
  lines.push(
    "",
    "## Overall Walk-Forward Comparison",
    "",
    "| Metric | Baseline | Calibrated | Delta |",
    "|---|---:|---:|---:|",
    `| MAE (cm) | ${base.maeCm.toFixed(3)} | ${cal.maeCm.toFixed(3)} | ${fmtDelta(result.comparison.deltaMaeCm)} |`,
    `| RMSE (cm) | ${base.rmseCm.toFixed(3)} | ${cal.rmseCm.toFixed(3)} | ${fmtDelta(result.comparison.deltaRmseCm)} |`,
    `| Signed Bias (cm) | ${base.biasCm.toFixed(3)} | ${cal.biasCm.toFixed(3)} | ${fmtDelta(result.comparison.deltaAbsBiasCm)} (|bias|) |`,
    `| CRPS (cm) | ${base.crpsCm.toFixed(3)} | ${cal.crpsCm.toFixed(3)} | ${fmtDelta(result.comparison.deltaCrpsCm)} |`,
    `| Winkler 80% (cm) | ${base.winkler80Cm.toFixed(3)} | ${cal.winkler80Cm.toFixed(3)} | ${fmtDelta(result.comparison.deltaWinkler80Cm)} |`,
    `| Coverage 80% | ${(base.coverage80pct * 100).toFixed(1)}% | ${(cal.coverage80pct * 100).toFixed(1)}% | ${fmtDelta((cal.coverage80pct - base.coverage80pct) * 100)} pp |`,
    `| Paired CRPS z-score | — | — | ${result.comparison.pairedCrpsZScore ?? "n/a"} |`,
  );

  if (result.ensembleWeighting) {
    lines.push(
      "",
      "## Skill-Weighted vs Equal-Weight Raw NWP Ensemble",
      "",
      `- Equal-weight NWP MAE: **${result.ensembleWeighting.equalWeightMaeCm.toFixed(3)} cm**`,
      `- Skill-weighted NWP MAE: **${result.ensembleWeighting.skillWeightedMaeCm.toFixed(3)} cm** (${fmtDelta(result.ensembleWeighting.deltaMaeCm)} cm, n=${result.ensembleWeighting.sampleCount})`,
    );
  }

  if (result.calibrated.modelLeaderboard.length > 0) {
    lines.push(
      "",
      "## Model Skill Leaderboard (Calibrated Run)",
      "",
      "| Model | n | CRPS (cm) | MAE (cm) | RMSE (cm) | Bias (cm) | Brier 6\" | Brier 12\" |",
      "|---|---:|---:|---:|---:|---:|---:|---:|",
    );
    for (const row of result.calibrated.modelLeaderboard) {
      lines.push(
        `| ${row.modelId} | ${row.sampleCount} | ${row.crpsCm.toFixed(3)} | ${row.maeCm.toFixed(3)} | ${row.rmseCm.toFixed(3)} | ${row.biasCm.toFixed(3)} | ${row.brier6in.toFixed(4)} | ${row.brier12in.toFixed(4)} |`,
      );
    }
  }

  return lines.join("\n");
}
