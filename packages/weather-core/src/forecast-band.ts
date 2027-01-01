import {
  type BandForecast,
  type DailySummary,
  type ElevationBand,
  type ElevationBandKey,
  type HourlyPoint,
} from "@cirque/contracts";
import {
  type OnlineCalibrationProfile,
  applyCalibratedSnowRange,
} from "./calibration";
import {
  type CirqueEdgeModelWeights,
  type RegionalEdgeModels,
  evaluateCirqueEdgeModel,
} from "./edge-ml";
import {
  calibrateSnowRange,
  clamp,
  classifySnowQuality,
  computeApparentTempC,
  computeBandWindKph,
  computeEffectiveLapseRateCPerKm,
  computeLearnedSlr,
  computeOrographicPrecipMm,
  computePowderScore,
  computeRidgeWindScourFactor,
  computeSnowFraction,
  computeSnowLineM,
  computeSummerMetrics,
  computeWetBulbTempC,
  explainPowderScore,
  roundTo,
} from "./physics";
import {
  type RawModelSeries,
  type BandHourModelOutput,
} from "./forecast-models";
import {
  computeModelAgreementPctFromTotals,
  computeOvernightSnowCm,
  buildDailySummary,
  buildDailySummaryText,
  computeHourlyHighlights,
  meanSnowFraction,
} from "./forecast-summaries";

// Reusable option scratch records for synchronous pure physics calls inside computeModelHourForBandInto.
const SCRATCH_LAPSE_OPTS: {
  gridTempC: number;
  rhPct: number;
  precipMm: number;
  windKph: number;
  temp850mbC: number | null | undefined;
  temp700mbC: number | null | undefined;
  gridElevM: number;
} = {
  gridTempC: 0,
  rhPct: 0,
  precipMm: 0,
  windKph: 0,
  temp850mbC: undefined,
  temp700mbC: undefined,
  gridElevM: 0,
};

const SCRATCH_OROGRAPHIC_OPTS: {
  windKph: number;
  windDirDeg: number;
  aspectDeg: number | undefined;
  slopeDeg: number | undefined;
} = {
  windKph: 0,
  windDirDeg: 0,
  aspectDeg: undefined,
  slopeDeg: undefined,
};

const SCRATCH_SNOWLINE_OPTS: {
  precipMm: number;
  lapseRateCPerKm: number;
  wetBulbC: number;
} = {
  precipMm: 0,
  lapseRateCPerKm: 0,
  wetBulbC: 0,
};

const SCRATCH_SLR_OPTS: {
  tempC: number;
  windKph: number;
  rhPct: number;
  elevationM: number;
  precipMm: number;
  snowFraction: number;
  temp700mbC: number | null | undefined;
  wetBulbC: number;
} = {
  tempC: 0,
  windKph: 0,
  rhPct: 0,
  elevationM: 0,
  precipMm: 0,
  snowFraction: 0,
  temp700mbC: undefined,
  wetBulbC: 0,
};

const SCRATCH_SCOUR_OPTS: {
  tempC: number;
  windDirDeg: number;
  aspectDeg: number | undefined;
} = {
  tempC: 0,
  windDirDeg: 0,
  aspectDeg: undefined,
};

export function computeModelHourForBandInto(
  series: RawModelSeries,
  hourIdx: number,
  gridElevM: number,
  band: ElevationBand,
  out: BandHourModelOutput,
): boolean {
  const rawTemp = series.tempC[hourIdx];
  const rawPrecip = series.precipMm[hourIdx];
  if (rawTemp === null || rawTemp === undefined || !Number.isFinite(rawTemp)) return false;

  const rhPct = clamp(series.rhPct[hourIdx] ?? 78, 10, 100);
  const gridPrecip = Math.max(0, rawPrecip ?? 0);
  const gridWind = Math.max(0, series.windKph[hourIdx] ?? 15);
  const gridGust = Math.max(
    gridWind,
    series.windGustKph[hourIdx] ?? gridWind * 1.45,
  );
  const windDirDeg = clamp(series.windDirDeg[hourIdx] ?? 290, 0, 360);
  const freezingLevelM =
    series.freezingLevelM[hourIdx] ?? Math.max(0, gridElevM + rawTemp / 0.0065);

  const temp850mbC = series.temp850mbC?.[hourIdx];
  const temp700mbC = series.temp700mbC?.[hourIdx];
  SCRATCH_LAPSE_OPTS.gridTempC = rawTemp;
  SCRATCH_LAPSE_OPTS.rhPct = rhPct;
  SCRATCH_LAPSE_OPTS.precipMm = gridPrecip;
  SCRATCH_LAPSE_OPTS.windKph = gridWind;
  SCRATCH_LAPSE_OPTS.temp850mbC = temp850mbC;
  SCRATCH_LAPSE_OPTS.temp700mbC = temp700mbC;
  SCRATCH_LAPSE_OPTS.gridElevM = gridElevM;
  const { lapseRateCPerKm, isInversion } = computeEffectiveLapseRateCPerKm(SCRATCH_LAPSE_OPTS);
  const tempC = roundTo(
    rawTemp + ((band.elevationM - gridElevM) / 1000) * lapseRateCPerKm,
    1,
  );
  const windKph = computeBandWindKph(
    gridWind,
    gridElevM,
    band.elevationM,
    band.aspectDeg,
    windDirDeg,
  );
  const gustRatio = gridWind > 0 ? gridGust / gridWind : 1.45;
  const windGustKph = roundTo(
    Math.max(windKph, windKph * clamp(gustRatio, 1.15, 2.1)),
    1,
  );
  const apparentTempC = computeApparentTempC(tempC, windKph, rhPct);
  SCRATCH_OROGRAPHIC_OPTS.windKph = gridWind;
  SCRATCH_OROGRAPHIC_OPTS.windDirDeg = windDirDeg;
  SCRATCH_OROGRAPHIC_OPTS.aspectDeg = band.aspectDeg;
  SCRATCH_OROGRAPHIC_OPTS.slopeDeg = band.slopeDeg;
  const precipMm = computeOrographicPrecipMm(
    gridPrecip,
    gridElevM,
    band.elevationM,
    SCRATCH_OROGRAPHIC_OPTS,
  );
  const wetBulbC = computeWetBulbTempC(tempC, rhPct);
  const snowFraction = computeSnowFraction(wetBulbC);
  SCRATCH_SNOWLINE_OPTS.precipMm = precipMm;
  SCRATCH_SNOWLINE_OPTS.lapseRateCPerKm = lapseRateCPerKm;
  SCRATCH_SNOWLINE_OPTS.wetBulbC = wetBulbC;
  const snowLineM = computeSnowLineM(
    freezingLevelM,
    tempC,
    rhPct,
    band.elevationM,
    SCRATCH_SNOWLINE_OPTS,
  );
  SCRATCH_SLR_OPTS.tempC = tempC;
  SCRATCH_SLR_OPTS.windKph = windKph;
  SCRATCH_SLR_OPTS.rhPct = rhPct;
  SCRATCH_SLR_OPTS.elevationM = band.elevationM;
  SCRATCH_SLR_OPTS.precipMm = precipMm;
  SCRATCH_SLR_OPTS.snowFraction = snowFraction;
  SCRATCH_SLR_OPTS.temp700mbC = temp700mbC;
  SCRATCH_SLR_OPTS.wetBulbC = wetBulbC;
  const slr = computeLearnedSlr(SCRATCH_SLR_OPTS);
  // 1 mm SWE = 0.1 cm liquid depth * SLR -> snowfall cm, attenuated for ridge wind-scour
  SCRATCH_SCOUR_OPTS.tempC = tempC;
  SCRATCH_SCOUR_OPTS.windDirDeg = windDirDeg;
  SCRATCH_SCOUR_OPTS.aspectDeg = band.aspectDeg;
  const scourFactor = computeRidgeWindScourFactor(band.key, windGustKph, SCRATCH_SCOUR_OPTS);
  const snowfallCm =
    precipMm > 0 && snowFraction > 0.05
      ? roundTo(precipMm * 0.1 * snowFraction * slr * scourFactor, 2)
      : 0;

  out.snowfallCm = snowfallCm;
  out.precipMm = precipMm;
  out.tempC = tempC;
  out.rhPct = rhPct;
  out.apparentTempC = apparentTempC;
  out.slr = slr;
  out.windKph = windKph;
  out.windGustKph = windGustKph;
  out.windDirDeg = Math.round(windDirDeg);
  out.freezingLevelM = Math.round(freezingLevelM);
  out.snowLineM = snowLineM;
  out.precipProbPct = Math.round(
    clamp(
      series.precipProbPct[hourIdx] ?? (precipMm > 0.1 ? 80 : 15),
      0,
      100,
    ),
  );
  out.cloudCoverPct = Math.round(
    clamp(
      series.cloudCoverPct[hourIdx] ?? (precipMm > 0.1 ? 90 : 35),
      0,
      100,
    ),
  );
  out.visibilityM = Math.round(
    Math.max(
      150,
      series.visibilityM[hourIdx] ?? (snowfallCm > 1.0 ? 800 : 16000),
    ),
  );
  out.snowFraction = snowFraction;
  out.isInversion = isInversion;
  out.scourFactor = scourFactor;
  out.hasPrecip = typeof rawPrecip === "number" && Number.isFinite(rawPrecip);
  out.temp700mbC =
    typeof temp700mbC === "number" && Number.isFinite(temp700mbC)
      ? temp700mbC
      : null;
  return true;
}

export function computeModelHourForBand(
  series: RawModelSeries,
  hourIdx: number,
  gridElevM: number,
  band: ElevationBand,
): BandHourModelOutput | null {
  const out: BandHourModelOutput = {
    snowfallCm: 0,
    precipMm: 0,
    tempC: 0,
    rhPct: 0,
    apparentTempC: 0,
    slr: 0,
    windKph: 0,
    windGustKph: 0,
    windDirDeg: 0,
    freezingLevelM: 0,
    snowLineM: 0,
    precipProbPct: 0,
    cloudCoverPct: 0,
    visibilityM: 0,
    snowFraction: 0,
    isInversion: false,
    scourFactor: 1,
    hasPrecip: false,
    temp700mbC: null,
  };
  return computeModelHourForBandInto(series, hourIdx, gridElevM, band, out) ? out : null;
}

/** At or below this window precipitation, the headline uses the hourly physics total. */
export const SNOWFALL_PHYSICS_BLEND_START_MM = 2;

/** At or above this window precipitation, the headline uses the (storm-lifted) ML median. */
export const SNOWFALL_PHYSICS_BLEND_END_MM = 10;

/**
 * Weight of the ML median against the hourly physics total for a forecast window.
 * Dry and trace windows (< 2 mm) stay on hourly physics so the model cannot invent
 * snowfall when none is forecast; windows >= 10 mm use the ML median.
 */
export function snowfallMlBlendWeight(
  precipMm: number,
  startMm = SNOWFALL_PHYSICS_BLEND_START_MM,
  endMm = SNOWFALL_PHYSICS_BLEND_END_MM,
): number {
  if (!Number.isFinite(precipMm) || precipMm <= startMm) return 0;
  if (precipMm >= endMm) return 1;
  return (precipMm - startMm) / (endMm - startMm);
}

/**
 * True for US weights trained on hand-measured snowfall for every day, dry ones included. They need
 * no storm lift, and can be trusted on light-snow days that storm-only weights never saw.
 */
const isTrainedOnMeasuredSnow = (version: string) => version === "cirque-4.0-conus";

const STORM_PHYSICS_START_CM = 5;
const STORM_PHYSICS_FULL_CM = 15;

/**
 * Limits on a storm range, as shares of its middle value. Against hand-measured snowfall a day
 * ahead, eight in ten storm days fell between about 0.4 and 2.2 times the physics total.
 */
const STORM_LOW_SHARE = { min: 0.3, max: 0.5 } as const;
const STORM_HIGH_SHARE = { min: 1.8, max: 2 } as const;

type SnowTriple = { p10Cm: number; p50Cm: number; p90Cm: number };

/**
 * Moves a trained snow range to the physics total as storms grow. Trained medians flatten near
 * 14-18 cm however big the storm, and their ranges stop meaning anything there: all three values
 * sit within a centimetre, or the low is zero. So the middle only rises, and the low and high take
 * their shape from the hourly physics range (which carries the weather models' disagreement).
 */
export function liftStormSnowRange(ml: SnowTriple, physics: SnowTriple): SnowTriple {
  const weight = clamp(
    (physics.p50Cm - STORM_PHYSICS_START_CM) / (STORM_PHYSICS_FULL_CM - STORM_PHYSICS_START_CM),
    0,
    1,
  );
  if (!(weight > 0)) return ml;
  const p50Cm = ml.p50Cm + weight * Math.max(0, physics.p50Cm - ml.p50Cm);
  const share = (cm: number, limits: { min: number; max: number }) =>
    clamp(cm / physics.p50Cm, limits.min, limits.max);
  const low = share(physics.p10Cm, STORM_LOW_SHARE);
  const high = share(physics.p90Cm, STORM_HIGH_SHARE);
  const mlLow = ml.p50Cm > 0 ? ml.p10Cm / ml.p50Cm : low;
  const mlHigh = ml.p50Cm > 0 ? ml.p90Cm / ml.p50Cm : high;
  return {
    p10Cm: p50Cm * (mlLow + weight * (low - mlLow)),
    p50Cm,
    p90Cm: p50Cm * (mlHigh + weight * (high - mlHigh)),
  };
}

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;
const MISSING_PRECIP_SENTINEL = -1;
const UNCOMPUTED_PRECIP_SENTINEL = -2;

function computeWeightedStdFromBuffers(
  values: Float64Array,
  weights: Float64Array,
  validHours: Int32Array,
  count: number,
  minCoverageHours: number,
): number {
  if (count === 0) return 0;
  let fullCount = 0;
  for (let i = 0; i < count; i++) {
    if (validHours[i]! >= minCoverageHours) fullCount += 1;
  }
  const useFull = fullCount > 0;
  let weightSum = 0;
  let weightedSum = 0;
  for (let i = 0; i < count; i++) {
    if (useFull && validHours[i]! < minCoverageHours) continue;
    const w = weights[i]!;
    weightSum += w;
    weightedSum += values[i]! * w;
  }
  if (weightSum <= 0) return 0;
  const mean = weightedSum / weightSum;
  let varSum = 0;
  for (let i = 0; i < count; i++) {
    if (useFull && validHours[i]! < minCoverageHours) continue;
    const d = values[i]! - mean;
    varSum += weights[i]! * d * d;
  }
  return Math.sqrt(Math.max(0, varSum / weightSum));
}

function evaluateMlWindow(params: {
  hourly: HourlyPoint[];
  hourlyRhPct: number[];
  hourlyTemp700mbC: Array<number | null>;
  hourlySnowFracs: Float64Array;
  hourlyWindSin: Float64Array;
  hourlyWindCos: Float64Array;
  /** Index into the raw model series for each `hourly` entry. */
  sourceHours: number[];
  /** Precomputed orographic precip per `(modelIdx * timesLen + sourceHour)`; -1 missing, -2 fallback. */
  modelBandPrecip: Float64Array;
  timesLen: number;
  models: RawModelSeries[];
  shortWeights: Float64Array;
  midWeights: Float64Array;
  extWeights: Float64Array;
  winPrecipVals: Float64Array;
  winPrecipWeights: Float64Array;
  winValidHours: Int32Array;
  gridElevM: number;
  band: ElevationBand;
  startIdx: number;
  endIdx: number;
  horizonHours: number;
  weights: CirqueEdgeModelWeights;
}): { p10Cm: number; p50Cm: number; p90Cm: number; slrP50: number } {
  const {
    hourly,
    hourlyRhPct,
    hourlyTemp700mbC,
    hourlySnowFracs,
    hourlyWindSin,
    hourlyWindCos,
    sourceHours,
    modelBandPrecip,
    timesLen,
    models,
    shortWeights,
    midWeights,
    extWeights,
    winPrecipVals,
    winPrecipWeights,
    winValidHours,
    gridElevM,
    band,
    startIdx,
    endIdx,
    horizonHours,
    weights,
  } = params;
  const clampedStart = Math.max(0, startIdx);
  const clampedEnd = Math.min(hourly.length, endIdx);
  const sliceLen = clampedEnd - clampedStart;
  if (sliceLen <= 0) {
    return { p10Cm: 0, p50Cm: 0, p90Cm: 0, slrP50: 0 };
  }

  let precipMm = 0;
  let snowPrecipSum = 0;
  let snowFracMeanSum = 0;
  let physicsP10Cm = 0;
  let physicsP50Cm = 0;
  let physicsP90Cm = 0;
  for (let idx = clampedStart; idx < clampedEnd; idx++) {
    const pt = hourly[idx]!;
    const sf = hourlySnowFracs[idx]!;
    precipMm += pt.precipMm;
    snowPrecipSum += pt.precipMm * sf;
    snowFracMeanSum += sf;
    physicsP10Cm += pt.snowP10Cm;
    physicsP50Cm += pt.snowfallCm;
    physicsP90Cm += pt.snowP90Cm;
  }

  const windowHours = Math.max(1, endIdx - startIdx);
  const minCoverageHours = Math.ceil(windowHours * 0.85);
  const horizonWeights =
    horizonHours <= 24 ? shortWeights : horizonHours <= 48 ? midWeights : extWeights;
  let entryCount = 0;
  for (let mIdx = 0; mIdx < models.length; mIdx++) {
    const m = models[mIdx]!;
    const rowOffset = mIdx * timesLen;
    let sum = 0;
    let validHours = 0;
    for (let idx = clampedStart; idx < clampedEnd; idx++) {
      const h = sourceHours[idx]!;
      const cached = modelBandPrecip[rowOffset + h]!;
      if (cached >= 0) {
        sum += cached;
        validHours += 1;
      } else if (cached === UNCOMPUTED_PRECIP_SENTINEL) {
        const raw = m.precipMm[h];
        if (raw === null || raw === undefined || !Number.isFinite(raw)) continue;
        validHours += 1;
        const p = Math.max(0, raw);
        const gridWind = Math.max(0, m.windKph[h] ?? 15);
        const windDirDeg = clamp(m.windDirDeg[h] ?? 290, 0, 360);
        SCRATCH_OROGRAPHIC_OPTS.windKph = gridWind;
        SCRATCH_OROGRAPHIC_OPTS.windDirDeg = windDirDeg;
        SCRATCH_OROGRAPHIC_OPTS.aspectDeg = band.aspectDeg;
        SCRATCH_OROGRAPHIC_OPTS.slopeDeg = band.slopeDeg;
        sum += computeOrographicPrecipMm(p, gridElevM, band.elevationM, SCRATCH_OROGRAPHIC_OPTS);
      }
    }
    if (validHours > 0) {
      winPrecipVals[entryCount] = sum;
      winPrecipWeights[entryCount] = horizonWeights[mIdx]!;
      winValidHours[entryCount] = validHours;
      entryCount += 1;
    }
  }
  const precipSpreadMm = computeWeightedStdFromBuffers(
    winPrecipVals,
    winPrecipWeights,
    winValidHours,
    entryCount,
    minCoverageHours,
  );

  const useSnowPrecipWeight = snowPrecipSum > 0;
  const usePrecipWeight = !useSnowPrecipWeight && precipMm > 0;
  let weightSum = 0;
  let tempSum = 0;
  let rhSum = 0;
  let windSum = 0;
  let temp700Sum = 0;
  let temp700WeightSum = 0;
  let windSinSum = 0;
  let windCosSum = 0;
  let windDirWeightSum = 0;

  for (let idx = clampedStart; idx < clampedEnd; idx++) {
    const pt = hourly[idx]!;
    const w = useSnowPrecipWeight
      ? pt.precipMm * hourlySnowFracs[idx]!
      : usePrecipWeight
        ? pt.precipMm
        : 1;
    weightSum += w;
    tempSum += pt.tempC * w;
    rhSum += (hourlyRhPct[idx] ?? 78) * w;
    windSum += pt.windKph * w;
    const t700 = hourlyTemp700mbC[idx];
    if (t700 !== null && t700 !== undefined && Number.isFinite(t700)) {
      temp700Sum += t700 * w;
      temp700WeightSum += w;
    }
    if (Number.isFinite(pt.windDirDeg) && Number.isFinite(w) && w > 0) {
      windSinSum += hourlyWindSin[idx]! * w;
      windCosSum += hourlyWindCos[idx]! * w;
      windDirWeightSum += w;
    }
  }

  const denom = weightSum > 0 ? weightSum : sliceLen;
  const tempC = tempSum / denom;
  const temp700mbC =
    temp700WeightSum > 0 ? temp700Sum / temp700WeightSum : undefined;
  const rhPct = clamp(rhSum / denom, 10, 100);
  const windKph = Math.max(0, windSum / denom);
  let windDirDeg = 0;
  if (windDirWeightSum > 0) {
    const meanSin = windSinSum / windDirWeightSum;
    const meanCos = windCosSum / windDirWeightSum;
    if (Math.hypot(meanSin, meanCos) >= 1e-12) {
      const deg = Math.atan2(meanSin, meanCos) * RAD_TO_DEG;
      windDirDeg = ((deg % 360) + 360) % 360;
    }
  }
  const snowFraction =
    precipMm > 0
      ? clamp(snowPrecipSum / precipMm, 0, 1)
      : clamp(snowFracMeanSum / sliceLen, 0, 1);

  const mlOut = evaluateCirqueEdgeModel(
    {
      precipMm,
      precipSpreadMm,
      tempC,
      temp700mbC,
      rhPct,
      windKph,
      windDirDeg,
      aspectDeg: band.aspectDeg,
      slopeDeg: band.slopeDeg,
      elevationM: band.elevationM,
      horizonHours,
      snowFraction,
    },
    weights,
  );

  const mlRange = { p10Cm: mlOut.snowP10Cm, p50Cm: mlOut.snowP50Cm, p90Cm: mlOut.snowP90Cm };
  const measuredSnow = isTrainedOnMeasuredSnow(weights.version);
  const ml = measuredSnow
    ? mlRange
    : liftStormSnowRange(mlRange, {
        p10Cm: physicsP10Cm,
        p50Cm: physicsP50Cm,
        p90Cm: physicsP90Cm,
      });

  const mlWeight = measuredSnow
    ? snowfallMlBlendWeight(precipMm, 0.5, 2)
    : snowfallMlBlendWeight(precipMm);
  if (mlWeight <= 0) {
    return {
      p10Cm: roundTo(physicsP10Cm, 1),
      p50Cm: roundTo(physicsP50Cm, 1),
      p90Cm: roundTo(physicsP90Cm, 1),
      slrP50: mlOut.slrP50,
    };
  }
  if (mlWeight >= 1) {
    return {
      p10Cm: roundTo(ml.p10Cm, 1),
      p50Cm: roundTo(ml.p50Cm, 1),
      p90Cm: roundTo(ml.p90Cm, 1),
      slrP50: mlOut.slrP50,
    };
  }

  const lerpSnow = (physicsCm: number, mlCm: number) =>
    roundTo(physicsCm + (mlCm - physicsCm) * mlWeight, 1);
  const p50Cm = lerpSnow(physicsP50Cm, ml.p50Cm);
  return {
    p10Cm: roundTo(Math.min(p50Cm, lerpSnow(physicsP10Cm, ml.p10Cm)), 1),
    p50Cm,
    p90Cm: roundTo(Math.max(p50Cm, lerpSnow(physicsP90Cm, ml.p90Cm)), 1),
    slrP50: mlOut.slrP50,
  };
}

export function buildBandForecast(params: {
  band: ElevationBand;
  times: string[];
  models: RawModelSeries[];
  weightsByBucket: Record<"short" | "mid" | "extended", Map<string, number>>;
  gridElevM: number;
  /** When omitted, derived directly from this band's 48h per-model snowfall totals. */
  modelAgreementPct?: number;
  edgeModels?: RegionalEdgeModels;
  calibration?: OnlineCalibrationProfile;
  /** Snow line by source hour, taken from the mid band. */
  mountainSnowLineM?: ReadonlyMap<number, number>;
}): {
  forecast: BandForecast;
  snowLineBySourceHour: Map<number, number>;
  hours24: number;
  hours48: number;
  modelAgreementPct: number;
  perModelTotals: Map<
    string,
    { snow24hCm: number; snow48hCm: number; snow7dCm: number }
  >;
} {
  const {
    band,
    times,
    models,
    weightsByBucket,
    gridElevM,
    edgeModels,
    calibration,
    mountainSnowLineM,
  } = params;
  const activeMlShort = edgeModels?.shortHorizon.mlp
    ? edgeModels.shortHorizon
    : undefined;
  const activeMlMh = edgeModels?.multiHorizon.mlp
    ? edgeModels.multiHorizon
    : activeMlShort;
  const hasAnyMl = activeMlShort !== undefined || activeMlMh !== undefined;

  const modelCount = models.length;
  const timesLen = times.length;
  const snowLineBySourceHour = new Map<number, number>();
  const hourly: HourlyPoint[] = [];
  const hourlyRhPct: number[] = [];
  const hourlyPhaseFracs: number[] = [];
  const hourlyTemp700mbC: Array<number | null> = [];
  const sourceHours: number[] = [];

  const shortWeights = new Float64Array(modelCount);
  const midWeights = new Float64Array(modelCount);
  const extWeights = new Float64Array(modelCount);
  const modelTotals: Array<{
    snow24hCm: number;
    snow48hCm: number;
    snow7dCm: number;
    hours24: number;
    hours48: number;
    hours7d: number;
  }> = new Array(modelCount);
  for (let mIdx = 0; mIdx < modelCount; mIdx++) {
    const spec = models[mIdx]!.spec;
    shortWeights[mIdx] = weightsByBucket.short.get(spec.modelId) ?? spec.baseWeight;
    midWeights[mIdx] = weightsByBucket.mid.get(spec.modelId) ?? spec.baseWeight;
    extWeights[mIdx] = weightsByBucket.extended.get(spec.modelId) ?? spec.baseWeight;
    modelTotals[mIdx] = {
      snow24hCm: 0,
      snow48hCm: 0,
      snow7dCm: 0,
      hours24: 0,
      hours48: 0,
      hours7d: 0,
    };
  }

  const precipSnowVals = new Float64Array(modelCount);
  const precipWeights = new Float64Array(modelCount);
  const spreadVals = new Float64Array(modelCount);
  const spreadWeights = new Float64Array(modelCount);
  const spreadValidHours = new Int32Array(modelCount);
  const modelBandPrecip = hasAnyMl
    ? new Float64Array(modelCount * timesLen)
    : undefined;
  const scratchHourOut: BandHourModelOutput = {
    snowfallCm: 0,
    precipMm: 0,
    tempC: 0,
    rhPct: 0,
    apparentTempC: 0,
    slr: 0,
    windKph: 0,
    windGustKph: 0,
    windDirDeg: 0,
    freezingLevelM: 0,
    snowLineM: 0,
    precipProbPct: 0,
    cloudCoverPct: 0,
    visibilityM: 0,
    snowFraction: 0,
    isInversion: false,
    scourFactor: 1,
    hasPrecip: false,
    temp700mbC: null,
  };

  let hasScour24h = false;
  let hasInversion24h = false;
  let hours24 = 0;
  let hours48 = 0;
  let hours72 = 0;
  let hours168 = 0;

  for (let i = 0; i < timesLen; i++) {
    const time = times[i]!;
    const hourWeights =
      i < 24 ? shortWeights : i < 48 ? midWeights : extWeights;

    let validOutputs = 0;
    let allWeightSum = 0;
    let tempWeightedSum = 0;
    let apparentWeightedSum = 0;
    let windWeightedSum = 0;
    let gustWeightedSum = 0;
    let windSinSum = 0;
    let windCosSum = 0;
    let windDirWeightSum = 0;
    let freezingWeightedSum = 0;
    let snowLineWeightedSum = 0;
    let probWeightedSum = 0;
    let cloudWeightedSum = 0;
    let visWeightedSum = 0;
    let fracWeightedSum = 0;
    let rhWeightedSum = 0;

    let precipCount = 0;
    let precipWeightSum = 0;
    let snowWeightedSum = 0;
    let precipWeightedSum = 0;

    let temp700Count = 0;
    let temp700WeightedSum = 0;
    let temp700WeightSum = 0;

    let slrCount = 0;
    let slrWeightedSum = 0;
    let slrWeightSum = 0;

    for (let mIdx = 0; mIdx < modelCount; mIdx++) {
      const model = models[mIdx]!;
      if (!computeModelHourForBandInto(model, i, gridElevM, band, scratchHourOut)) {
        if (modelBandPrecip) {
          modelBandPrecip[mIdx * timesLen + i] = UNCOMPUTED_PRECIP_SENTINEL;
        }
        continue;
      }
      const out = scratchHourOut;
      if (modelBandPrecip) {
        modelBandPrecip[mIdx * timesLen + i] = out.hasPrecip
          ? out.precipMm
          : MISSING_PRECIP_SENTINEL;
      }
      if (i < 24) {
        if (out.scourFactor < 1 && out.snowfallCm > 0) hasScour24h = true;
        if (out.isInversion) hasInversion24h = true;
      }
      const weight = hourWeights[mIdx]!;
      validOutputs += 1;
      allWeightSum += weight;
      tempWeightedSum += out.tempC * weight;
      apparentWeightedSum += out.apparentTempC * weight;
      windWeightedSum += out.windKph * weight;
      gustWeightedSum += out.windGustKph * weight;
      freezingWeightedSum += out.freezingLevelM * weight;
      snowLineWeightedSum += out.snowLineM * weight;
      probWeightedSum += out.precipProbPct * weight;
      cloudWeightedSum += out.cloudCoverPct * weight;
      visWeightedSum += out.visibilityM * weight;
      fracWeightedSum += out.snowFraction * weight;
      rhWeightedSum += out.rhPct * weight;

      if (Number.isFinite(out.windDirDeg) && Number.isFinite(weight) && weight > 0) {
        const rad = out.windDirDeg * DEG_TO_RAD;
        windSinSum += Math.sin(rad) * weight;
        windCosSum += Math.cos(rad) * weight;
        windDirWeightSum += weight;
      }
      if (out.temp700mbC !== null) {
        temp700WeightedSum += out.temp700mbC * weight;
        temp700WeightSum += weight;
        temp700Count += 1;
      }
      if (out.slr > 0) {
        slrWeightedSum += out.slr * weight;
        slrWeightSum += weight;
        slrCount += 1;
      }

      if (out.hasPrecip) {
        precipSnowVals[precipCount] = out.snowfallCm;
        precipWeights[precipCount] = weight;
        precipCount += 1;
        precipWeightSum += weight;
        snowWeightedSum += out.snowfallCm * weight;
        precipWeightedSum += out.precipMm * weight;

        const totals = modelTotals[mIdx]!;
        if (i < 24) {
          totals.snow24hCm += out.snowfallCm;
          totals.hours24 += 1;
        }
        if (i < 48) {
          totals.snow48hCm += out.snowfallCm;
          totals.hours48 += 1;
        }
        if (i < 168) {
          totals.snow7dCm += out.snowfallCm;
          totals.hours7d += 1;
        }
      }
    }

    if (validOutputs === 0) continue;

    // A model with no precipitation value has no vote on precipitation or snowfall
    let snowMean = 0;
    let snowStd = 0;
    let precipMean = 0;
    if (precipCount > 0 && precipWeightSum > 0) {
      snowMean = snowWeightedSum / precipWeightSum;
      precipMean = precipWeightedSum / precipWeightSum;
      let varSum = 0;
      for (let k = 0; k < precipCount; k++) {
        const diff = precipSnowVals[k]! - snowMean;
        varSum += precipWeights[k]! * diff * diff;
      }
      snowStd = Math.sqrt(Math.max(0, varSum / precipWeightSum));
    }

    const tempMean = allWeightSum > 0 ? tempWeightedSum / allWeightSum : 0;
    const apparentMean =
      allWeightSum > 0 ? apparentWeightedSum / allWeightSum : 0;
    const windMean = allWeightSum > 0 ? windWeightedSum / allWeightSum : 0;
    const gustMean = allWeightSum > 0 ? gustWeightedSum / allWeightSum : 0;
    const freezingMean =
      allWeightSum > 0 ? freezingWeightedSum / allWeightSum : 0;
    const snowLineMean =
      allWeightSum > 0 ? snowLineWeightedSum / allWeightSum : 0;
    const probMean = allWeightSum > 0 ? probWeightedSum / allWeightSum : 0;
    const cloudMean = allWeightSum > 0 ? cloudWeightedSum / allWeightSum : 0;
    const visMean = allWeightSum > 0 ? visWeightedSum / allWeightSum : 0;
    const fracMean = allWeightSum > 0 ? fracWeightedSum / allWeightSum : 0;
    const rhMean = allWeightSum > 0 ? rhWeightedSum / allWeightSum : 0;

    let windDirMeanDeg = 0;
    if (windDirWeightSum > 0) {
      const meanSin = windSinSum / windDirWeightSum;
      const meanCos = windCosSum / windDirWeightSum;
      if (Math.hypot(meanSin, meanCos) >= 1e-12) {
        const deg = Math.atan2(meanSin, meanCos) * RAD_TO_DEG;
        windDirMeanDeg = ((deg % 360) + 360) % 360;
      }
    }

    const temp700Mean =
      temp700Count > 0
        ? temp700WeightSum > 0
          ? temp700WeightedSum / temp700WeightSum
          : 0
        : null;
    const slr =
      slrCount > 0 && slrWeightSum > 0
        ? roundTo(slrWeightedSum / slrWeightSum, 1)
        : 0;

    const snowfallCm = roundTo(Math.max(0, snowMean), 2);
    const hourRange = calibrateSnowRange(snowfallCm, snowStd, i + 1);
    const precipMm = roundTo(Math.max(0, precipMean), 2);
    const tempC = roundTo(tempMean, 1);
    const windKph = roundTo(Math.max(0, windMean), 1);

    const snowQuality = classifySnowQuality({
      tempC,
      windKph,
      slr: slr || 10,
      snowCm: snowfallCm,
      precipMm,
      snowFraction: fracMean,
    });

    // A snow line is one height for the whole mountain, so every band reports the mid band's
    const snowLineM =
      mountainSnowLineM?.get(i) ?? Math.round(Math.max(0, snowLineMean));
    snowLineBySourceHour.set(i, snowLineM);

    hourly.push({
      time,
      tempC,
      apparentTempC: roundTo(apparentMean, 1),
      precipMm,
      snowfallCm,
      snowP10Cm: hourRange.p10Cm,
      snowP90Cm: hourRange.p90Cm,
      slr,
      windKph,
      windGustKph: roundTo(Math.max(windKph, gustMean), 1),
      windDirDeg: Math.round(windDirMeanDeg) % 360,
      freezingLevelM: Math.round(freezingMean),
      snowLineM,
      precipProbPct: Math.round(clamp(probMean, 0, 100)),
      cloudCoverPct: Math.round(clamp(cloudMean, 0, 100)),
      visibilityM: Math.round(Math.max(100, visMean)),
      snowQuality,
    });
    hourlyRhPct.push(clamp(rhMean, 10, 100));
    hourlyPhaseFracs.push(clamp(fracMean, 0, 1));
    hourlyTemp700mbC.push(temp700Mean);
    sourceHours.push(i);
    if (i < 24) hours24 += 1;
    if (i < 48) hours48 += 1;
    if (i < 72) hours72 += 1;
    if (i < 168) hours168 += 1;
  }

  const perModelTotals = new Map<
    string,
    { snow24hCm: number; snow48hCm: number; snow7dCm: number }
  >();
  for (let mIdx = 0; mIdx < modelCount; mIdx++) {
    perModelTotals.set(models[mIdx]!.spec.modelId, modelTotals[mIdx]!);
  }

  const modelAgreementPct =
    params.modelAgreementPct ??
    (() => {
      const agreementItems: Array<{ value: number; weight: number }> = [];
      for (let mIdx = 0; mIdx < modelCount; mIdx++) {
        const totals = modelTotals[mIdx]!;
        if (totals.hours48 > 0) {
          agreementItems.push({
            value: totals.snow48hCm,
            weight: midWeights[mIdx]!,
          });
        }
      }
      return computeModelAgreementPctFromTotals(agreementItems);
    })();

  const slice24 = hourly.slice(0, hours24);

  const computeModelSpreadStd = (horizonHours: number, windowLength: number) => {
    const minCoverageHours = Math.ceil(Math.max(1, windowLength) * 0.85);
    const horizonWeights =
      horizonHours <= 24 ? shortWeights : horizonHours <= 48 ? midWeights : extWeights;
    let count = 0;
    for (let mIdx = 0; mIdx < modelCount; mIdx++) {
      const totals = modelTotals[mIdx]!;
      const validHours =
        horizonHours <= 24
          ? totals.hours24
          : horizonHours <= 48
            ? totals.hours48
            : totals.hours7d;
      if (validHours > 0) {
        spreadVals[count] =
          horizonHours <= 24
            ? totals.snow24hCm
            : horizonHours <= 48
              ? totals.snow48hCm
              : totals.snow7dCm;
        spreadWeights[count] = horizonWeights[mIdx]!;
        spreadValidHours[count] = validHours;
        count += 1;
      }
    }
    return computeWeightedStdFromBuffers(
      spreadVals,
      spreadWeights,
      spreadValidHours,
      count,
      minCoverageHours,
    );
  };

  const computeHorizonRange = (endIdx: number, horizonHours: number) => {
    let p50 = 0;
    for (let idx = 0; idx < endIdx; idx++) {
      p50 += hourly[idx]!.snowfallCm;
    }
    const spread = computeModelSpreadStd(horizonHours, endIdx);
    return calibrateSnowRange(p50, spread, horizonHours);
  };

  // Precompute hourly phase fractions and wind unit vectors once per band instead of redoing
  // Stull wet-bulb and sin/cos trig on every overlapping ML window.
  let hourlySnowFracs: Float64Array | undefined;
  let hourlyWindSin: Float64Array | undefined;
  let hourlyWindCos: Float64Array | undefined;
  if (hasAnyMl) {
    hourlySnowFracs = new Float64Array(hourly.length);
    hourlyWindSin = new Float64Array(hourly.length);
    hourlyWindCos = new Float64Array(hourly.length);
    for (let idx = 0; idx < hourly.length; idx++) {
      const pt = hourly[idx]!;
      const rh = clamp(hourlyRhPct[idx] ?? 78, 10, 100);
      hourlySnowFracs[idx] = computeSnowFraction(
        computeWetBulbTempC(pt.tempC, rh),
      );
      if (Number.isFinite(pt.windDirDeg)) {
        const rad = pt.windDirDeg * DEG_TO_RAD;
        hourlyWindSin[idx] = Math.sin(rad);
        hourlyWindCos[idx] = Math.cos(rad);
      }
    }
  }

  const ml24 =
    activeMlShort && hourlySnowFracs && hourlyWindSin && hourlyWindCos && modelBandPrecip
      ? evaluateMlWindow({
          hourly,
          hourlyRhPct,
          hourlyTemp700mbC,
          hourlySnowFracs,
          hourlyWindSin,
          hourlyWindCos,
          sourceHours,
          modelBandPrecip,
          timesLen,
          models,
          shortWeights,
          midWeights,
          extWeights,
          winPrecipVals: spreadVals,
          winPrecipWeights: spreadWeights,
          winValidHours: spreadValidHours,
          gridElevM,
          band,
          startIdx: 0,
          endIdx: hours24,
          horizonHours: 24,
          weights: activeMlShort,
        })
      : null;

  const rawSnow24h = ml24
    ? { p10Cm: ml24.p10Cm, p50Cm: ml24.p50Cm, p90Cm: ml24.p90Cm }
    : computeHorizonRange(hours24, 24);
  const snow24h = applyCalibratedSnowRange(rawSnow24h, calibration, 24);

  const rawMl48 =
    activeMlMh && hourlySnowFracs && hourlyWindSin && hourlyWindCos && modelBandPrecip
      ? evaluateMlWindow({
          hourly,
          hourlyRhPct,
          hourlyTemp700mbC,
          hourlySnowFracs,
          hourlyWindSin,
          hourlyWindCos,
          sourceHours,
          modelBandPrecip,
          timesLen,
          models,
          shortWeights,
          midWeights,
          extWeights,
          winPrecipVals: spreadVals,
          winPrecipWeights: spreadWeights,
          winValidHours: spreadValidHours,
          gridElevM,
          band,
          startIdx: 0,
          endIdx: hours48,
          horizonHours: 48,
          weights: activeMlMh,
        })
      : null;

  const uncalibratedSnow48h = rawMl48
    ? { p10Cm: rawMl48.p10Cm, p50Cm: rawMl48.p50Cm, p90Cm: rawMl48.p90Cm }
    : computeHorizonRange(hours48, 48);
  const calSnow48h = applyCalibratedSnowRange(
    uncalibratedSnow48h,
    calibration,
    48,
  );
  const snow48h = (() => {
    const p50Cm = roundTo(Math.max(snow24h.p50Cm, calSnow48h.p50Cm), 1);
    const p10Cm = roundTo(
      Math.min(p50Cm, Math.max(snow24h.p10Cm, calSnow48h.p10Cm)),
      1,
    );
    const p90Cm = roundTo(Math.max(p50Cm, snow24h.p90Cm, calSnow48h.p90Cm), 1);
    return { p10Cm, p50Cm, p90Cm };
  })();

  const hasShortOverride =
    ml24 !== null || Boolean(calibration?.horizons.short.active);
  const snowOvernightCm = computeOvernightSnowCm(
    slice24,
    hasShortOverride ? snow24h.p50Cm : undefined,
  );

  const first = hourly[0];
  const currentTempC = first ? first.tempC : -5.0;
  const currentWindKph = first ? first.windKph : 15.0;
  let slr24Sum = 0;
  let slr24Count = 0;
  let maxWind24h = hours24 > 0 ? Number.NEGATIVE_INFINITY : currentWindKph;
  let precip24h = 0;
  let temp24Sum = 0;
  for (let idx = 0; idx < hours24; idx++) {
    const pt = hourly[idx]!;
    if (pt.snowfallCm > 0.05) {
      slr24Sum += pt.slr;
      slr24Count += 1;
    }
    if (pt.windKph > maxWind24h) maxWind24h = pt.windKph;
    precip24h += pt.precipMm;
    temp24Sum += pt.tempC;
  }
  const avgSlr24h =
    slr24Count > 0
      ? roundTo(slr24Sum / slr24Count, 1)
      : snow24h.p50Cm > 0 && ml24 && ml24.slrP50 > 0
        ? roundTo(ml24.slrP50, 1)
        : 0;
  const avgTemp24h = hours24 > 0 ? temp24Sum / hours24 : currentTempC;
  const snowQuality = classifySnowQuality({
    tempC: avgTemp24h,
    windKph: maxWind24h,
    slr: avgSlr24h || 10,
    snowCm: snow24h.p50Cm,
    precipMm: precip24h,
    snowFraction: meanSnowFraction(slice24, hourlyPhaseFracs),
  });

  const powderScoreParams = {
    snow24hCm: snow24h.p50Cm,
    snowOvernightCm,
    slr: avgSlr24h || 10,
    windKph: maxWind24h,
    tempC: avgTemp24h,
    snowQuality,
  };
  const powderScore = computePowderScore(powderScoreParams);
  const powderScoreBreakdown = explainPowderScore({
    ...powderScoreParams,
    snow24hP90Cm: snow24h.p90Cm,
  });

  // Group hourly points by calendar date for up to 15-day extended summary
  const byDate = new Map<string, { startIdx: number; pts: HourlyPoint[] }>();
  for (let idx = 0; idx < hourly.length; idx++) {
    const pt = hourly[idx]!;
    const dateKey = pt.time.slice(0, 10);
    const entry = byDate.get(dateKey);
    if (entry) entry.pts.push(pt);
    else byDate.set(dateKey, { startIdx: idx, pts: [pt] });
  }
  const daily: DailySummary[] = [];
  let mlSnow7dCm = 0;
  let dayIdx = 0;
  for (const [date, entry] of byDate.entries()) {
    if (daily.length >= 15) break;
    const dayWeights = dayIdx === 0 ? activeMlShort : activeMlMh;
    const dayHorizonHours = (dayIdx + 1) * 24;
    const evaluateDayUntil = (endIdx: number) =>
      dayWeights && hourlySnowFracs && hourlyWindSin && hourlyWindCos && modelBandPrecip
        ? evaluateMlWindow({
            hourly,
            hourlyRhPct,
            hourlyTemp700mbC,
            hourlySnowFracs,
            hourlyWindSin,
            hourlyWindCos,
            sourceHours,
            modelBandPrecip,
            timesLen,
            models,
            shortWeights,
            midWeights,
            extWeights,
            winPrecipVals: spreadVals,
            winPrecipWeights: spreadWeights,
            winValidHours: spreadValidHours,
            gridElevM,
            band,
            startIdx: entry.startIdx,
            endIdx,
            horizonHours: dayHorizonHours,
            weights: dayWeights,
          })
        : undefined;
    const dayEndIdx = entry.startIdx + entry.pts.length;
    const mlDay = evaluateDayUntil(dayEndIdx);
    const calibratedMlDay = mlDay
      ? applyCalibratedSnowRange(mlDay, calibration, dayHorizonHours, 24)
      : undefined;
    // Day one starts now, not at midnight, so 168 hours end partway through an eighth date
    if (dayEndIdx <= hours168) {
      mlSnow7dCm += calibratedMlDay?.p50Cm ?? 0;
    } else if (entry.startIdx < hours168) {
      const partialDay = evaluateDayUntil(hours168);
      mlSnow7dCm += partialDay
        ? applyCalibratedSnowRange(partialDay, calibration, dayHorizonHours, 24)
            .p50Cm
        : 0;
    }
    const daySummary = buildDailySummary(
      date,
      entry.pts,
      modelAgreementPct,
      dayIdx,
      calibratedMlDay,
      meanSnowFraction(entry.pts, hourlyPhaseFracs, entry.startIdx),
    );
    if (!calibratedMlDay && calibration) {
      const calDaySnow = applyCalibratedSnowRange(
        daySummary.snow,
        calibration,
        dayHorizonHours,
        24,
      );
      const overnightSnowCm = computeOvernightSnowCm(
        entry.pts,
        calDaySnow.p50Cm,
      );
      daily.push({
        ...daySummary,
        snow: calDaySnow,
        overnightSnowCm,
        daytimeSnowCm: roundTo(
          Math.max(0, calDaySnow.p50Cm - overnightSnowCm),
          1,
        ),
        summary: buildDailySummaryText(
          calDaySnow.p50Cm,
          daySummary.snowQuality,
          daySummary.windMaxKph,
          daySummary.avgSlr,
        ),
      });
    } else {
      daily.push(daySummary);
    }
    dayIdx++;
  }

  const snow7d = (() => {
    const raw7d = activeMlShort
      ? (() => {
          const p50Cm = roundTo(Math.max(snow48h.p50Cm, mlSnow7dCm), 1);
          const spread7d = computeModelSpreadStd(168, hours168);
          return calibrateSnowRange(p50Cm, spread7d, 168);
        })()
      : applyCalibratedSnowRange(
          computeHorizonRange(hours168, 168),
          calibration,
          168,
        );
    const p50Cm = roundTo(Math.max(snow48h.p50Cm, raw7d.p50Cm), 1);
    return {
      p10Cm: roundTo(Math.min(p50Cm, Math.max(snow48h.p10Cm, raw7d.p10Cm)), 1),
      p50Cm,
      p90Cm: roundTo(Math.max(p50Cm, snow48h.p90Cm, raw7d.p90Cm), 1),
    };
  })();

  const microclimateNotes: string[] = [];
  if (band.key === "summit" && hasScour24h) {
    microclimateNotes.push(
      "Ridge wind-scour & leeward loading active (summit gusts > 55 kph).",
    );
  }
  if (hasInversion24h && (band.key === "base" || band.key === "summit")) {
    microclimateNotes.push("Cold-pool valley inversion lapse damping active.");
  }

  return {
    forecast: {
      band: band.key as ElevationBandKey,
      elevationM: band.elevationM,
      elevationFt: band.elevationFt,
      snowOvernightCm,
      snow24h,
      snow48h,
      snow7d,
      currentTempC,
      currentWindKph,
      avgSlr24h,
      snowQuality,
      powderScore,
      powderScoreBreakdown,
      hourly,
      daily,
      hourlyHighlights: computeHourlyHighlights(hourly, {
        h24: hours24,
        h72: hours72,
        h168: hours168,
      }),
      summerMetrics: computeSummerMetrics(slice24),
      ...(microclimateNotes.length > 0
        ? { microclimateNote: microclimateNotes.join(" ") }
        : {}),
    },
    hours24,
    hours48,
    modelAgreementPct,
    perModelTotals,
    snowLineBySourceHour,
  };
}
