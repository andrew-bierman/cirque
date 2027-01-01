import type { SnowRange } from "@cirque/contracts";
import { clamp, roundTo } from "./physics";

export type HorizonBucket = "short" | "mid" | "extended";

/**
 * Unified horizon-bucket prior model weights across CONUS and global regional NWP feeds.
 * US weights preserve the calibrated `slr-rf-lgbm-v2 / biasBlend` stacking scale; international
 * high-res regional models (`msc_gem`, `meteofrance_arome`, `jma_msm`) sit on the same scale so
 * regional models do not accidentally double-weight against ECMWF/ICON/GFS.
 */
export const HORIZON_MODEL_WEIGHTS: Record<
  HorizonBucket,
  Record<string, number>
> = {
  short: {
    noaa_nbm: 0.2075,
    noaa_hrrr: 0.2027,
    meteofrance_arome: 0.202,
    msc_gem: 0.198,
    jma_msm: 0.196,
    ecmwf_ifs: 0.1659,
    dwd_icon: 0.1573,
    noaa_gfs: 0.1286,
  },
  mid: {
    noaa_hrrr: 0.1998,
    msc_gem: 0.178,
    meteofrance_arome: 0.174,
    noaa_nbm: 0.1732,
    dwd_icon: 0.1714,
    jma_msm: 0.168,
    noaa_gfs: 0.1579,
    ecmwf_ifs: 0.1512,
  },
  extended: {
    noaa_nbm: 0.2006,
    noaa_hrrr: 0.195,
    dwd_icon: 0.1747,
    ecmwf_ifs: 0.1677,
    msc_gem: 0.165,
    meteofrance_arome: 0.162,
    jma_msm: 0.156,
    noaa_gfs: 0.1266,
  },
};

export function resolveHorizonBucket(horizonHours: number): HorizonBucket {
  if (!Number.isFinite(horizonHours) || horizonHours <= 24) return "short";
  if (horizonHours <= 48) return "mid";
  return "extended";
}

export function getPriorHorizonModelWeight(
  modelId: string,
  fallbackWeight: number,
  horizonHours: number,
): number {
  const bucket = resolveHorizonBucket(horizonHours);
  const prior = HORIZON_MODEL_WEIGHTS[bucket][modelId];
  if (prior !== undefined && Number.isFinite(prior) && prior > 0) {
    return prior;
  }
  return Number.isFinite(fallbackWeight) && fallbackWeight > 0
    ? fallbackWeight
    : 0.15;
}

export interface CalibrationObservationRecord {
  resortSlug: string;
  horizonHours: number;
  issuedAt?: string;
  targetWindowStart?: string;
  targetWindowEnd: string;
  scoredAt?: string;
  observedSnowCm: number;
  cirqueP10Cm: number;
  cirqueP50Cm: number;
  cirqueP90Cm: number;
  withinP10P90: boolean;
  /** Signed per-model errors: modelForecastCm - observedSnowCm. */
  rawModelErrors: Record<string, number>;
  /** Station telemetry (SNOTEL) vs Open-Meteo past-snowfall estimate. */
  truthSource?: "station" | "model_analysis";
  edgeModelVersion?: string;
}

export interface HorizonCalibrationAdjustment {
  horizonBucket: HorizonBucket;
  sampleCount: number;
  effectiveSampleSize: number;
  snowEffectiveSampleSize: number;
  /** Empirical-Bayes multiplicative snow adjustment, bounded [0.75, 1.30]. */
  biasMultiplier: number;
  /** Empirical-Bayes interval half-width multiplier toward 80% coverage, bounded [0.75, 1.45]. */
  spreadScale: number;
  /** Recency-weighted empirical 80% interval coverage (null when sampleCount === 0). */
  empiricalCoverage80pct: number | null;
  /** Recency-weighted signed mean error (cirqueP50 - observed, cm). */
  weightedBiasCm: number | null;
  /** Per-model skill multipliers relative to prior weights, bounded [0.50, 1.80]. */
  modelSkillMultipliers: Record<string, number>;
  /** Per-model recency-weighted storm RMSE in cm. */
  modelRmseCm: Record<string, number>;
  /** True when sufficient verified samples exist to apply adjustments beyond pure prior. */
  active: boolean;
}

export interface OnlineCalibrationProfile {
  asOf: string;
  resortSlug?: string;
  truthSource: "station" | "mixed";
  halfLifeDays: number;
  horizons: Record<HorizonBucket, HorizonCalibrationAdjustment>;
}

export interface FitOnlineCalibrationOptions {
  /** Causal cutoff timestamp: records closing after `asOf` are strictly ignored. */
  asOf?: Date | string | number;
  /** Optional resort filter; omit to fit a pooled regional/global profile. */
  resortSlug?: string;
  /** Exponential recency decay half-life in days (default 14). */
  halfLifeDays?: number;
  /** Maximum observation age in days to retain (default 90). */
  maxAgeDays?: number;
  /** Minimum effective samples required before bias/weight calibration activates (default 5). */
  minEffectiveSamples?: number;
  /** Minimum effective samples required before interval spread recalibration activates (default 8). */
  minSpreadEffectiveSamples?: number;
  /**
   * Default true: only ground-truth `station` (SNOTEL) scores drive online bias updates so
   * forecasts are never calibrated toward Open-Meteo's own coarse-grid past snowfall estimate.
   */
  stationOnly?: boolean;
  /** Nominal target coverage for `[p10, p90]` intervals (default 0.80). */
  targetCoverage80pct?: number;
}

/** Water gain below this is within SNOTEL's 0.1 in reporting step. */
const MIN_SWE_GAIN_MM = 2.5;
/** 10:1 snow. Captures 95% of hand-measured storm snow at Alta and Brighton; 8:1 captured 81%. */
const NEW_SNOW_CM_PER_SWE_MM = 1;

/**
 * New snow from a station's depth change and water gain. Depth alone reads about 60% of hand-measured
 * storm snow, and often zero, because the pack settles while it snows. Rain also adds water, so the
 * water estimate never exceeds `maxSnowCm`, the most snow any weather model expected.
 */
export function estimateNewSnowCm(
  depthChangeCm: number,
  sweGainMm: number | null,
  maxSnowCm: number,
): number {
  if (
    sweGainMm === null ||
    !(sweGainMm >= MIN_SWE_GAIN_MM) ||
    !Number.isFinite(maxSnowCm)
  ) {
    return depthChangeCm;
  }
  const fromWaterCm = Math.min(sweGainMm * NEW_SNOW_CM_PER_SWE_MM, maxSnowCm);
  return roundTo(Math.max(depthChangeCm, fromWaterCm), 2);
}

const DAY_MS = 24 * 3600_000;
const SNOW_EVENT_THRESHOLD_CM = 1.5;
const DRY_EVENT_WEIGHT = 0.2;
const BIAS_PRIOR_PSEUDO_CM = 25;
const BIAS_SHRINKAGE_K = 10;
const SPREAD_SHRINKAGE_K = 12;
const MODEL_WEIGHT_SHRINKAGE_K = 12;
const MODEL_MSE_REGULARIZATION_CM2 = 4.0;
/** New snow per day where a downward live correction starts and stops fading out. */
const STORM_CUT_FADE_START_CM = 5;
const STORM_CUT_FADE_END_CM = 15;
const STORM_CALIBRATED_LOW_SHARE = 0.2;
const MIN_BIAS_MULTIPLIER = 0.75;
const MAX_BIAS_MULTIPLIER = 1.3;
/**
 * Resorts read by the Brighton SNOTEL station, where live raises are off. In a replay of winter
 * 2024-25 that station's new-snow estimate came to 1.9 times what was measured by hand 400 m away:
 * on the days it raised the forecast 12.1 cm fell, against 11.8 cm forecast without the raise and
 * 14.0 cm with it. Raises stay on elsewhere, where they made days of 15 cm or more better.
 */
const RESORTS_WITHOUT_RAISES: ReadonlySet<string> = new Set([
  "brighton",
  "solitude",
]);
const MIN_SPREAD_SCALE = 0.75;
const MAX_SPREAD_SCALE = 1.45;
const MIN_MODEL_MULTIPLIER = 0.5;
const MAX_MODEL_MULTIPLIER = 1.8;
const MIN_NORMALIZED_MODEL_WEIGHT = 0.05;

function toTimestampMs(value: Date | string | number | undefined): number {
  if (value === undefined) return Date.now();
  if (value instanceof Date) return value.getTime();
  if (typeof value === "number") return value;
  return Date.parse(value);
}

function kishFromSums(sumW: number, sumW2: number): number {
  return sumW2 > 0 ? (sumW * sumW) / sumW2 : 0;
}

function emptyHorizonAdjustment(
  horizonBucket: HorizonBucket,
): HorizonCalibrationAdjustment {
  return {
    horizonBucket,
    sampleCount: 0,
    effectiveSampleSize: 0,
    snowEffectiveSampleSize: 0,
    biasMultiplier: 1,
    spreadScale: 1,
    empiricalCoverage80pct: null,
    weightedBiasCm: null,
    modelSkillMultipliers: {},
    modelRmseCm: {},
    active: false,
  };
}

interface ModelAccumulator {
  count: number;
  weightSum: number;
  weightSqSum: number;
  weightedSqErrSum: number;
}

interface HorizonAccumulator {
  sampleCount: number;
  allSumW: number;
  allSumW2: number;
  snowSumW: number;
  snowSumW2: number;
  biasNum: number;
  covNum: number;
  obsSum: number;
  predSum: number;
  modelStats: Map<string, ModelAccumulator>;
}

function createHorizonAccumulator(): HorizonAccumulator {
  return {
    sampleCount: 0,
    allSumW: 0,
    allSumW2: 0,
    snowSumW: 0,
    snowSumW2: 0,
    biasNum: 0,
    covNum: 0,
    obsSum: 0,
    predSum: 0,
    modelStats: new Map(),
  };
}

function resetHorizonAccumulator(acc: HorizonAccumulator): void {
  acc.sampleCount = 0;
  acc.allSumW = 0;
  acc.allSumW2 = 0;
  acc.snowSumW = 0;
  acc.snowSumW2 = 0;
  acc.biasNum = 0;
  acc.covNum = 0;
  acc.obsSum = 0;
  acc.predSum = 0;
  acc.modelStats.clear();
}

export interface PreparsedModelErrorEntry {
  modelId: string;
  errSq: number;
  weightFactor: number;
}

export interface PreparsedCalibrationRecord {
  resortKey: string;
  horizonBucket: HorizonBucket;
  endMs: number;
  scoredMs: number;
  availableMs: number;
  errCm: number;
  withinP10P90: boolean;
  isSnowEvent: boolean;
  eventFactor: number;
  obsPos: number;
  predPos: number;
  modelEntries: readonly PreparsedModelErrorEntry[];
}

/**
 * Pre-parses timestamps and numeric fields of a calibration record once so repeated or incremental
 * walk-forward fits avoid redundant `Date.parse`, string normalization, and `for..in` scans.
 */
export function preparseCalibrationRecord(
  record: CalibrationObservationRecord,
): PreparsedCalibrationRecord | null {
  if (
    !Number.isFinite(record.observedSnowCm) ||
    !Number.isFinite(record.cirqueP10Cm) ||
    !Number.isFinite(record.cirqueP50Cm) ||
    !Number.isFinite(record.cirqueP90Cm) ||
    !Number.isFinite(record.horizonHours) ||
    record.horizonHours <= 0
  ) {
    return null;
  }
  const endMs = Date.parse(record.targetWindowEnd);
  if (!Number.isFinite(endMs)) return null;
  const scoredMs = record.scoredAt ? Date.parse(record.scoredAt) : Number.NaN;
  const availableMs =
    Number.isFinite(scoredMs) && scoredMs > endMs ? scoredMs : endMs;
  const isSnowEvent =
    Math.max(record.observedSnowCm, record.cirqueP50Cm) >=
    SNOW_EVENT_THRESHOLD_CM;
  const obsPos = Math.max(0, record.observedSnowCm);
  const predPos = Math.max(0, record.cirqueP50Cm);
  const modelEntries: PreparsedModelErrorEntry[] = [];
  const rawErrors = record.rawModelErrors;
  for (const modelId in rawErrors) {
    if (!Object.hasOwn(rawErrors, modelId)) continue;
    const errCm = rawErrors[modelId]!;
    if (!Number.isFinite(errCm)) continue;
    const modelPredCm = record.observedSnowCm + errCm;
    const isModelSnow =
      Math.max(record.observedSnowCm, Math.max(0, modelPredCm)) >=
      SNOW_EVENT_THRESHOLD_CM;
    modelEntries.push({
      modelId,
      errSq: errCm * errCm,
      weightFactor: isModelSnow ? 1.0 : DRY_EVENT_WEIGHT,
    });
  }
  return {
    resortKey: record.resortSlug.trim().toLowerCase(),
    horizonBucket: resolveHorizonBucket(record.horizonHours),
    endMs,
    scoredMs,
    availableMs,
    errCm: record.cirqueP50Cm - record.observedSnowCm,
    withinP10P90: record.withinP10P90,
    isSnowEvent,
    eventFactor: isSnowEvent ? 1.0 : DRY_EVENT_WEIGHT,
    obsPos,
    predPos,
    modelEntries,
  };
}

function updateHorizonAccumulatorFromPreparsed(
  acc: HorizonAccumulator,
  rec: PreparsedCalibrationRecord,
  u: number,
  sign: 1 | -1,
): void {
  acc.sampleCount += sign;
  const eventW = u * rec.eventFactor;
  if (Number.isFinite(eventW) && eventW > 0) {
    acc.allSumW += sign * eventW;
    acc.allSumW2 += sign * eventW * eventW;
  }
  acc.biasNum += sign * eventW * rec.errCm;
  if (rec.withinP10P90) {
    acc.covNum += sign * eventW;
  }
  if (rec.isSnowEvent) {
    if (Number.isFinite(u) && u > 0) {
      acc.snowSumW += sign * u;
      acc.snowSumW2 += sign * u * u;
    }
    acc.obsSum += sign * u * rec.obsPos;
    acc.predSum += sign * u * rec.predPos;
  }

  const entries = rec.modelEntries;
  for (let i = 0; i < entries.length; i++) {
    const m = entries[i]!;
    const w = u * m.weightFactor;
    let stats = acc.modelStats.get(m.modelId);
    if (!stats) {
      if (sign < 0) continue;
      stats = { count: 0, weightSum: 0, weightSqSum: 0, weightedSqErrSum: 0 };
      acc.modelStats.set(m.modelId, stats);
    }
    stats.count += sign;
    if (sign < 0 && stats.count <= 0) {
      acc.modelStats.delete(m.modelId);
      continue;
    }
    if (Number.isFinite(w) && w > 0) {
      stats.weightSum += sign * w;
      stats.weightSqSum += sign * w * w;
    }
    stats.weightedSqErrSum += sign * w * m.errSq;
  }
}

function accumulateHorizonRecord(
  acc: HorizonAccumulator,
  record: CalibrationObservationRecord,
  recencyWeight: number,
  eventWeight: number,
  isSnowEvent: boolean,
): void {
  acc.sampleCount++;
  if (Number.isFinite(eventWeight) && eventWeight > 0) {
    acc.allSumW += eventWeight;
    acc.allSumW2 += eventWeight * eventWeight;
  }
  acc.biasNum += eventWeight * (record.cirqueP50Cm - record.observedSnowCm);
  if (record.withinP10P90) {
    acc.covNum += eventWeight;
  }
  if (isSnowEvent) {
    if (Number.isFinite(recencyWeight) && recencyWeight > 0) {
      acc.snowSumW += recencyWeight;
      acc.snowSumW2 += recencyWeight * recencyWeight;
    }
    acc.obsSum += recencyWeight * Math.max(0, record.observedSnowCm);
    acc.predSum += recencyWeight * Math.max(0, record.cirqueP50Cm);
  }

  const rawErrors = record.rawModelErrors;
  for (const modelId in rawErrors) {
    if (!Object.hasOwn(rawErrors, modelId)) continue;
    const errCm = rawErrors[modelId]!;
    if (!Number.isFinite(errCm)) continue;
    const modelPredCm = record.observedSnowCm + errCm;
    const isModelSnow =
      Math.max(record.observedSnowCm, Math.max(0, modelPredCm)) >=
      SNOW_EVENT_THRESHOLD_CM;
    const w = recencyWeight * (isModelSnow ? 1.0 : DRY_EVENT_WEIGHT);
    let entry = acc.modelStats.get(modelId);
    if (!entry) {
      entry = { count: 0, weightSum: 0, weightSqSum: 0, weightedSqErrSum: 0 };
      acc.modelStats.set(modelId, entry);
    }
    entry.count++;
    if (Number.isFinite(w) && w > 0) {
      entry.weightSum += w;
      entry.weightSqSum += w * w;
    }
    entry.weightedSqErrSum += w * errCm * errCm;
  }
}

function finalizeHorizonBucket(
  horizonBucket: HorizonBucket,
  acc: HorizonAccumulator,
  options: {
    minEffectiveSamples: number;
    minSpreadEffectiveSamples: number;
    targetCoverage: number;
    maxBiasMultiplier: number;
  },
  scale = 1,
): HorizonCalibrationAdjustment {
  if (acc.sampleCount === 0) {
    return emptyHorizonAdjustment(horizonBucket);
  }

  const effectiveSampleSize = kishFromSums(
    Math.max(0, acc.allSumW),
    Math.max(0, acc.allSumW2),
  );
  const snowEffectiveSampleSize = kishFromSums(
    Math.max(0, acc.snowSumW),
    Math.max(0, acc.snowSumW2),
  );
  const weightedBiasCm =
    acc.allSumW > 0 ? roundTo(acc.biasNum / acc.allSumW, 3) : null;
  const empiricalCoverage80pct =
    acc.allSumW > 0 ? roundTo(acc.covNum / acc.allSumW, 4) : null;

  // 1. Empirical-Bayes multiplicative snow bias correction (ratio of recency-weighted means)
  let biasMultiplier = 1;
  if (snowEffectiveSampleSize >= options.minEffectiveSamples) {
    const obsSum = Math.max(0, acc.obsSum * scale);
    const predSum = Math.max(0, acc.predSum * scale);
    const rawRatio =
      (obsSum + BIAS_PRIOR_PSEUDO_CM) / (predSum + BIAS_PRIOR_PSEUDO_CM);
    const shrinkage =
      snowEffectiveSampleSize / (snowEffectiveSampleSize + BIAS_SHRINKAGE_K);
    biasMultiplier = roundTo(
      clamp(
        1 + shrinkage * (rawRatio - 1),
        MIN_BIAS_MULTIPLIER,
        options.maxBiasMultiplier,
      ),
      4,
    );
  }

  // 2. Empirical-Bayes interval spread recalibration toward nominal 80% coverage
  let spreadScale = 1;
  if (
    empiricalCoverage80pct !== null &&
    effectiveSampleSize >= options.minSpreadEffectiveSamples
  ) {
    const coverageGap = options.targetCoverage - empiricalCoverage80pct;
    const spreadShrinkage =
      effectiveSampleSize / (effectiveSampleSize + SPREAD_SHRINKAGE_K);
    const rawScale = Math.exp(1.25 * coverageGap * spreadShrinkage);
    spreadScale = roundTo(
      clamp(rawScale, MIN_SPREAD_SCALE, MAX_SPREAD_SCALE),
      4,
    );
  }

  // 3. Per-model skill weighting via recency-weighted inverse regularized MSE
  const modelRmseCm: Record<string, number> = {};
  const eligibleModels: Array<{
    modelId: string;
    nEff: number;
    invMse: number;
  }> = [];
  for (const [modelId, stats] of acc.modelStats.entries()) {
    if (stats.count <= 0 || stats.weightSum <= 0) continue;
    const mse = Math.max(0, stats.weightedSqErrSum / stats.weightSum);
    const rmse = Math.sqrt(mse);
    modelRmseCm[modelId] = roundTo(rmse, 3);
    const nEff = kishFromSums(stats.weightSum, Math.max(0, stats.weightSqSum));
    if (nEff >= options.minEffectiveSamples) {
      eligibleModels.push({
        modelId,
        nEff,
        invMse: 1 / (mse + MODEL_MSE_REGULARIZATION_CM2),
      });
    }
  }

  const modelSkillMultipliers: Record<string, number> = {};
  if (eligibleModels.length >= 2) {
    let invMseSum = 0;
    for (const item of eligibleModels) {
      invMseSum += item.invMse;
    }
    const meanInvMse = invMseSum / eligibleModels.length;
    if (meanInvMse > 0) {
      for (const { modelId, nEff, invMse } of eligibleModels) {
        const relativeSkill = invMse / meanInvMse;
        const shrinkage = nEff / (nEff + MODEL_WEIGHT_SHRINKAGE_K);
        modelSkillMultipliers[modelId] = roundTo(
          clamp(
            1 + shrinkage * (relativeSkill - 1),
            MIN_MODEL_MULTIPLIER,
            MAX_MODEL_MULTIPLIER,
          ),
          4,
        );
      }
    }
  }

  const active =
    biasMultiplier !== 1 ||
    spreadScale !== 1 ||
    Object.keys(modelSkillMultipliers).length > 0;

  return {
    horizonBucket,
    sampleCount: acc.sampleCount,
    effectiveSampleSize: roundTo(effectiveSampleSize, 2),
    snowEffectiveSampleSize: roundTo(snowEffectiveSampleSize, 2),
    biasMultiplier,
    spreadScale,
    empiricalCoverage80pct,
    weightedBiasCm,
    modelSkillMultipliers,
    modelRmseCm,
    active,
  };
}

function finalizeCalibrationProfile(
  safeAsOfMs: number,
  halfLifeDays: number,
  stationOnly: boolean,
  resortFilter: string | undefined,
  buckets: Record<HorizonBucket, HorizonAccumulator>,
  fitOpts: {
    minEffectiveSamples: number;
    minSpreadEffectiveSamples: number;
    targetCoverage: number;
  },
  scale = 1,
): OnlineCalibrationProfile {
  const maxBiasMultiplier =
    resortFilter && RESORTS_WITHOUT_RAISES.has(resortFilter)
      ? 1
      : MAX_BIAS_MULTIPLIER;
  const finalize = (bucket: HorizonBucket) =>
    finalizeHorizonBucket(
      bucket,
      buckets[bucket],
      { ...fitOpts, maxBiasMultiplier },
      scale,
    );
  const shortAdj = finalize("short");
  const midAdj = finalize("mid");
  let extendedAdj = finalize("extended");

  // D1 currently archives 24h and 48h windows; when extended has insufficient direct samples,
  // conservatively inherit damped 48h model-skill weights without extrapolating short-range bias.
  if (
    !extendedAdj.active &&
    Object.keys(midAdj.modelSkillMultipliers).length > 0
  ) {
    const dampedMultipliers: Record<string, number> = {};
    for (const [modelId, mult] of Object.entries(
      midAdj.modelSkillMultipliers,
    )) {
      dampedMultipliers[modelId] = roundTo(1 + 0.5 * (mult - 1), 4);
    }
    extendedAdj = {
      ...extendedAdj,
      modelSkillMultipliers: dampedMultipliers,
      active: Object.keys(dampedMultipliers).length > 0,
    };
  }

  return {
    asOf: new Date(safeAsOfMs).toISOString(),
    ...(resortFilter ? { resortSlug: resortFilter } : {}),
    truthSource: stationOnly ? "station" : "mixed",
    halfLifeDays,
    horizons: {
      short: shortAdj,
      mid: midAdj,
      extended: extendedAdj,
    },
  };
}

/**
 * O(1)-amortized sliding-window online calibration accumulator using anchored exponential decay:
 * `2^(-(t - t_k)/H) = exp(-lambda * (t - anchor)) * exp(lambda * (t_k - anchor))`.
 * Periodically re-anchors so anchored weights stay bounded in `[exp(-4 ln 2), exp(4 ln 2)]`,
 * preventing overflow and floating-point subtraction drift across multi-season walk-forward runs.
 */
export class AnchoredCalibrationWindow {
  private readonly lambdaPerMs: number;
  private readonly maxAnchorSpanMs: number;
  private readonly halfLifeDays: number;
  private readonly stationOnly: boolean;
  private readonly resortSlug: string | undefined;
  private readonly fitOpts: {
    minEffectiveSamples: number;
    minSpreadEffectiveSamples: number;
    targetCoverage: number;
  };
  private readonly buckets: Record<HorizonBucket, HorizonAccumulator> = {
    short: createHorizonAccumulator(),
    mid: createHorizonAccumulator(),
    extended: createHorizonAccumulator(),
  };
  private readonly activeU = new Map<PreparsedCalibrationRecord, number>();
  private anchorMs = Number.NaN;
  private removalsSinceRebuild = 0;

  constructor(params: {
    halfLifeDays: number;
    minEffectiveSamples: number;
    minSpreadEffectiveSamples: number;
    targetCoverage: number;
    stationOnly: boolean;
    resortSlug?: string;
  }) {
    this.halfLifeDays = params.halfLifeDays;
    this.lambdaPerMs = Math.LN2 / (params.halfLifeDays * DAY_MS);
    // Keep exp(lambda * delta) in [1/16, 16] (u^2 in [1/256, 256]) for full float64 precision.
    this.maxAnchorSpanMs = 4 * params.halfLifeDays * DAY_MS;
    this.stationOnly = params.stationOnly;
    this.resortSlug = params.resortSlug;
    this.fitOpts = {
      minEffectiveSamples: params.minEffectiveSamples,
      minSpreadEffectiveSamples: params.minSpreadEffectiveSamples,
      targetCoverage: params.targetCoverage,
    };
  }

  private clearBuckets(): void {
    resetHorizonAccumulator(this.buckets.short);
    resetHorizonAccumulator(this.buckets.mid);
    resetHorizonAccumulator(this.buckets.extended);
  }

  private rebuild(newAnchorMs: number): void {
    this.clearBuckets();
    this.anchorMs = newAnchorMs;
    this.removalsSinceRebuild = 0;
    for (const rec of this.activeU.keys()) {
      const u = Math.exp(this.lambdaPerMs * (rec.endMs - newAnchorMs));
      this.activeU.set(rec, u);
      updateHorizonAccumulatorFromPreparsed(
        this.buckets[rec.horizonBucket],
        rec,
        u,
        1,
      );
    }
  }

  add(rec: PreparsedCalibrationRecord): void {
    if (this.activeU.has(rec)) return;
    if (!Number.isFinite(this.anchorMs)) {
      this.anchorMs = rec.endMs;
    } else if (Math.abs(rec.endMs - this.anchorMs) > this.maxAnchorSpanMs) {
      this.activeU.set(rec, 0);
      this.rebuild(rec.endMs);
      return;
    }
    const u = Math.exp(this.lambdaPerMs * (rec.endMs - this.anchorMs));
    this.activeU.set(rec, u);
    updateHorizonAccumulatorFromPreparsed(
      this.buckets[rec.horizonBucket],
      rec,
      u,
      1,
    );
  }

  remove(rec: PreparsedCalibrationRecord): void {
    const u = this.activeU.get(rec);
    if (u === undefined) return;
    this.activeU.delete(rec);
    if (this.activeU.size === 0) {
      this.clearBuckets();
      this.anchorMs = Number.NaN;
      this.removalsSinceRebuild = 0;
      return;
    }
    updateHorizonAccumulatorFromPreparsed(
      this.buckets[rec.horizonBucket],
      rec,
      u,
      -1,
    );
    this.removalsSinceRebuild += 1;
    if (this.removalsSinceRebuild >= Math.max(64, this.activeU.size)) {
      this.rebuild(this.anchorMs);
    }
  }

  snapshot(asOfMs: number): OnlineCalibrationProfile {
    if (
      this.activeU.size > 0 &&
      Math.abs(asOfMs - this.anchorMs) > this.maxAnchorSpanMs
    ) {
      this.rebuild(asOfMs);
    }
    const scale =
      this.activeU.size > 0
        ? Math.exp(-this.lambdaPerMs * (asOfMs - this.anchorMs))
        : 1;
    return finalizeCalibrationProfile(
      asOfMs,
      this.halfLifeDays,
      this.stationOnly,
      this.resortSlug,
      this.buckets,
      this.fitOpts,
      scale,
    );
  }
}

/**
 * Fits a strictly causal, empirical-Bayes online calibration profile from verified historical
 * forecast scores. Safe under sparse or noisy samples: shrinks smoothly toward neutral priors
 * (`biasMultiplier = 1`, `spreadScale = 1`, prior model weights) when effective sample size is low.
 */
export function fitOnlineCalibrationProfile(
  records: readonly CalibrationObservationRecord[],
  options: FitOnlineCalibrationOptions = {},
): OnlineCalibrationProfile {
  const asOfMs = toTimestampMs(options.asOf);
  const safeAsOfMs = Number.isFinite(asOfMs) ? asOfMs : Date.now();
  const halfLifeDays = clamp(
    options.halfLifeDays !== undefined && Number.isFinite(options.halfLifeDays)
      ? options.halfLifeDays
      : 14,
    1,
    180,
  );
  const maxAgeDays = clamp(
    options.maxAgeDays !== undefined && Number.isFinite(options.maxAgeDays)
      ? options.maxAgeDays
      : 90,
    1,
    365,
  );
  const minEffectiveSamples = Math.max(1, options.minEffectiveSamples ?? 5);
  const minSpreadEffectiveSamples = Math.max(
    minEffectiveSamples,
    options.minSpreadEffectiveSamples ?? 8,
  );
  const stationOnly = options.stationOnly ?? true;
  const targetCoverage = clamp(options.targetCoverage80pct ?? 0.8, 0.5, 0.95);
  const resortFilter = options.resortSlug?.trim().toLowerCase() || undefined;
  const negLn2OverHalfLifeMs = -Math.LN2 / (halfLifeDays * DAY_MS);
  const minWindowEndMs = safeAsOfMs - maxAgeDays * DAY_MS;

  const buckets: Record<HorizonBucket, HorizonAccumulator> = {
    short: createHorizonAccumulator(),
    mid: createHorizonAccumulator(),
    extended: createHorizonAccumulator(),
  };

  for (let i = 0; i < records.length; i++) {
    const record = records[i]!;
    if (resortFilter && record.resortSlug.trim().toLowerCase() !== resortFilter)
      continue;
    if (stationOnly && record.truthSource === "model_analysis") continue;
    if (
      !Number.isFinite(record.observedSnowCm) ||
      !Number.isFinite(record.cirqueP10Cm) ||
      !Number.isFinite(record.cirqueP50Cm) ||
      !Number.isFinite(record.cirqueP90Cm) ||
      !Number.isFinite(record.horizonHours) ||
      record.horizonHours <= 0
    ) {
      continue;
    }

    const windowEndMs = Date.parse(record.targetWindowEnd);
    if (
      !Number.isFinite(windowEndMs) ||
      windowEndMs > safeAsOfMs ||
      windowEndMs < minWindowEndMs
    ) {
      continue;
    }
    if (record.scoredAt) {
      const scoredMs = Date.parse(record.scoredAt);
      if (Number.isFinite(scoredMs) && scoredMs > safeAsOfMs) continue;
    }

    const recencyWeight = Math.exp(
      (safeAsOfMs - windowEndMs) * negLn2OverHalfLifeMs,
    );
    const isSnowEvent =
      Math.max(record.observedSnowCm, record.cirqueP50Cm) >=
      SNOW_EVENT_THRESHOLD_CM;
    const eventWeight = recencyWeight * (isSnowEvent ? 1.0 : DRY_EVENT_WEIGHT);
    const bucket = resolveHorizonBucket(record.horizonHours);
    accumulateHorizonRecord(
      buckets[bucket],
      record,
      recencyWeight,
      eventWeight,
      isSnowEvent,
    );
  }

  return finalizeCalibrationProfile(
    safeAsOfMs,
    halfLifeDays,
    stationOnly,
    resortFilter,
    buckets,
    { minEffectiveSamples, minSpreadEffectiveSamples, targetCoverage },
  );
}

/**
 * Resolves normalized ensemble weights (summing strictly to 1.0) across the supplied models for
 * `horizonHours`, combining calibrated horizon priors with empirical online skill multipliers.
 */
export function resolveCalibratedHorizonModelWeights(
  models: ReadonlyArray<{ modelId: string; baseWeight: number }>,
  horizonHours: number,
  calibration?: OnlineCalibrationProfile,
): Map<string, number> {
  const result = new Map<string, number>();
  if (models.length === 0) return result;

  const bucket = resolveHorizonBucket(horizonHours);
  const multipliers = calibration?.horizons[bucket]?.modelSkillMultipliers;

  const rawWeights = new Float64Array(models.length);
  let sum = 0;
  for (let i = 0; i < models.length; i++) {
    const m = models[i]!;
    const prior = getPriorHorizonModelWeight(
      m.modelId,
      m.baseWeight,
      horizonHours,
    );
    const mult = multipliers?.[m.modelId];
    const safeMult =
      mult !== undefined && Number.isFinite(mult)
        ? clamp(mult, MIN_MODEL_MULTIPLIER, MAX_MODEL_MULTIPLIER)
        : 1.0;
    const w = Math.max(1e-6, prior * safeMult);
    rawWeights[i] = w;
    sum += w;
  }

  if (sum <= 0) {
    const uniform = 1 / models.length;
    for (let i = 0; i < models.length; i++)
      result.set(models[i]!.modelId, uniform);
    return result;
  }

  // Enforce a safe minimum weight floor when multiple models are active so no feed is silenced
  const floor =
    models.length > 1
      ? Math.min(MIN_NORMALIZED_MODEL_WEIGHT, 0.5 / models.length)
      : 0;
  let flooredSum = 0;
  for (let i = 0; i < models.length; i++) {
    const normalized = Math.max(floor, rawWeights[i]! / sum);
    rawWeights[i] = normalized;
    flooredSum += normalized;
  }

  for (let i = 0; i < models.length; i++) {
    result.set(models[i]!.modelId, rawWeights[i]! / flooredSum);
  }
  return result;
}

/**
 * Applies online empirical-Bayes bias and spread recalibration to a snowfall quantile range
 * while strictly preserving non-negativity, zero-dry-day invariance, and `p10 <= p50 <= p90`.
 */
export function applyCalibratedSnowRange(
  range: SnowRange,
  calibration: OnlineCalibrationProfile | undefined,
  horizonHours: number,
  /** Hours the amount covers. A single forecast day covers 24, however far ahead it is. */
  windowHours: number = horizonHours,
): SnowRange {
  const safeP50 = Number.isFinite(range.p50Cm) ? Math.max(0, range.p50Cm) : 0;
  const safeP10 = Number.isFinite(range.p10Cm)
    ? clamp(range.p10Cm, 0, safeP50)
    : 0;
  const safeP90 = Number.isFinite(range.p90Cm)
    ? Math.max(safeP50, range.p90Cm)
    : safeP50;

  if (!calibration || safeP50 <= 0) {
    return {
      p10Cm: roundTo(safeP10, 1),
      p50Cm: roundTo(safeP50, 1),
      p90Cm: roundTo(safeP90, 1),
    };
  }

  const bucket = resolveHorizonBucket(horizonHours);
  const adj = calibration.horizons[bucket];
  if (!adj || !adj.active) {
    return {
      p10Cm: roundTo(safeP10, 1),
      p50Cm: roundTo(safeP50, 1),
      p90Cm: roundTo(safeP90, 1),
    };
  }

  // The correction is fitted mostly on small and dry days against a station that reads low, so it
  // fades out of any cut as the storm grows. Raising or widening still applies in full.
  const cmPerDay =
    safeP50 /
    Math.max(1, (Number.isFinite(windowHours) ? windowHours : 24) / 24);
  const storm = clamp(
    (cmPerDay - STORM_CUT_FADE_START_CM) /
      (STORM_CUT_FADE_END_CM - STORM_CUT_FADE_START_CM),
    0,
    1,
  );
  const fadeCut = (mult: number) =>
    mult < 1 ? mult + storm * (1 - mult) : mult;
  const biasMult = fadeCut(
    clamp(
      Number.isFinite(adj.biasMultiplier) ? adj.biasMultiplier : 1,
      MIN_BIAS_MULTIPLIER,
      MAX_BIAS_MULTIPLIER,
    ),
  );
  const spreadScale = fadeCut(
    clamp(
      Number.isFinite(adj.spreadScale) ? adj.spreadScale : 1,
      MIN_SPREAD_SCALE,
      MAX_SPREAD_SCALE,
    ),
  );

  const p50Cm = roundTo(Math.max(0, safeP50 * biasMult), 1);
  const lowerHalf = Math.max(0, safeP50 - safeP10) * biasMult * spreadScale;
  const upperHalf = Math.max(0, safeP90 - safeP50) * biasMult * spreadScale;
  // Widening a storm range must not push its low back to zero.
  const stormLow =
    storm * p50Cm * Math.min(STORM_CALIBRATED_LOW_SHARE, safeP10 / safeP50);
  const p10Cm = roundTo(clamp(p50Cm - lowerHalf, stormLow, p50Cm), 1);
  const p90Cm = roundTo(Math.max(p50Cm, p50Cm + upperHalf), 1);

  return { p10Cm, p50Cm, p90Cm };
}
