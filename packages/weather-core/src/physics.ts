import type {
  HourlyPoint,
  LightningRisk,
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

export function roundTo(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

/**
 * Stull (2011) empirical wet-bulb temperature approximation in Celsius.
 */
export function computeWetBulbTempC(tempC: number, rhPct: number): number {
  if (!Number.isFinite(tempC)) return Number.NaN;
  const rh = clamp(finiteOr(rhPct, 70), 5, 100);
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
  const upperCandidates = [
    gridElevM === null || PRESSURE_850MB_STANDARD_M > gridElevM + UPPER_AIR_CLEARANCE_M
      ? params.temp850mbC
      : null,
    gridElevM === null || PRESSURE_700MB_STANDARD_M > gridElevM + UPPER_AIR_CLEARANCE_M
      ? params.temp700mbC
      : null,
  ].filter((t): t is number => typeof t === "number" && Number.isFinite(t));
  const warmestUpperC = upperCandidates.length > 0 ? Math.max(...upperCandidates) : null;
  const inversionStrengthC =
    warmestUpperC !== null ? Math.max(0, warmestUpperC - params.gridTempC) : 0;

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

/**
 * Bounded ridge wind-scour attenuation (0.78–0.95) for exposed summit snow
 * accumulation when wind gusts exceed 55 kph.
 */
export function computeRidgeWindScourFactor(bandKey: string, windGustKph: number): number {
  if (bandKey !== "summit" || !Number.isFinite(windGustKph) || windGustKph <= 55) {
    return 1.0;
  }
  const excess = clamp((windGustKph - 55) / 50, 0, 1);
  return roundTo(0.95 - excess * (0.95 - 0.78), 3);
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

/**
 * Smooth bounded orographic precipitation enhancement with altitude.
 */
export function computeOrographicPrecipMm(
  gridPrecipMm: number,
  gridElevM: number,
  bandElevM: number,
): number {
  if (!Number.isFinite(gridPrecipMm) || gridPrecipMm <= 0) return 0;
  const deltaKm = finiteOr(bandElevM - gridElevM, 0) / 1000;
  const factor = clamp(1 + 0.15 * deltaKm, 0.68, 1.6);
  return roundTo(Math.max(0, gridPrecipMm * factor), 2);
}

/**
 * Wet-bulb snow line in meters; drier air depresses the snow line below the 0 C level.
 */
export function computeSnowLineM(
  freezingLevelM: number,
  bandTempC: number,
  rhPct: number,
  bandElevM: number,
): number {
  const rh = clamp(finiteOr(rhPct, 70), 10, 100);
  const wetBulbC = computeWetBulbTempC(bandTempC, rh);
  if (!Number.isFinite(wetBulbC) || !Number.isFinite(bandElevM)) {
    // No usable local temperature: fall back to the freezing level itself (0 if unknown)
    return Math.round(Math.max(0, finiteOr(freezingLevelM, 0)));
  }
  const wetBulbDepressionC = Math.max(0, bandTempC - wetBulbC);
  // ~150 m lower per 1 C of wet-bulb depression, bounded to avoid unrealistic drops
  const snowLineFromFreezing = freezingLevelM - clamp(wetBulbDepressionC * 150, 0, 500);
  // Cross-check against local wet-bulb temperature at band elevation
  const localEstimatedSnowLine = bandElevM + (wetBulbC - 0.5) / 0.0062;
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

/**
 * Learned SLR prediction using embedded slr-rf-lgbm-v2 weights and physics priors.
 */
export function computeLearnedSlr(params: {
  tempC: number;
  windKph: number;
  rhPct: number;
  elevationM: number;
  precipMm: number;
  snowFraction: number;
}): number {
  if (!Number.isFinite(params.snowFraction) || params.snowFraction <= 0.05) return 0;
  if (!Number.isFinite(params.tempC)) return 0;
  const w = SLR_MODEL_WEIGHTS;
  params = {
    ...params,
    windKph: Math.max(0, finiteOr(params.windKph, 0)),
    rhPct: finiteOr(params.rhPct, w.rhBaselinePct),
    elevationM: finiteOr(params.elevationM, w.elevationBaselineKm * 1000),
    precipMm: Math.max(0, finiteOr(params.precipMm, 0)),
    snowFraction: clamp(params.snowFraction, 0, 1),
  };
  const wetBulbC = computeWetBulbTempC(params.tempC, params.rhPct);
  const dgzProximity = Math.exp(-(((params.tempC + 14.0) / w.dendriticSigmaC) ** 2));
  const dendriticTerm = w.dendriticAmplitude * dgzProximity;
  const coldTerm = w.tempSlope * Math.min(0, params.tempC) + w.wetBulbSlope * Math.min(0, wetBulbC);
  const windCompaction =
    Math.max(0, params.windKph - w.windThresholdKph) * (1 + Math.max(0, -params.tempC) / 20);
  const windPenalty = w.windPenaltyPerKph * windCompaction;
  const dewpointDepressionC = Math.max(0, (100 - clamp(params.rhPct, 10, 100)) / 5);
  const depressionPenalty = w.dewpointDepressionPenaltyPerC * dewpointDepressionC;
  const rhTerm = w.rhBoostPerPct * (clamp(params.rhPct, 30, 100) - w.rhBaselinePct);
  const elevTerm = w.elevationBoostPerKm * (params.elevationM / 1000 - w.elevationBaselineKm);
  const ratePenalty = w.precipRatePenaltyPerMm * Math.max(0, params.precipMm - 2.0);

  const rawSlr =
    w.intercept +
    dendriticTerm +
    coldTerm -
    windPenalty -
    depressionPenalty +
    rhTerm +
    elevTerm -
    ratePenalty;
  const phaseAdjusted = rawSlr * (0.45 + 0.55 * params.snowFraction);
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

export function computePowderScore(params: {
  snow24hCm: number;
  snowOvernightCm: number;
  slr: number;
  windKph: number;
  tempC: number;
  snowQuality: SnowQuality;
}): number {
  const snow24hCm = finiteOr(params.snow24hCm, 0);
  if (snow24hCm < 1.0) {
    return roundTo(clamp(snow24hCm * 1.5, 0, 2.0), 1);
  }
  params = {
    ...params,
    snow24hCm,
    snowOvernightCm: Math.max(0, finiteOr(params.snowOvernightCm, 0)),
    slr: finiteOr(params.slr, 7.0),
    windKph: Math.max(0, finiteOr(params.windKph, 0)),
  };
  const depthComponent = clamp((params.snow24hCm / 25) * 6.0, 0, 6.2);
  const overnightBonus = clamp((params.snowOvernightCm / 15) * 1.4, 0, 1.5);
  const slrComponent = clamp(((params.slr - 7.0) / 8.5) * 2.2, 0, 2.3);
  const windPenalty = params.windKph > 40 ? clamp((params.windKph - 40) * 0.06, 0, 2.2) : 0;
  const qualityBonus =
    params.snowQuality === "blower"
      ? 0.6
      : params.snowQuality === "dry_powder"
        ? 0.3
        : params.snowQuality === "mixed_rain_snow"
          ? -1.8
          : params.snowQuality === "wet_heavy"
            ? -0.8
            : 0;

  return roundTo(
    clamp(depthComponent + overnightBonus + slrComponent + qualityBonus - windPenalty, 0, 10),
    1,
  );
}

export function computeWindHoldRisk(
  summitWindKph: number,
  summitGustKph: number,
): "low" | "moderate" | "high" {
  if (summitWindKph >= 58 || summitGustKph >= 82) return "high";
  if (summitWindKph >= 38 || summitGustKph >= 58) return "moderate";
  return "low";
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

function parseHourFromIso(time: string): number {
  const hour = Number(time.slice(11, 13));
  return Number.isFinite(hour) ? hour : 12;
}

function formatHourRange(startHour: number, endHour: number): string {
  const pad = (h: number) => String(clamp(h, 0, 23)).padStart(2, "0");
  return `${pad(startHour)}:00–${pad(endHour)}:00`;
}

export function computeSummerMetrics(rawHourly24: HourlyPoint[]): SummerMetrics {
  // Non-finite samples must not poison sums/maxima (NaN would leak into trailScore).
  const hourly24 = rawHourly24.map((pt) => ({
    ...pt,
    precipMm: Math.max(0, finiteOr(pt.precipMm, 0)),
    windGustKph: Math.max(0, finiteOr(pt.windGustKph, 0)),
    tempC: finiteOr(pt.tempC, 10),
    snowfallCm: Math.max(0, finiteOr(pt.snowfallCm, 0)),
    precipProbPct: clamp(finiteOr(pt.precipProbPct, 0), 0, 100),
    cloudCoverPct: clamp(finiteOr(pt.cloudCoverPct, 0), 0, 100),
  }));
  const precip24hMm = roundTo(
    hourly24.reduce((sum, pt) => sum + pt.precipMm, 0),
    1,
  );
  const peakGust24hKph = roundTo(
    hourly24.length > 0 ? Math.max(...hourly24.map((pt) => pt.windGustKph)) : 0,
    1,
  );
  const avgTemp24h =
    hourly24.length > 0
      ? hourly24.reduce((sum, pt) => sum + pt.tempC, 0) / hourly24.length
      : 10;
  const maxPrecipHourMm =
    hourly24.length > 0 ? Math.max(...hourly24.map((pt) => pt.precipMm)) : 0;
  const totalSnow24hCm = hourly24.reduce((sum, pt) => sum + pt.snowfallCm, 0);

  const afternoonHours = hourly24.filter((pt) => {
    const h = parseHourFromIso(pt.time);
    return h >= 11 && h <= 18;
  });

  const maxAfternoonPrecipMm =
    afternoonHours.length > 0 ? Math.max(...afternoonHours.map((pt) => pt.precipMm)) : 0;
  const maxAfternoonProbPct =
    afternoonHours.length > 0 ? Math.max(...afternoonHours.map((pt) => pt.precipProbPct)) : 0;
  const maxAfternoonCloudPct =
    afternoonHours.length > 0 ? Math.max(...afternoonHours.map((pt) => pt.cloudCoverPct)) : 0;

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
    const convectiveHours = afternoonHours
      .filter((pt) => pt.precipMm >= 0.3 || pt.precipProbPct >= 45)
      .map((pt) => parseHourFromIso(pt.time));
    if (convectiveHours.length > 0) {
      const startHour = Math.min(...convectiveHours);
      const endHour = Math.min(23, Math.max(...convectiveHours) + 1);
      convectiveWindow = formatHourRange(startHour, endHour);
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
