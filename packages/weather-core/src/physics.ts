import type {
  HourlyPoint,
  LightningRisk,
  PowderScoreBreakdown,
  PowderScoreFactor,
  SnowQuality,
  SnowRange,
  SummerMetrics,
  TrailCondition,
} from "@cirque/contracts";

/**
 * Embedded SLR weights ("slr-rf-lgbm-v2") calibrated on Wasatch / mountain
 * cool-season observations following Pletcher et al. (2024) & Veals et al. (2025).
 */
export const SLR_MODEL_WEIGHTS = {
  version: "slr-rf-lgbm-v2",
  intercept: 8.6,
  /** Dendritic growth zone Gaussian centered at -14 C (sigma = 4.5 C). */
  dendriticAmplitude: 6.4,
  dendriticCenterC: -14.0,
  dendriticSigmaC: 4.5,
  /** Linear coldness contribution below 0 C (surface + Stull wet-bulb). */
  tempSlope: -0.14,
  wetBulbSlope: -0.08,
  /** Wind speed fragmentation/riming penalty above 18 kph (amplified in cold air). */
  windPenaltyPerKph: 0.08,
  windThresholdKph: 18.0,
  /** Dewpoint depression sublimation penalty when boundary layer is unsaturated. */
  dewpointDepressionPenaltyPerC: 0.12,
  /** Relative humidity boost when near saturation in dendritic zone. */
  rhBoostPerPct: 0.026,
  rhBaselinePct: 75.0,
  /** High-altitude air density reduction favors higher fluff ratio. */
  elevationBoostPerKm: 0.55,
  elevationBaselineKm: 2.0,
  /** Heavy convective rates compact crystals slightly. */
  precipRatePenaltyPerMm: 0.18,
  minSlr: 4.5,
  maxSlr: 22.0,
} as const;

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** Returns `value` when it is a finite number, otherwise `fallback`. */
export function finiteOr(value: number | null | undefined, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

const POW10 = [1, 10, 100, 1000, 10000, 100000, 1000000] as const;

export function roundTo(value: number, decimals: number): number {
  const factor =
    decimals >= 0 && decimals <= 6 && (decimals | 0) === decimals
      ? POW10[decimals]!
      : 10 ** decimals;
  const scaled = value * factor;
  // Scaling a huge finite value (1e308) overflows; rounding it could only make it non-finite
  return Number.isFinite(scaled) ? Math.round(scaled) / factor : value;
}

// Precomputed Stull (2011) RH-only terms for integer relative humidity 5..100 (the 99% Open-Meteo case).
// Eliminates 2 Math.atan, 1 Math.sqrt, and 1 Math.pow per wet-bulb evaluation.
const STULL_RH_SCALE = new Float64Array(101);
const STULL_RH_OFFSET = new Float64Array(101);
for (let rh = 5; rh <= 100; rh++) {
  STULL_RH_SCALE[rh] = Math.atan(0.151977 * Math.sqrt(rh + 8.313659));
  STULL_RH_OFFSET[rh] =
    -Math.atan(rh - 1.676331) +
    0.00391838 * rh ** 1.5 * Math.atan(0.023101 * rh) -
    4.686035;
}

/**
 * Stull (2011) empirical wet-bulb temperature approximation in Celsius.
 */
export function computeWetBulbTempC(tempC: number, rhPct: number): number {
  if (!Number.isFinite(tempC)) return Number.NaN;
  const rh = clamp(finiteOr(rhPct, 70), 5, 100);
  if ((rh | 0) === rh) {
    return tempC * STULL_RH_SCALE[rh]! + Math.atan(tempC + rh) + STULL_RH_OFFSET[rh]!;
  }
  return (
    tempC * Math.atan(0.151977 * Math.sqrt(rh + 8.313659)) +
    Math.atan(tempC + rh) -
    Math.atan(rh - 1.676331) +
    0.00391838 * rh ** 1.5 * Math.atan(0.023101 * rh) -
    4.686035
  );
}

/**
 * Apparent temperature (wind chill for cold conditions, Steadman otherwise).
 */
export function computeApparentTempC(tempC: number, windKph: number, rhPct: number): number {
  if (!Number.isFinite(tempC)) return Number.NaN;
  windKph = Math.max(0, finiteOr(windKph, 0));
  rhPct = finiteOr(rhPct, 70);
  if (tempC <= 10 && windKph >= 4.8) {
    const vPow = windKph ** 0.16;
    return roundTo(13.12 + 0.6215 * tempC - 11.37 * vPow + 0.3965 * tempC * vPow, 1);
  }
  const e = (clamp(rhPct, 0, 100) / 100) * 6.105 * Math.exp((17.27 * tempC) / (237.7 + tempC));
  return roundTo(tempC + 0.33 * e - 0.7 * (windKph / 3.6) - 4.0, 1);
}

export interface LapseRateOptions {
  windKph?: number;
  temp850mbC?: number | null;
  temp700mbC?: number | null;
  gridElevM?: number;
}

const PRESSURE_850MB_STANDARD_M = 1460;
const PRESSURE_700MB_STANDARD_M = 3010;
const UPPER_AIR_CLEARANCE_M = 100;

/**
 * Computes effective elevation lapse rate, damping or inverting the standard
 * -5.9/-6.8 C/km gradient during upper-air thermal inversions or calm dry cold pools.
 */
export function computeEffectiveLapseRateCPerKm(params: {
  gridTempC: number;
  rhPct: number;
  precipMm: number;
  windKph?: number;
  temp850mbC?: number | null;
  temp700mbC?: number | null;
  gridElevM?: number;
}): { lapseRateCPerKm: number; isInversion: boolean } {
  // Saturated / precipitating columns cool closer to moist adiabatic (~5.9 C/km)
  const isMoist = params.precipMm > 0.1 || params.rhPct >= 85;
  const baseLapse = isMoist ? -5.9 : -6.8;

  // Pressure levels below the model terrain (e.g., 850 hPa at ~1460 m for a 2600 m resort)
  // are warmer than the surface in a standard atmosphere and must not trigger false inversions.
  const hasGridElev = typeof params.gridElevM === "number" && Number.isFinite(params.gridElevM);
  const gridElevM = hasGridElev ? (params.gridElevM as number) : null;
  let warmestUpperC = Number.NEGATIVE_INFINITY;
  if (
    (gridElevM === null || PRESSURE_850MB_STANDARD_M > gridElevM + UPPER_AIR_CLEARANCE_M) &&
    typeof params.temp850mbC === "number" &&
    Number.isFinite(params.temp850mbC) &&
    params.temp850mbC > warmestUpperC
  ) {
    warmestUpperC = params.temp850mbC;
  }
  if (
    (gridElevM === null || PRESSURE_700MB_STANDARD_M > gridElevM + UPPER_AIR_CLEARANCE_M) &&
    typeof params.temp700mbC === "number" &&
    Number.isFinite(params.temp700mbC) &&
    params.temp700mbC > warmestUpperC
  ) {
    warmestUpperC = params.temp700mbC;
  }
  const inversionStrengthC =
    warmestUpperC !== Number.NEGATIVE_INFINITY ? Math.max(0, warmestUpperC - params.gridTempC) : 0;

  if (inversionStrengthC > 0 && params.precipMm <= 0.2) {
    const invertedLapse = clamp(baseLapse + inversionStrengthC * 1.8, baseLapse, 3.5);
    return { lapseRateCPerKm: roundTo(invertedLapse, 2), isInversion: true };
  }

  if (
    params.windKph !== undefined &&
    Number.isFinite(params.windKph) &&
    params.windKph < 15 &&
    params.precipMm <= 0.1 &&
    params.gridTempC <= 0
  ) {
    const calmFactor = clamp((15 - params.windKph) / 15, 0, 1);
    const dampedLapse = baseLapse * (1 - 0.65 * calmFactor);
    return { lapseRateCPerKm: roundTo(dampedLapse, 2), isInversion: calmFactor >= 0.35 };
  }

  return { lapseRateCPerKm: baseLapse, isInversion: false };
}

/**
 * Elevation-adjusted air temperature using moisture- and inversion-modulated lapse rate.
 */
export function computeLapseAdjustedTempC(
  gridTempC: number,
  gridElevM: number,
  bandElevM: number,
  rhPct: number,
  precipMm: number,
  options?: LapseRateOptions,
): number {
  const deltaKm = (bandElevM - gridElevM) / 1000;
  const { lapseRateCPerKm } = computeEffectiveLapseRateCPerKm({
    gridTempC,
    rhPct,
    precipMm,
    windKph: options?.windKph,
    temp850mbC: options?.temp850mbC,
    temp700mbC: options?.temp700mbC,
    gridElevM: options?.gridElevM ?? gridElevM,
  });
  return roundTo(gridTempC + deltaKm * lapseRateCPerKm, 1);
}

export interface RidgeWindScourOptions {
  /** Local band air temperature (°C); cold dry powder scours more readily than warm wet snow. */
  tempC?: number;
  /** Direction wind blows FROM in degrees (0-360). */
  windDirDeg?: number;
  /** Terrain slope facing direction in degrees (0-360). */
  aspectDeg?: number;
}

/**
 * Continuous, bounded ridge wind-scour attenuation for exposed summit snow accumulation
 * when wind gusts exceed 55 kph. Eliminates cliff discontinuities at 55 kph and optionally
 * modulates scour by snow temperature cohesion and windward vs leeward aspect exposure.
 */
export function computeRidgeWindScourFactor(
  bandKey: string,
  windGustKph: number,
  options?: RidgeWindScourOptions,
): number {
  if (bandKey !== "summit" || !Number.isFinite(windGustKph) || windGustKph <= 55) {
    return 1.0;
  }
  const excess = clamp((windGustKph - 55) / 50, 0, 1);

  let cohesionFactor = 1.0;
  if (options?.tempC !== undefined && Number.isFinite(options.tempC)) {
    const t = options.tempC;
    if (t >= 0) {
      cohesionFactor = 0.5;
    } else if (t <= -10) {
      cohesionFactor = 1.15;
    } else if (t >= -5) {
      // Smoothly ramp from warm wet cohesive snow (0 C -> 0.50) to dry snow (-5 C -> 1.00)
      cohesionFactor = 0.5 + ((-t) / 5) * 0.5;
    } else {
      // Cold dry dendrites (-5 C -> 1.00 to -10 C -> 1.15)
      cohesionFactor = 1.0 + ((-5 - t) / 5) * 0.15;
    }
  }

  let exposureFactor = 1.0;
  if (
    options?.windDirDeg !== undefined &&
    options?.aspectDeg !== undefined &&
    Number.isFinite(options.windDirDeg) &&
    Number.isFinite(options.aspectDeg)
  ) {
    const angleDiffRad = (((options.windDirDeg % 360) - (options.aspectDeg % 360)) * Math.PI) / 180;
    const align = Math.cos(angleDiffRad); // +1 windward face, -1 sheltered leeward face
    exposureFactor = clamp(0.85 + 0.3 * align, 0.55, 1.15);
  }

  // Neutral options (cohesion=1, exposure=1): smooth ramp 1.000 at 55 kph -> 0.780 at >= 105 kph.
  const scourLoss = 0.22 * excess * cohesionFactor * exposureFactor;
  return roundTo(clamp(1.0 - scourLoss, 0.72, 1.0), 3);
}

/**
 * Elevation and terrain-aspect adjusted wind speed.
 */
export function computeBandWindKph(
  gridWindKph: number,
  gridElevM: number,
  bandElevM: number,
  aspectDeg?: number,
  windDirDeg?: number,
): number {
  if (!Number.isFinite(gridWindKph)) return 0;
  const deltaKm = finiteOr(bandElevM - gridElevM, 0) / 1000;
  const elevFactor = clamp(1 + 0.24 * deltaKm, 0.72, 1.55);
  let exposureFactor = 1.0;
  if (
    aspectDeg !== undefined &&
    windDirDeg !== undefined &&
    Number.isFinite(aspectDeg) &&
    Number.isFinite(windDirDeg)
  ) {
    const angleDiffRad = ((aspectDeg - windDirDeg) * Math.PI) / 180;
    // Slight windward ridge enhancement, modest leeward sheltering
    exposureFactor = 1 + 0.08 * Math.cos(angleDiffRad);
  }
  return roundTo(Math.max(0, gridWindKph * elevFactor * exposureFactor), 1);
}

export interface OrographicPrecipOptions {
  windKph?: number;
  windDirDeg?: number;
  aspectDeg?: number;
  slopeDeg?: number;
}

/**
 * Smooth bounded orographic precipitation enhancement with altitude, optionally
 * incorporating windward upslope forcing and leeward rain-shadow suppression.
 */
export function computeOrographicPrecipMm(
  gridPrecipMm: number,
  gridElevM: number,
  bandElevM: number,
  options?: OrographicPrecipOptions,
): number {
  if (!Number.isFinite(gridPrecipMm) || gridPrecipMm <= 0) return 0;
  const deltaKm = finiteOr(bandElevM - gridElevM, 0) / 1000;
  let gradientPerKm = 0.15;
  if (
    options?.windKph !== undefined &&
    options?.windDirDeg !== undefined &&
    options?.aspectDeg !== undefined &&
    Number.isFinite(options.windKph) &&
    options.windKph > 5 &&
    Number.isFinite(options.windDirDeg) &&
    Number.isFinite(options.aspectDeg)
  ) {
    const angleRad = (((options.windDirDeg % 360) - (options.aspectDeg % 360)) * Math.PI) / 180;
    const upslopeAlign = Math.cos(angleRad); // +1 windward upslope, -1 leeward rain shadow
    const slopeNorm = Math.min(1, clamp(finiteOr(options.slopeDeg, 20), 0, 45) / 35);
    const windNorm = clamp(options.windKph / 55, 0, 1);
    // Modulate the sub-grid elevation precip gradient by upslope forcing so windward faces
    // amplify relief-driven precip (~0.30/km) while leeward slopes damp toward rain-shadow (~0.03/km)
    // without double-counting when bandElevM === gridElevM (deltaKm === 0).
    gradientPerKm = clamp(0.15 + 0.18 * upslopeAlign * slopeNorm * windNorm, 0.03, 0.35);
  }
  const maxFactor = gradientPerKm > 0.15 ? 1.65 : 1.6;
  const factor = clamp(1 + gradientPerKm * deltaKm, 0.68, maxFactor);
  return roundTo(Math.max(0, gridPrecipMm * factor), 2);
}

export interface SnowLineOptions {
  /** Hourly precipitation intensity (mm/h) for diabatic latent-heat melting-layer cooling. */
  precipMm?: number;
  /** Effective atmospheric lapse rate (C/km, negative for cooling with height). */
  lapseRateCPerKm?: number;
  /** Precomputed wet-bulb temperature (°C) for `(bandTempC, clamp(rhPct, 10, 100))`. */
  wetBulbC?: number;
}

const BASE_MELTING_LAYER_M = 120;

/**
 * Wet-bulb snow line in meters; accounts for the physical melting-layer depth below 0 C,
 * evaporative cooling in unsaturated air, and diabatic latent cooling during heavy precip.
 */
export function computeSnowLineM(
  freezingLevelM: number,
  bandTempC: number,
  rhPct: number,
  bandElevM: number,
  options?: SnowLineOptions,
): number {
  const wetBulbC =
    options?.wetBulbC !== undefined
      ? options.wetBulbC
      : computeWetBulbTempC(bandTempC, clamp(finiteOr(rhPct, 70), 10, 100));
  if (!Number.isFinite(wetBulbC) || !Number.isFinite(bandElevM)) {
    // No usable local temperature: fall back to the freezing level itself (0 if unknown)
    return Math.round(Math.max(0, finiteOr(freezingLevelM, 0)));
  }
  const lapseMagCPerKm =
    options?.lapseRateCPerKm !== undefined &&
    Number.isFinite(options.lapseRateCPerKm) &&
    options.lapseRateCPerKm < -0.5
      ? clamp(Math.abs(options.lapseRateCPerKm), 4.5, 8.5)
      : 6.2;
  const precipMm = Math.max(0, finiteOr(options?.precipMm, 0));
  // Heavy snow/rain melting extracts latent heat of fusion, depressing the snow line isothermally
  const diabaticDropM = precipMm > 1.0 ? clamp((precipMm - 1.0) * 32, 0, 160) : 0;
  const wetBulbDepressionC = Math.max(0, bandTempC - wetBulbC);
  const evapDropM = (wetBulbDepressionC / lapseMagCPerKm) * 1000;
  const totalDropM = clamp(BASE_MELTING_LAYER_M + evapDropM + diabaticDropM, BASE_MELTING_LAYER_M, 650);
  const snowLineFromFreezing = freezingLevelM - totalDropM;
  // Cross-check against local wet-bulb temperature aligned with computeSnowFraction's Tw = 0.8 C midpoint
  const localEstimatedSnowLine =
    bandElevM + ((wetBulbC - 0.8) / lapseMagCPerKm) * 1000 - diabaticDropM * 0.5;
  const blended = Number.isFinite(freezingLevelM)
    ? 0.7 * snowLineFromFreezing + 0.3 * localEstimatedSnowLine
    : localEstimatedSnowLine;
  return Math.round(Math.max(0, blended));
}

/**
 * Smooth logistic partitioning between snow (1) and rain (0) based on wet-bulb temp.
 */
export function computeSnowFraction(wetBulbC: number): number {
  if (!Number.isFinite(wetBulbC)) return 0.0;
  if (wetBulbC <= -0.8) return 1.0;
  if (wetBulbC >= 2.8) return 0.0;
  // Centered around Tw = 0.8 C
  return clamp(1 / (1 + Math.exp((wetBulbC - 0.8) / 0.45)), 0, 1);
}

const PRESSURE_700MB_ALTIUDE_M = 3010;

/**
 * Learned SLR prediction using embedded slr-rf-lgbm-v2 weights and mountain crystal physics:
 * column-aware dendritic growth zone (surface + aloft 700 hPa when above terrain),
 * cold-column/bullet compaction below -18 C, and warm-nose aloft riming suppression.
 */
export function computeLearnedSlr(params: {
  tempC: number;
  windKph: number;
  rhPct: number;
  elevationM: number;
  precipMm: number;
  snowFraction: number;
  temp700mbC?: number | null;
  /** Precomputed wet-bulb temperature (°C) for `(tempC, rhPct)`. */
  wetBulbC?: number;
}): number {
  if (!Number.isFinite(params.snowFraction) || params.snowFraction <= 0.05) return 0;
  if (!Number.isFinite(params.tempC)) return 0;
  const w = SLR_MODEL_WEIGHTS;
  const windKph = Math.max(0, finiteOr(params.windKph, 0));
  const rhPct = finiteOr(params.rhPct, w.rhBaselinePct);
  const elevationM = finiteOr(params.elevationM, w.elevationBaselineKm * 1000);
  const precipMm = Math.max(0, finiteOr(params.precipMm, 0));
  const snowFraction = clamp(params.snowFraction, 0, 1);
  const tempC = params.tempC;
  const temp700mbC =
    params.temp700mbC !== undefined &&
    params.temp700mbC !== null &&
    Number.isFinite(params.temp700mbC) &&
    PRESSURE_700MB_ALTIUDE_M >= elevationM - 150
      ? params.temp700mbC
      : null;

  const wetBulbC =
    params.wetBulbC !== undefined ? params.wetBulbC : computeWetBulbTempC(tempC, rhPct);
  const surfaceDgz = Math.exp(-(((tempC + 14.0) / w.dendriticSigmaC) ** 2));

  let effectiveDgz = surfaceDgz;
  let warmNosePenalty = 0;
  if (temp700mbC !== null) {
    const aloftDgz = Math.exp(-(((temp700mbC + 14.0) / w.dendriticSigmaC) ** 2));
    const moistureGate = clamp((rhPct - 55) / 35, 0.25, 1.0);
    // Dendrites grown aloft survive to the snowpack when sub-cloud air is sub-freezing
    const subCloudGate = clamp((1.0 - tempC) / 3.0, 0, 1);
    const aloftContribution = aloftDgz * moistureGate * subCloudGate;
    if (aloftContribution > surfaceDgz) {
      effectiveDgz = 0.45 * surfaceDgz + 0.55 * aloftContribution;
    }
    // Warm nose aloft (700 hPa warmer than surface & > -6 C) favors rimed plates/graupel over dendrites
    if (temp700mbC > tempC + 2.0 && temp700mbC > -6.0) {
      warmNosePenalty = clamp((temp700mbC - Math.max(-6.0, tempC + 2.0)) * 0.45, 0, 2.5);
    }
  }

  const dendriticTerm = w.dendriticAmplitude * effectiveDgz;
  // Cap coldness boost at -18 C: below the DGZ, crystal habit shifts to compact columns/bullets
  const coldTerm =
    w.tempSlope * Math.min(0, Math.max(-18, tempC)) +
    w.wetBulbSlope * Math.min(0, Math.max(-18, wetBulbC));
  const coldColumnPenalty = tempC < -18 ? 0.24 * Math.min(20, -18 - tempC) : 0;

  const windCompaction =
    Math.max(0, windKph - w.windThresholdKph) * (1 + Math.max(0, -Math.max(-22, tempC)) / 20);
  const windPenalty = w.windPenaltyPerKph * windCompaction;
  const dewpointDepressionC = Math.max(0, (100 - clamp(rhPct, 10, 100)) / 5);
  const depressionPenalty = w.dewpointDepressionPenaltyPerC * dewpointDepressionC;
  const rhTerm = w.rhBoostPerPct * (clamp(rhPct, 30, 100) - w.rhBaselinePct);
  const elevTerm = w.elevationBoostPerKm * (elevationM / 1000 - w.elevationBaselineKm);
  const ratePenalty = w.precipRatePenaltyPerMm * Math.max(0, precipMm - 2.0);

  const rawSlr =
    w.intercept +
    dendriticTerm +
    coldTerm -
    coldColumnPenalty -
    warmNosePenalty -
    windPenalty -
    depressionPenalty +
    rhTerm +
    elevTerm -
    ratePenalty;
  const phaseAdjusted = rawSlr * (0.45 + 0.55 * snowFraction);
  return roundTo(clamp(phaseAdjusted, w.minSlr, w.maxSlr), 1);
}

export function classifySnowQuality(params: {
  tempC: number;
  windKph: number;
  slr: number;
  snowCm: number;
  precipMm: number;
  snowFraction: number;
}): SnowQuality {
  if (params.snowCm < 0.15 && params.precipMm < 0.25) {
    return "dry";
  }
  if (params.snowFraction > 0.05 && params.snowFraction < 0.65) {
    return "mixed_rain_snow";
  }
  if (params.snowFraction <= 0.05 && params.precipMm >= 0.25) {
    return "mixed_rain_snow";
  }
  if (params.windKph >= 45 && params.snowCm >= 0.3) {
    return "wind_affected";
  }
  if (params.slr >= 13.8 && params.tempC <= -6.5 && params.windKph < 35) {
    return "blower";
  }
  if (params.slr >= 11.0 && params.tempC <= -2.0) {
    return "dry_powder";
  }
  if (params.slr >= 8.2 && params.tempC <= 0.2) {
    return "packed_powder";
  }
  return "wet_heavy";
}

export interface PowderScoreParams {
  snow24hCm: number;
  snowOvernightCm: number;
  slr: number;
  windKph: number;
  tempC: number;
  snowQuality: SnowQuality;
}

const MAX_SNOWFALL_POINTS = 6.2;
const MAX_OVERNIGHT_POINTS = 1.5;
const MAX_DENSITY_POINTS = 2.3;
const MAX_QUALITY_POINTS = 0.6;

const QUALITY_POINTS: Record<SnowQuality, number> = {
  blower: MAX_QUALITY_POINTS,
  dry_powder: 0.3,
  packed_powder: 0,
  wind_affected: 0,
  dry: 0,
  wet_heavy: -0.8,
  mixed_rain_snow: -1.8,
};

function powderScoreParts(params: PowderScoreParams) {
  const snow24hCm = finiteOr(params.snow24hCm, 0);
  const snowOvernightCm = Math.max(0, finiteOr(params.snowOvernightCm, 0));
  const slr = finiteOr(params.slr, 7.0);
  const windKph = Math.max(0, finiteOr(params.windKph, 0));
  return {
    snowfall: clamp((snow24hCm / 25) * 6.0, 0, MAX_SNOWFALL_POINTS),
    overnight: clamp((snowOvernightCm / 15) * 1.4, 0, MAX_OVERNIGHT_POINTS),
    density: clamp(((slr - 7.0) / 8.5) * 2.2, 0, MAX_DENSITY_POINTS),
    quality: QUALITY_POINTS[params.snowQuality] ?? 0,
    wind: windKph > 40 ? -clamp((windKph - 40) * 0.06, 0, 2.2) : 0,
  };
}

export function computePowderScore(params: PowderScoreParams): number {
  const snow24hCm = finiteOr(params.snow24hCm, 0);
  if (snow24hCm < 1.0) {
    return roundTo(clamp(snow24hCm * 1.5, 0, 2.0), 1);
  }
  const p = powderScoreParts(params);
  return roundTo(
    clamp(p.snowfall + p.overnight + p.density + p.quality + p.wind, 0, 10),
    1,
  );
}

/**
 * Plain reason for a powder score. Uses the same parts as `computePowderScore`, so the reason can
 * never disagree with the number.
 */
export function explainPowderScore(
  params: PowderScoreParams & { snow24hP90Cm?: number },
): PowderScoreBreakdown {
  const snow24hCm = finiteOr(params.snow24hCm, 0);
  const upside =
    finiteOr(params.snow24hP90Cm ?? 0, 0) >= Math.max(15, snow24hCm * 2)
      ? " Forecasts disagree, and much more snow is possible."
      : "";
  if (snow24hCm < 1.0) {
    return {
      summary: `Little or no new snow expected in the next 24 hours.${upside}`,
      factors: [
        {
          key: "snowfall",
          label: "New snow",
          points: computePowderScore(params),
          maxPoints: MAX_SNOWFALL_POINTS,
        },
      ],
    };
  }

  const p = powderScoreParts(params);
  const factor = (
    key: PowderScoreFactor["key"],
    label: string,
    points: number,
    maxPoints: number,
  ): PowderScoreFactor => ({ key, label, points: roundTo(points, 1), maxPoints });
  const factors = [
    factor("snowfall", "New snow", p.snowfall, MAX_SNOWFALL_POINTS),
    factor("overnight", "Overnight snow", p.overnight, MAX_OVERNIGHT_POINTS),
    factor("density", "Light, dry snow", p.density, MAX_DENSITY_POINTS),
    factor("quality", "Snow quality", p.quality, MAX_QUALITY_POINTS),
    factor("wind", "Wind", p.wind, 0),
  ];

  const reasons: Array<{ lost: number; text: string }> = [];
  const snowfallLost = MAX_SNOWFALL_POINTS - p.snowfall;
  if (snowfallLost >= 1) {
    const text =
      snow24hCm < 5
        ? "only light snow expected"
        : snow24hCm < 15
          ? "only moderate snow expected"
          : "a solid but not huge snowfall expected";
    reasons.push({ lost: snowfallLost, text });
  }
  if (params.snowQuality === "mixed_rain_snow") {
    reasons.push({ lost: 1.8, text: "rain mixing in" });
  } else if (p.density < 1.1) {
    reasons.push({
      lost: MAX_DENSITY_POINTS - p.density - Math.min(0, p.quality),
      text: "dense, heavy snow",
    });
  }
  if (p.wind <= -0.5) reasons.push({ lost: -p.wind, text: "strong wind" });
  reasons.sort((a, b) => b.lost - a.lost);

  const summary =
    reasons.length === 0
      ? "Plenty of new snow in the next 24 hours, with little holding it back."
      : `Next 24 hours: held back by ${reasons
          .slice(0, 2)
          .map((r) => r.text)
          .join(" and ")}.`;
  return { summary: summary + upside, factors };
}

export function computeWindHoldRisk(
  summitWindKph: number,
  summitGustKph: number,
): "low" | "moderate" | "high" {
  if (summitWindKph >= 58 || summitGustKph >= 82) return "high";
  if (summitWindKph >= 38 || summitGustKph >= 58) return "moderate";
  return "low";
}

/**
 * How far hand-measured daily snowfall lands from a day-ahead forecast total, fitted on
 * 106,150 station-days at 727 US stations (Jan-Apr 2024 and winter 2024-25, see
 * `apps/engine/experiments/forecast-accuracy/README.md`). The weather models agree with each
 * other far more often than they agree with the snow stake, so a range built from their
 * spread held the measured total on only 4 days in 10.
 */
const MEASURED_SCATTER_HIGH_CM_PER_SQRT_CM = 2.4;
const MEASURED_SCATTER_LOW_SHARE = 0.3;
const MEASURED_SCATTER_LOW_START_CM = 4;
const MEASURED_SCATTER_LOW_FULL_CM = 16;

/**
 * Widens a snowfall range until it is as wide as measured snowfall has scattered around
 * forecasts of that size. It never narrows a range and never moves the middle.
 */
export function widenSnowRangeToMeasuredScatter(range: SnowRange): SnowRange {
  const p50Cm = Number.isFinite(range.p50Cm) ? Math.max(0, range.p50Cm) : 0;
  if (p50Cm <= 0.05) return range;
  const lowShare =
    clamp(
      (p50Cm - MEASURED_SCATTER_LOW_START_CM) /
        (MEASURED_SCATTER_LOW_FULL_CM - MEASURED_SCATTER_LOW_START_CM),
      0,
      1,
    ) * MEASURED_SCATTER_LOW_SHARE;
  const lowCm = p50Cm * lowShare;
  const highCm = p50Cm + MEASURED_SCATTER_HIGH_CM_PER_SQRT_CM * Math.sqrt(p50Cm);
  return {
    p10Cm: roundTo(Math.min(finiteOr(range.p10Cm, lowCm), lowCm), 1),
    p50Cm: range.p50Cm,
    p90Cm: roundTo(Math.max(finiteOr(range.p90Cm, highCm), highCm), 1),
  };
}

export function calibrateSnowRange(
  p50Cm: number,
  spreadCm: number,
  horizonHours: number,
): SnowRange {
  const safeP50 = Number.isFinite(p50Cm) ? roundTo(Math.max(0, p50Cm), 1) : 0;
  if (safeP50 <= 0.05) {
    return { p10Cm: 0, p50Cm: 0, p90Cm: 0 };
  }
  spreadCm = Math.max(0, finiteOr(spreadCm, 0));
  horizonHours = finiteOr(horizonHours, 24);
  const horizonRelFloor = horizonHours <= 24 ? 0.22 : horizonHours <= 48 ? 0.26 : 0.3;
  const halfWidth = Math.max(spreadCm * 1.28, safeP50 * horizonRelFloor);
  const p10 = roundTo(Math.max(0, safeP50 - halfWidth * 0.85), 1);
  const p90 = roundTo(Math.max(safeP50, safeP50 + halfWidth * 1.1), 1);
  return {
    p10Cm: Math.min(p10, safeP50),
    p50Cm: safeP50,
    p90Cm: p90,
  };
}

const ISO_HOUR_RE = /T(\d{1,2}):/;

function parseHourFromIso(time: string): number {
  if (time.length >= 14 && time.charCodeAt(10) === 84 && time.charCodeAt(13) === 58) {
    const d1 = time.charCodeAt(11) - 48;
    const d2 = time.charCodeAt(12) - 48;
    if (d1 >= 0 && d1 <= 9 && d2 >= 0 && d2 <= 9) {
      const hour = d1 * 10 + d2;
      return hour >= 0 && hour <= 23 ? hour : 12;
    }
  }
  const match = ISO_HOUR_RE.exec(time);
  if (!match) return 12;
  const hour = Number(match[1]);
  return hour >= 0 && hour <= 23 ? hour : 12;
}

function formatHourRange(startHour: number, endHour: number): string {
  const pad = (h: number) => String(clamp(h, 0, 23)).padStart(2, "0");
  return `${pad(startHour)}:00–${pad(endHour)}:00`;
}

export function computeSummerMetrics(rawHourly24: HourlyPoint[]): SummerMetrics {
  // Single-pass scan sanitizing non-finite samples without cloning HourlyPoint objects.
  const len = rawHourly24.length;
  let precipSum = 0;
  let maxGust = 0;
  let tempSum = 0;
  let maxPrecipHourMm = 0;
  let totalSnow24hCm = 0;
  let maxAfternoonPrecipMm = 0;
  let maxAfternoonProbPct = 0;
  let maxAfternoonCloudPct = 0;
  let minConvectiveHour = 24;
  let maxConvectiveHour = -1;

  for (let i = 0; i < len; i++) {
    const pt = rawHourly24[i]!;
    const precipMm = Math.max(0, finiteOr(pt.precipMm, 0));
    const windGustKph = Math.max(0, finiteOr(pt.windGustKph, 0));
    const tempC = finiteOr(pt.tempC, 10);
    const snowfallCm = Math.max(0, finiteOr(pt.snowfallCm, 0));
    const precipProbPct = clamp(finiteOr(pt.precipProbPct, 0), 0, 100);
    const cloudCoverPct = clamp(finiteOr(pt.cloudCoverPct, 0), 0, 100);

    precipSum += precipMm;
    if (windGustKph > maxGust) maxGust = windGustKph;
    tempSum += tempC;
    if (precipMm > maxPrecipHourMm) maxPrecipHourMm = precipMm;
    totalSnow24hCm += snowfallCm;

    const h = parseHourFromIso(pt.time);
    if (h >= 11 && h <= 18) {
      if (precipMm > maxAfternoonPrecipMm) maxAfternoonPrecipMm = precipMm;
      if (precipProbPct > maxAfternoonProbPct) maxAfternoonProbPct = precipProbPct;
      if (cloudCoverPct > maxAfternoonCloudPct) maxAfternoonCloudPct = cloudCoverPct;
      if (precipMm >= 0.3 || precipProbPct >= 45) {
        if (h < minConvectiveHour) minConvectiveHour = h;
        if (h > maxConvectiveHour) maxConvectiveHour = h;
      }
    }
  }

  const precip24hMm = roundTo(precipSum, 1);
  const peakGust24hKph = roundTo(maxGust, 1);
  const avgTemp24h = len > 0 ? tempSum / len : 10;

  let lightningRisk: LightningRisk = "low";
  if (
    (maxAfternoonPrecipMm >= 2.5 && maxAfternoonProbPct >= 60) ||
    maxPrecipHourMm >= 5 ||
    (precip24hMm >= 15 && peakGust24hKph >= 50)
  ) {
    lightningRisk = "high";
  } else if (
    (maxAfternoonPrecipMm >= 0.5 && maxAfternoonProbPct >= 40) ||
    precip24hMm >= 6 ||
    (maxAfternoonCloudPct >= 75 && maxAfternoonProbPct >= 45)
  ) {
    lightningRisk = "moderate";
  }

  let convectiveWindow = "Clear / Low afternoon risk";
  if (lightningRisk !== "low") {
    if (maxConvectiveHour >= 0) {
      convectiveWindow = formatHourRange(minConvectiveHour, Math.min(23, maxConvectiveHour + 1));
    } else {
      convectiveWindow = "13:00–17:00";
    }
  }

  let trailCondition: TrailCondition = "Dry Alpine";
  if (lightningRisk === "high" || peakGust24hKph >= 65 || precip24hMm >= 18) {
    trailCondition = "Stormy";
  } else if (totalSnow24hCm >= 2 || avgTemp24h <= 1.5) {
    trailCondition = "High-Alpine Snowpack";
  } else if (precip24hMm >= 3 || maxPrecipHourMm >= 1.2) {
    trailCondition = "Wet / Muddy";
  }

  const precipPenalty = Math.min(4.5, precip24hMm * 0.25);
  const gustPenalty = Math.min(3.0, Math.max(0, (peakGust24hKph - 30) * 0.08));
  const lightningPenalty =
    lightningRisk === "high" ? 2.5 : lightningRisk === "moderate" ? 1.0 : 0;
  const coldPenalty =
    (avgTemp24h < 2 ? Math.min(2.0, (2 - avgTemp24h) * 0.25) : 0) +
    (totalSnow24hCm > 1 ? Math.min(1.5, totalSnow24hCm * 0.2) : 0);
  const heatPenalty = avgTemp24h > 24 ? Math.min(1.5, (avgTemp24h - 24) * 0.2) : 0;

  const trailScore = roundTo(
    clamp(10 - precipPenalty - gustPenalty - lightningPenalty - coldPenalty - heatPenalty, 0, 10),
    1,
  );

  return {
    trailScore,
    lightningRisk,
    convectiveWindow,
    trailCondition,
    precip24hMm,
    peakGust24hKph,
  };
}
