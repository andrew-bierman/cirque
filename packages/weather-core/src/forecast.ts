import {
  type BandForecast,
  type CompareResortItem,
  CompareResortItemSchema,
  type DailySummary,
  type ElevationBand,
  type ElevationBandKey,
  type ForecastResponse,
  ForecastResponseSchema,
  type HourlyHighlights,
  type HourlyPoint,
  type ModelBreakdown,
  type Resort,
  type StormBriefing,
} from "@cirque/contracts";
import pkg from "../package.json" with { type: "json" };
import {
  type OnlineCalibrationProfile,
  applyCalibratedSnowRange,
  resolveCalibratedHorizonModelWeights,
} from "./calibration";
import {
  type CirqueEdgeModelWeights,
  type ObjectBucketLike,
  type RegionalEdgeModels,
  evaluateCirqueEdgeModel,
  loadEdgeModelsForCountry,
} from "./edge-ml";
import type { FetcherLike } from "./fetch-types";

export interface OpenMeteoModelSpec {
  openMeteoId: string;
  modelId: string;
  displayName: string;
  provider: string;
  resolutionKm: number;
  baseWeight: number;
}

export interface ForecastEnvConfig {
  ENGINE_VERSION?: string;
  ML_MODEL_VERSION?: string;
  FORECAST_BUCKET?: ObjectBucketLike;
}

export type ForecastUnavailableReason =
  | "upstream_status"
  | "upstream_unreachable"
  | "invalid_payload"
  | "no_model_data"
  /** The models failed moments ago, so they were not asked again. */
  | "recent_failure";

/**
 * Thrown when no weather model output could be read. Callers may serve an earlier real
 * forecast or answer "unavailable"; they must never substitute made-up weather.
 */
export class ForecastUnavailableError extends Error {
  readonly resortSlug: string;
  readonly reason: ForecastUnavailableReason;

  constructor(resortSlug: string, reason: ForecastUnavailableReason, options?: ErrorOptions) {
    super(`No weather model output for ${resortSlug} (${reason})`, options);
    this.name = "ForecastUnavailableError";
    this.resortSlug = resortSlug;
    this.reason = reason;
  }
}

function resolveEngineVersion(env?: ForecastEnvConfig): string {
  return env?.ENGINE_VERSION ?? pkg.version;
}
import {
  SLR_MODEL_WEIGHTS,
  calibrateSnowRange,
  clamp,
  classifySnowQuality,
  computeApparentTempC,
  computeBandWindKph,
  computeEffectiveLapseRateCPerKm,
  computeLapseAdjustedTempC,
  computeLearnedSlr,
  computeOrographicPrecipMm,
  computePowderScore,
  computeRidgeWindScourFactor,
  computeSnowFraction,
  computeSnowLineM,
  computeSummerMetrics,
  computeWetBulbTempC,
  computeWindHoldRisk,
  roundTo,
} from "./physics";
import { hasSnotelStation } from "./snotel";

const OPEN_METEO_URL = "https://api.open-meteo.com/v1/forecast";
const OPEN_METEO_TIMEOUT_MS = 6000;
const OPEN_METEO_RETRY_DELAYS_MS = [250, 750] as const;
const MAX_RETRY_AFTER_MS = 2000;
const RETRYABLE_UPSTREAM_STATUSES = new Set([429]);

function parseRetryAfterMs(headerValue: string | null, maxMs: number): number | null {
  if (!headerValue) return null;
  const seconds = Number(headerValue.trim());
  if (!Number.isFinite(seconds) || seconds < 0) return null;
  return Math.min(Math.round(seconds * 1000), maxMs);
}

/**
 * Fetches an Open-Meteo URL and retries transient rate-limit/gateway responses with bounded backoff.
 */
async function fetchOpenMeteoWithRetry(
  fetchFn: FetcherLike,
  url: string,
  retryDelaysMs: readonly number[] = OPEN_METEO_RETRY_DELAYS_MS,
): Promise<Response> {
  for (let attempt = 0; attempt <= retryDelaysMs.length; attempt += 1) {
    const response = await fetchFn(url, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(OPEN_METEO_TIMEOUT_MS),
    });
    if (response.ok || !RETRYABLE_UPSTREAM_STATUSES.has(response.status) || attempt === retryDelaysMs.length) {
      return response;
    }
    const retryAfterMs = parseRetryAfterMs(response.headers.get("retry-after"), MAX_RETRY_AFTER_MS);
    await response.body?.cancel().catch(() => {});
    const delayMs = retryAfterMs ?? retryDelaysMs[attempt] ?? 250;
    await new Promise((resolve) => setTimeout(resolve, delayMs));
  }
  throw new Error("Unreachable retry loop termination");
}

export const EUROPEAN_COUNTRIES = new Set(["FR", "CH", "AT", "IT", "NO", "SE", "DE", "AD", "ES"]);

export const MODEL_SPECS: OpenMeteoModelSpec[] = [
  {
    openMeteoId: "ecmwf_ifs025",
    modelId: "ecmwf_ifs",
    displayName: "ECMWF IFS",
    provider: "ECMWF",
    resolutionKm: 9.0,
    baseWeight: 0.25,
  },
  {
    openMeteoId: "ncep_hrrr_conus",
    modelId: "noaa_hrrr",
    displayName: "NOAA HRRR",
    provider: "NOAA",
    resolutionKm: 3.0,
    baseWeight: 0.29,
  },
  {
    openMeteoId: "ncep_nbm_conus",
    modelId: "noaa_nbm",
    displayName: "NOAA NBM",
    provider: "NOAA",
    resolutionKm: 2.5,
    baseWeight: 0.28,
  },
  {
    openMeteoId: "gem_seamless",
    modelId: "msc_gem",
    displayName: "GEM Regional",
    provider: "MSC",
    resolutionKm: 2.5,
    baseWeight: 0.28,
  },
  {
    openMeteoId: "meteofrance_seamless",
    modelId: "meteofrance_arome",
    displayName: "Météo-France AROME/ARPEGE",
    provider: "Météo-France",
    resolutionKm: 2.5,
    baseWeight: 0.28,
  },
  {
    openMeteoId: "jma_seamless",
    modelId: "jma_msm",
    displayName: "JMA GSM/MSM",
    provider: "JMA",
    resolutionKm: 5.0,
    baseWeight: 0.28,
  },
  {
    openMeteoId: "icon_seamless",
    modelId: "dwd_icon",
    displayName: "DWD ICON",
    provider: "DWD",
    resolutionKm: 7.0,
    baseWeight: 0.25,
  },
  {
    openMeteoId: "gfs_seamless",
    modelId: "noaa_gfs",
    displayName: "NOAA GFS",
    provider: "NOAA",
    resolutionKm: 13.0,
    baseWeight: 0.21,
  },
];

const MODEL_SPECS_BY_ID = new Map(MODEL_SPECS.map((m) => [m.openMeteoId, m]));

function resolveModelWeightForHorizon(
  weightsByBucket: Record<"short" | "mid" | "extended", Map<string, number>>,
  modelId: string,
  fallbackWeight: number,
  horizonHours: number,
): number {
  const bucket = horizonHours <= 24 ? "short" : horizonHours <= 48 ? "mid" : "extended";
  return weightsByBucket[bucket].get(modelId) ?? fallbackWeight;
}

function buildHorizonWeightMaps(
  models: readonly RawModelSeries[],
  calibration?: OnlineCalibrationProfile,
): Record<"short" | "mid" | "extended", Map<string, number>> {
  const descriptors = models.map((m) => ({
    modelId: m.spec.modelId,
    baseWeight: m.spec.baseWeight,
  }));
  return {
    short: resolveCalibratedHorizonModelWeights(descriptors, 24, calibration),
    mid: resolveCalibratedHorizonModelWeights(descriptors, 48, calibration),
    extended: resolveCalibratedHorizonModelWeights(descriptors, 72, calibration),
  };
}

interface OpenMeteoPayload {
  elevation?: number;
  utc_offset_seconds?: number;
  timezone?: string;
  hourly?: Record<string, Array<number | null> | string[] | undefined>;
}

export interface RawModelSeries {
  spec: OpenMeteoModelSpec;
  tempC: Array<number | null>;
  rhPct: Array<number | null>;
  precipMm: Array<number | null>;
  precipProbPct: Array<number | null>;
  cloudCoverPct: Array<number | null>;
  visibilityM: Array<number | null>;
  windKph: Array<number | null>;
  windGustKph: Array<number | null>;
  windDirDeg: Array<number | null>;
  freezingLevelM: Array<number | null>;
  temp850mbC?: Array<number | null>;
  temp700mbC?: Array<number | null>;
}

interface BandHourModelOutput {
  snowfallCm: number;
  precipMm: number;
  tempC: number;
  rhPct: number;
  apparentTempC: number;
  slr: number;
  windKph: number;
  windGustKph: number;
  windDirDeg: number;
  freezingLevelM: number;
  snowLineM: number;
  precipProbPct: number;
  cloudCoverPct: number;
  visibilityM: number;
  snowFraction: number;
  isInversion: boolean;
  scourFactor: number;
  /** False when the model reported no precipitation value for this hour (missing, not dry). */
  hasPrecip: boolean;
  temp700mbC: number | null;
}

function isWithinConus(lat: number, lon: number): boolean {
  return lat >= 24 && lat <= 50 && lon >= -125 && lon <= -66;
}

function resolveModelIdsForResort(resort: Resort): string[] {
  const country = resort.country.toUpperCase();
  if (country === "US" && isWithinConus(resort.latitude, resort.longitude)) {
    return ["ecmwf_ifs025", "ncep_hrrr_conus", "ncep_nbm_conus", "gfs_seamless"];
  }
  if (country === "CA") {
    return ["ecmwf_ifs025", "gem_seamless", "gfs_seamless", "icon_seamless"];
  }
  if (EUROPEAN_COUNTRIES.has(country)) {
    return ["ecmwf_ifs025", "icon_seamless", "meteofrance_seamless", "gfs_seamless"];
  }
  if (country === "JP") {
    return ["ecmwf_ifs025", "jma_seamless", "gfs_seamless", "icon_seamless"];
  }
  return ["ecmwf_ifs025", "icon_seamless", "gfs_seamless"];
}

export function selectModelsForResort(resort: Resort): OpenMeteoModelSpec[] {
  const modelIds = resolveModelIdsForResort(resort);
  const selected = modelIds
    .map((id) => MODEL_SPECS_BY_ID.get(id))
    .filter((spec): spec is OpenMeteoModelSpec => spec !== undefined);
  const total = selected.reduce((sum, m) => sum + m.baseWeight, 0);
  return selected.map((m) => ({
    ...m,
    baseWeight: m.baseWeight / total,
  }));
}

/**
 * Magnitude ceilings for raw samples, matching the edge model's serving ceilings. A
 * finite-but-absurd reading (1e308 is the largest double JSON can carry) is not a missing sample,
 * so the elevation, exposure, gust and snow-ratio factors downstream would scale it to Infinity
 * and the answer would fail its own schema. Samples beyond these ceilings are treated as missing,
 * exactly like a NaN.
 */
const MAX_SERIES_MAGNITUDE: Partial<Record<string, number>> = {
  temperature_2m: 150,
  temperature_850hPa: 150,
  temperature_700hPa: 150,
  precipitation: 10_000,
  wind_speed_10m: 1_000,
  wind_gusts_10m: 1_000,
};

function getNumericSeries(
  hourly: Record<string, Array<number | null> | string[] | undefined>,
  field: string,
  openMeteoId: string,
  length: number,
): Array<number | null> {
  const suffixed = hourly[`${field}_${openMeteoId}`];
  const series: unknown[] | undefined = Array.isArray(suffixed) ? suffixed : hourly[field];
  if (Array.isArray(series)) {
    const maxMagnitude = MAX_SERIES_MAGNITUDE[field];
    // Anything but a finite number in range (strings, 1e999 -> Infinity, 1e308) is a missing sample
    return series.map((v) =>
      typeof v === "number" &&
      Number.isFinite(v) &&
      (maxMagnitude === undefined || Math.abs(v) <= maxMagnitude)
        ? v
        : null,
    );
  }
  return new Array<number | null>(length).fill(null);
}

/** Hours of the first 24 that need a temperature and precipitation from at least one model. */
const MIN_FIRST_DAY_HOURS_WITH_DATA = 18;

function hasAnyFiniteValue(arr: Array<number | null>): boolean {
  return arr.some((v) => typeof v === "number" && Number.isFinite(v));
}

function weightedMeanAndStd(items: Array<{ value: number; weight: number }>): {
  mean: number;
  std: number;
} {
  if (items.length === 0) return { mean: 0, std: 0 };
  const weightSum = items.reduce((sum, item) => sum + item.weight, 0);
  if (weightSum <= 0) return { mean: 0, std: 0 };
  const mean = items.reduce((sum, item) => sum + item.value * item.weight, 0) / weightSum;
  const variance =
    items.reduce((sum, item) => sum + item.weight * (item.value - mean) ** 2, 0) / weightSum;
  return { mean, std: Math.sqrt(Math.max(0, variance)) };
}

export function weightedCircularMeanDeg(items: Array<{ value: number; weight: number }>): number {
  if (items.length === 0) return 0;
  let sinSum = 0;
  let cosSum = 0;
  let weightSum = 0;
  for (const item of items) {
    if (!Number.isFinite(item.value) || !Number.isFinite(item.weight) || item.weight <= 0) {
      continue;
    }
    const rad = (item.value * Math.PI) / 180;
    sinSum += Math.sin(rad) * item.weight;
    cosSum += Math.cos(rad) * item.weight;
    weightSum += item.weight;
  }
  if (weightSum <= 0) return 0;
  const meanSin = sinSum / weightSum;
  const meanCos = cosSum / weightSum;
  if (Math.hypot(meanSin, meanCos) < 1e-12) return 0;
  const deg = (Math.atan2(meanSin, meanCos) * 180) / Math.PI;
  return ((deg % 360) + 360) % 360;
}

function parseIsoHour(timeStr: string): number {
  const match = /T(\d{2}):/.exec(timeStr);
  return match ? Number(match[1]) : 12;
}

function isOvernightHour(hour: number): boolean {
  return hour < 8 || hour >= 18;
}

function formatDayName(dateStr: string): string {
  const dt = new Date(`${dateStr}T12:00:00Z`);
  if (Number.isNaN(dt.getTime())) return "Day";
  return dt.toLocaleDateString("en-US", { weekday: "short", timeZone: "UTC" });
}

function parseOpenMeteoTimestampMs(timeStr: string, utcOffsetSeconds: number): number {
  const hasExplicitZone = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(timeStr);
  if (hasExplicitZone) {
    return Date.parse(timeStr);
  }
  const wallClockUtcMs = Date.parse(`${timeStr}Z`);
  if (!Number.isFinite(wallClockUtcMs)) {
    return Number.NaN;
  }
  const offsetSeconds = Number.isFinite(utcOffsetSeconds) ? utcOffsetSeconds : 0;
  return wallClockUtcMs - offsetSeconds * 1000;
}

export function findAnchorHourIndex(times: string[], now: Date, utcOffsetSeconds = 0): number {
  const nowMs = now.getTime();
  const idx = times.findIndex((t) => {
    const parsed = parseOpenMeteoTimestampMs(t, utcOffsetSeconds);
    return Number.isFinite(parsed) && parsed >= nowMs - 30 * 60 * 1000;
  });
  if (idx <= 0) return 0;
  return times.length - idx >= 24 ? idx : 0;
}

function computeModelHourForBand(
  series: RawModelSeries,
  hourIdx: number,
  gridElevM: number,
  band: ElevationBand,
): BandHourModelOutput | null {
  const rawTemp = series.tempC[hourIdx];
  const rawPrecip = series.precipMm[hourIdx];
  if (rawTemp === null || !Number.isFinite(rawTemp)) return null;

  const rhPct = clamp(series.rhPct[hourIdx] ?? 78, 10, 100);
  const gridPrecip = Math.max(0, rawPrecip ?? 0);
  const gridWind = Math.max(0, series.windKph[hourIdx] ?? 15);
  const gridGust = Math.max(gridWind, series.windGustKph[hourIdx] ?? gridWind * 1.45);
  const windDirDeg = clamp(series.windDirDeg[hourIdx] ?? 290, 0, 360);
  const freezingLevelM =
    series.freezingLevelM[hourIdx] ?? Math.max(0, gridElevM + rawTemp / 0.0065);

  const temp850mbC = series.temp850mbC?.[hourIdx];
  const temp700mbC = series.temp700mbC?.[hourIdx];
  const { lapseRateCPerKm, isInversion } = computeEffectiveLapseRateCPerKm({
    gridTempC: rawTemp,
    rhPct,
    precipMm: gridPrecip,
    windKph: gridWind,
    temp850mbC,
    temp700mbC,
    gridElevM,
  });
  const tempC = computeLapseAdjustedTempC(rawTemp, gridElevM, band.elevationM, rhPct, gridPrecip, {
    windKph: gridWind,
    temp850mbC,
    temp700mbC,
    gridElevM,
  });
  const windKph = computeBandWindKph(
    gridWind,
    gridElevM,
    band.elevationM,
    band.aspectDeg,
    windDirDeg,
  );
  const gustRatio = gridWind > 0 ? gridGust / gridWind : 1.45;
  const windGustKph = roundTo(Math.max(windKph, windKph * clamp(gustRatio, 1.15, 2.1)), 1);
  const apparentTempC = computeApparentTempC(tempC, windKph, rhPct);
  const precipMm = computeOrographicPrecipMm(gridPrecip, gridElevM, band.elevationM, {
    windKph: gridWind,
    windDirDeg,
    aspectDeg: band.aspectDeg,
    slopeDeg: band.slopeDeg,
  });
  const wetBulbC = computeWetBulbTempC(tempC, rhPct);
  const snowFraction = computeSnowFraction(wetBulbC);
  const snowLineM = computeSnowLineM(freezingLevelM, tempC, rhPct, band.elevationM, {
    precipMm,
    lapseRateCPerKm,
  });
  const slr = computeLearnedSlr({
    tempC,
    windKph,
    rhPct,
    elevationM: band.elevationM,
    precipMm,
    snowFraction,
    temp700mbC,
  });
  // 1 mm SWE = 0.1 cm liquid depth * SLR -> snowfall cm, attenuated for ridge wind-scour
  const scourFactor = computeRidgeWindScourFactor(band.key, windGustKph, {
    tempC,
    windDirDeg,
    aspectDeg: band.aspectDeg,
  });
  const snowfallCm =
    precipMm > 0 && snowFraction > 0.05
      ? roundTo(precipMm * 0.1 * snowFraction * slr * scourFactor, 2)
      : 0;

  return {
    snowfallCm,
    precipMm,
    tempC,
    rhPct,
    apparentTempC,
    slr,
    windKph,
    windGustKph,
    windDirDeg: Math.round(windDirDeg),
    freezingLevelM: Math.round(freezingLevelM),
    snowLineM,
    precipProbPct: Math.round(
      clamp(series.precipProbPct[hourIdx] ?? (precipMm > 0.1 ? 80 : 15), 0, 100),
    ),
    cloudCoverPct: Math.round(
      clamp(series.cloudCoverPct[hourIdx] ?? (precipMm > 0.1 ? 90 : 35), 0, 100),
    ),
    visibilityM: Math.round(
      Math.max(150, series.visibilityM[hourIdx] ?? (snowfallCm > 1.0 ? 800 : 16000)),
    ),
    snowFraction,
    isInversion,
    scourFactor,
    hasPrecip: typeof rawPrecip === "number" && Number.isFinite(rawPrecip),
    temp700mbC: typeof temp700mbC === "number" && Number.isFinite(temp700mbC) ? temp700mbC : null,
  };
}

/** At or below this window precipitation, the headline uses the hourly physics total. */
export const SNOWFALL_PHYSICS_BLEND_START_MM = 2;
/** At or above this window precipitation, the headline uses the ML median unchanged. */
export const SNOWFALL_PHYSICS_BLEND_END_MM = 10;

/**
 * Weight of the ML median against the hourly physics total for a forecast window.
 * Dry and trace windows (< 2 mm) stay on hourly physics so the model cannot invent
 * snowfall when none is forecast; windows >= 10 mm keep the ML median unchanged.
 */
export function snowfallMlBlendWeight(precipMm: number): number {
  if (!Number.isFinite(precipMm) || precipMm <= SNOWFALL_PHYSICS_BLEND_START_MM) return 0;
  if (precipMm >= SNOWFALL_PHYSICS_BLEND_END_MM) return 1;
  return (
    (precipMm - SNOWFALL_PHYSICS_BLEND_START_MM) /
    (SNOWFALL_PHYSICS_BLEND_END_MM - SNOWFALL_PHYSICS_BLEND_START_MM)
  );
}

function evaluateMlWindow(params: {
  hourly: HourlyPoint[];
  hourlyRhPct: number[];
  hourlyTemp700mbC: Array<number | null>;
  /** Index into the raw model series for each `hourly` entry. */
  sourceHours: number[];
  models: RawModelSeries[];
  weightsByBucket: Record<"short" | "mid" | "extended", Map<string, number>>;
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
    sourceHours,
    models,
    weightsByBucket,
    gridElevM,
    band,
    startIdx,
    endIdx,
    horizonHours,
    weights,
  } = params;
  const slice = hourly.slice(startIdx, endIdx);
  if (slice.length === 0) {
    return { p10Cm: 0, p50Cm: 0, p90Cm: 0, slrP50: 0 };
  }

  let precipMm = 0;
  for (const pt of slice) {
    precipMm += pt.precipMm;
  }

  const windowHours = Math.max(1, endIdx - startIdx);
  const minCoverageHours = Math.ceil(windowHours * 0.85);
  const windowSourceHours = sourceHours.slice(startIdx, endIdx);
  const precipEntries: Array<{ value: number; weight: number; validHours: number }> = [];
  for (const m of models) {
    let sum = 0;
    let validHours = 0;
    for (const h of windowSourceHours) {
      const raw = m.precipMm[h];
      if (raw === null || raw === undefined || !Number.isFinite(raw)) continue;
      validHours += 1;
      const p = Math.max(0, raw);
      const gridWind = Math.max(0, m.windKph[h] ?? 15);
      const windDirDeg = clamp(m.windDirDeg[h] ?? 290, 0, 360);
      sum += computeOrographicPrecipMm(p, gridElevM, band.elevationM, {
        windKph: gridWind,
        windDirDeg,
        aspectDeg: band.aspectDeg,
        slopeDeg: band.slopeDeg,
      });
    }
    if (validHours > 0) {
      precipEntries.push({
        value: sum,
        weight: resolveModelWeightForHorizon(
          weightsByBucket,
          m.spec.modelId,
          m.spec.baseWeight,
          horizonHours,
        ),
        validHours,
      });
    }
  }
  const fullCoveragePrecips = precipEntries.filter((e) => e.validHours >= minCoverageHours);
  const modelPrecips = fullCoveragePrecips.length > 0 ? fullCoveragePrecips : precipEntries;
  const precipSpreadMm = weightedMeanAndStd(modelPrecips).std;

  // Compute phase partitioning hour-by-hour before aggregating so frontal rain-to-snow transitions
  // do not suffer Jensen's-inequality distortion from averaging warm rain and cold snow hours.
  let snowPrecipSum = 0;
  let snowFracMeanSum = 0;
  const hourlySnowFracs = new Array<number>(slice.length);
  for (let idx = 0; idx < slice.length; idx++) {
    const pt = slice[idx]!;
    const rh = clamp(hourlyRhPct[startIdx + idx] ?? 78, 10, 100);
    const sf = computeSnowFraction(computeWetBulbTempC(pt.tempC, rh));
    hourlySnowFracs[idx] = sf;
    snowPrecipSum += pt.precipMm * sf;
    snowFracMeanSum += sf;
  }

  const useSnowPrecipWeight = snowPrecipSum > 0;
  const usePrecipWeight = !useSnowPrecipWeight && precipMm > 0;
  let weightSum = 0;
  let tempSum = 0;
  let rhSum = 0;
  let windSum = 0;
  let temp700Sum = 0;
  let temp700WeightSum = 0;
  const windDirItems: Array<{ value: number; weight: number }> = [];

  for (let idx = 0; idx < slice.length; idx++) {
    const pt = slice[idx]!;
    const w = useSnowPrecipWeight
      ? pt.precipMm * hourlySnowFracs[idx]!
      : usePrecipWeight
        ? pt.precipMm
        : 1;
    weightSum += w;
    tempSum += pt.tempC * w;
    rhSum += (hourlyRhPct[startIdx + idx] ?? 78) * w;
    windSum += pt.windKph * w;
    const t700 = hourlyTemp700mbC[startIdx + idx];
    if (t700 !== null && t700 !== undefined && Number.isFinite(t700)) {
      temp700Sum += t700 * w;
      temp700WeightSum += w;
    }
    windDirItems.push({ value: pt.windDirDeg, weight: w });
  }

  const denom = weightSum > 0 ? weightSum : slice.length;
  const tempC = tempSum / denom;
  const temp700mbC = temp700WeightSum > 0 ? temp700Sum / temp700WeightSum : undefined;
  const rhPct = clamp(rhSum / denom, 10, 100);
  const windKph = Math.max(0, windSum / denom);
  const windDirDeg = weightedCircularMeanDeg(windDirItems);
  const snowFraction =
    precipMm > 0
      ? clamp(snowPrecipSum / precipMm, 0, 1)
      : clamp(snowFracMeanSum / slice.length, 0, 1);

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

  let physicsP10Cm = 0;
  let physicsP50Cm = 0;
  let physicsP90Cm = 0;
  for (const pt of slice) {
    physicsP10Cm += pt.snowP10Cm;
    physicsP50Cm += pt.snowfallCm;
    physicsP90Cm += pt.snowP90Cm;
  }

  const mlWeight = snowfallMlBlendWeight(precipMm);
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
      p10Cm: roundTo(mlOut.snowP10Cm, 1),
      p50Cm: roundTo(mlOut.snowP50Cm, 1),
      p90Cm: roundTo(mlOut.snowP90Cm, 1),
      slrP50: mlOut.slrP50,
    };
  }

  const lerpSnow = (physicsCm: number, mlCm: number) =>
    roundTo(physicsCm + (mlCm - physicsCm) * mlWeight, 1);
  const p50Cm = lerpSnow(physicsP50Cm, mlOut.snowP50Cm);
  return {
    p10Cm: roundTo(Math.min(p50Cm, lerpSnow(physicsP10Cm, mlOut.snowP10Cm)), 1),
    p50Cm,
    p90Cm: roundTo(Math.max(p50Cm, lerpSnow(physicsP90Cm, mlOut.snowP90Cm)), 1),
    slrP50: mlOut.slrP50,
  };
}

/**
 * Overnight share of a snow total. The ML total replaces the hourly sum, so the overnight hours are
 * scaled to it; otherwise "overnight" could exceed the total it is part of.
 */
function computeOvernightSnowCm(
  points: HourlyPoint[],
  mlTotalCm: number | undefined,
): number {
  const sumSnow = (pts: HourlyPoint[]) => roundTo(pts.reduce((sum, p) => sum + p.snowfallCm, 0), 1);
  const overnightCm = sumSnow(points.filter((p) => isOvernightHour(parseIsoHour(p.time))));
  if (mlTotalCm === undefined) return overnightCm;
  const totalCm = sumSnow(points);
  if (totalCm <= 0) return 0;
  return roundTo(Math.min(mlTotalCm, overnightCm * (mlTotalCm / totalCm)), 1);
}

function buildDailySummary(
  date: string,
  points: HourlyPoint[],
  modelAgreementPct: number,
  dayIndex: number,
  mlRange?: { p10Cm: number; p50Cm: number; p90Cm: number },
): DailySummary {
  const rawSnowTotal = roundTo(
    points.reduce((sum, p) => sum + p.snowfallCm, 0),
    1,
  );
  const snowP10Sum = roundTo(
    points.reduce((sum, p) => sum + p.snowP10Cm, 0),
    1,
  );
  const snowP90Sum = roundTo(
    points.reduce((sum, p) => sum + p.snowP90Cm, 0),
    1,
  );
  const calibrated =
    mlRange ??
    calibrateSnowRange(
      rawSnowTotal,
      Math.max(0.5, (snowP90Sum - snowP10Sum) / 2.2),
      (dayIndex + 1) * 24,
    );
  const snowTotal = calibrated.p50Cm;

  const overnightSnowCm = computeOvernightSnowCm(points, mlRange?.p50Cm);
  const daytimeSnowCm = roundTo(Math.max(0, snowTotal - overnightSnowCm), 1);
  const precipMm = roundTo(
    points.reduce((sum, p) => sum + p.precipMm, 0),
    1,
  );
  const temps = points.map((p) => p.tempC);
  const tempMinC = roundTo(Math.min(...temps), 1);
  const tempMaxC = roundTo(Math.max(...temps), 1);
  const windMaxKph = roundTo(Math.max(...points.map((p) => p.windKph)), 1);
  const gustMaxKph = roundTo(Math.max(...points.map((p) => p.windGustKph)), 1);

  const snowHours = points.filter((p) => p.snowfallCm > 0.05);
  const avgSlr =
    snowHours.length > 0
      ? roundTo(snowHours.reduce((sum, p) => sum + p.slr, 0) / snowHours.length, 1)
      : 0;
  const snowLines = points.map((p) => p.snowLineM);
  const snowLineMinM = Math.round(Math.min(...snowLines));
  const snowLineMaxM = Math.round(Math.max(...snowLines));

  const avgTempC = temps.reduce((s, t) => s + t, 0) / Math.max(1, temps.length);
  const avgSnowFrac =
    precipMm > 0 ? clamp((snowTotal * 10) / Math.max(1, precipMm * Math.max(avgSlr, 8)), 0, 1) : 1;
  const snowQuality = classifySnowQuality({
    tempC: avgTempC,
    windKph: windMaxKph,
    slr: avgSlr || 10,
    snowCm: snowTotal,
    precipMm,
    snowFraction: avgSnowFrac,
  });

  const confidencePct = Math.round(clamp(modelAgreementPct - dayIndex * 4, 38, 96));
  const powderScore = computePowderScore({
    snow24hCm: snowTotal,
    snowOvernightCm: overnightSnowCm,
    slr: avgSlr || 10,
    windKph: windMaxKph,
    tempC: avgTempC,
    snowQuality,
  });

  const summary = buildDailySummaryText(snowTotal, snowQuality, windMaxKph, avgSlr);

  return {
    date,
    dayName: formatDayName(date),
    snow: calibrated,
    overnightSnowCm,
    daytimeSnowCm,
    precipMm,
    tempMinC,
    tempMaxC,
    windMaxKph,
    gustMaxKph,
    avgSlr,
    snowLineMinM,
    snowLineMaxM,
    snowQuality,
    confidencePct,
    powderScore,
    summary,
  };
}

function buildDailySummaryText(
  snowCm: number,
  quality: HourlyPoint["snowQuality"],
  windMaxKph: number,
  avgSlr: number,
): string {
  if (snowCm < 1.0) {
    return windMaxKph >= 45
      ? "Dry alpine skies with brisk ridge gusts."
      : "Dry, settled mountain weather with good visibility.";
  }
  const qualityLabel = quality.replaceAll("_", " ");
  const slrNote = avgSlr >= 12 ? ` (${avgSlr}:1 SLR)` : "";
  const windNote =
    windMaxKph >= 50
      ? "with strong ridge gusts."
      : windMaxKph >= 30
        ? "with moderate alpine winds."
        : "with light mountain winds.";
  return `${roundTo(snowCm, 1)} cm of ${qualityLabel}${slrNote} ${windNote}`;
}

/**
 * `windowCounts` gives how many leading points fall inside 24h/72h/7d; it only differs from the
 * defaults when upstream hours are missing.
 */
export function computeHourlyHighlights(
  hourly: HourlyPoint[],
  windowCounts: { h24: number; h72: number; h168: number } = { h24: 24, h72: 72, h168: 168 },
): HourlyHighlights {
  const window = hourly.slice(0, windowCounts.h168);
  if (window.length === 0) {
    return {
      peakSnowHour: null,
      peakGustHour: null,
      minTempC: 0,
      maxTempC: 0,
      minSnowLineM: null,
      maxSnowLineM: null,
      total24hSnowCm: 0,
      total72hSnowCm: 0,
      total7dSnowCm: 0,
    };
  }

  let peakSnow: HourlyPoint | null = null;
  let peakGust: HourlyPoint | null = null;
  let minTempC = window[0].tempC;
  let maxTempC = window[0].tempC;
  let minSnowLineM = window[0].snowLineM;
  let maxSnowLineM = window[0].snowLineM;
  let total24hSnowCm = 0;
  let total72hSnowCm = 0;
  let total7dSnowCm = 0;

  for (let i = 0; i < window.length; i++) {
    const pt = window[i];
    if (pt.snowfallCm > 0 && (!peakSnow || pt.snowfallCm > peakSnow.snowfallCm)) {
      peakSnow = pt;
    }
    if (pt.windGustKph > 0 && (!peakGust || pt.windGustKph > peakGust.windGustKph)) {
      peakGust = pt;
    }
    if (pt.tempC < minTempC) minTempC = pt.tempC;
    if (pt.tempC > maxTempC) maxTempC = pt.tempC;
    if (pt.snowLineM < minSnowLineM) minSnowLineM = pt.snowLineM;
    if (pt.snowLineM > maxSnowLineM) maxSnowLineM = pt.snowLineM;

    if (i < windowCounts.h24) total24hSnowCm += pt.snowfallCm;
    if (i < windowCounts.h72) total72hSnowCm += pt.snowfallCm;
    total7dSnowCm += pt.snowfallCm;
  }

  return {
    peakSnowHour: peakSnow
      ? {
          time: peakSnow.time,
          snowfallCm: peakSnow.snowfallCm,
          slr: peakSnow.slr,
        }
      : null,
    peakGustHour: peakGust
      ? {
          time: peakGust.time,
          windGustKph: peakGust.windGustKph,
          windKph: peakGust.windKph,
        }
      : null,
    minTempC: roundTo(minTempC, 1),
    maxTempC: roundTo(maxTempC, 1),
    minSnowLineM: Math.round(minSnowLineM),
    maxSnowLineM: Math.round(maxSnowLineM),
    total24hSnowCm: roundTo(total24hSnowCm, 1),
    total72hSnowCm: roundTo(total72hSnowCm, 1),
    total7dSnowCm: roundTo(total7dSnowCm, 1),
  };
}

function buildBandForecast(params: {
  band: ElevationBand;
  times: string[];
  models: RawModelSeries[];
  weightsByBucket: Record<"short" | "mid" | "extended", Map<string, number>>;
  gridElevM: number;
  modelAgreementPct: number;
  edgeModels?: RegionalEdgeModels;
  calibration?: OnlineCalibrationProfile;
  /** Snow line by source hour, taken from the mid band. */
  mountainSnowLineM?: ReadonlyMap<number, number>;
}): {
  forecast: BandForecast;
  snowLineBySourceHour: Map<number, number>;
  hours24: number;
  hours48: number;
  perModelTotals: Map<string, { snow24hCm: number; snow48hCm: number; snow7dCm: number }>;
} {
  const {
    band,
    times,
    models,
    weightsByBucket,
    gridElevM,
    modelAgreementPct,
    edgeModels,
    calibration,
    mountainSnowLineM,
  } = params;
  const snowLineBySourceHour = new Map<number, number>();
  const hourly: HourlyPoint[] = [];
  const hourlyRhPct: number[] = [];
  const hourlyTemp700mbC: Array<number | null> = [];
  const sourceHours: number[] = [];
  const perModelTotals = new Map<
    string,
    {
      snow24hCm: number;
      snow48hCm: number;
      snow7dCm: number;
      hours24: number;
      hours48: number;
      hours7d: number;
    }
  >();

  for (const m of models) {
    perModelTotals.set(m.spec.modelId, {
      snow24hCm: 0,
      snow48hCm: 0,
      snow7dCm: 0,
      hours24: 0,
      hours48: 0,
      hours7d: 0,
    });
  }

  let hasScour24h = false;
  let hasInversion24h = false;

  for (let i = 0; i < times.length; i++) {
    const time = times[i];
    const outputs: Array<{ modelId: string; weight: number; out: BandHourModelOutput }> = [];

    for (const model of models) {
      const out = computeModelHourForBand(model, i, gridElevM, band);
      if (!out) continue;
      if (i < 24) {
        if (out.scourFactor < 1 && out.snowfallCm > 0) hasScour24h = true;
        if (out.isInversion) hasInversion24h = true;
      }
      const weight = resolveModelWeightForHorizon(
        weightsByBucket,
        model.spec.modelId,
        model.spec.baseWeight,
        i + 1,
      );
      outputs.push({ modelId: model.spec.modelId, weight, out });

      const totals = perModelTotals.get(model.spec.modelId);
      if (totals && out.hasPrecip) {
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

    if (outputs.length === 0) continue;

    // A model with no precipitation value has no vote on precipitation or snowfall
    const precipOutputs = outputs.filter((o) => o.out.hasPrecip);
    const snowStats = weightedMeanAndStd(
      precipOutputs.map((o) => ({ value: o.out.snowfallCm, weight: o.weight })),
    );
    const tempStats = weightedMeanAndStd(
      outputs.map((o) => ({ value: o.out.tempC, weight: o.weight })),
    );
    const apparentStats = weightedMeanAndStd(
      outputs.map((o) => ({ value: o.out.apparentTempC, weight: o.weight })),
    );
    const precipStats = weightedMeanAndStd(
      precipOutputs.map((o) => ({ value: o.out.precipMm, weight: o.weight })),
    );
    const windStats = weightedMeanAndStd(
      outputs.map((o) => ({ value: o.out.windKph, weight: o.weight })),
    );
    const gustStats = weightedMeanAndStd(
      outputs.map((o) => ({ value: o.out.windGustKph, weight: o.weight })),
    );
    const windDirMeanDeg = weightedCircularMeanDeg(
      outputs.map((o) => ({ value: o.out.windDirDeg, weight: o.weight })),
    );
    const freezingStats = weightedMeanAndStd(
      outputs.map((o) => ({ value: o.out.freezingLevelM, weight: o.weight })),
    );
    const snowLineStats = weightedMeanAndStd(
      outputs.map((o) => ({ value: o.out.snowLineM, weight: o.weight })),
    );
    const probStats = weightedMeanAndStd(
      outputs.map((o) => ({ value: o.out.precipProbPct, weight: o.weight })),
    );
    const cloudStats = weightedMeanAndStd(
      outputs.map((o) => ({ value: o.out.cloudCoverPct, weight: o.weight })),
    );
    const visStats = weightedMeanAndStd(
      outputs.map((o) => ({ value: o.out.visibilityM, weight: o.weight })),
    );
    const fracStats = weightedMeanAndStd(
      outputs.map((o) => ({ value: o.out.snowFraction, weight: o.weight })),
    );
    const rhStats = weightedMeanAndStd(
      outputs.map((o) => ({ value: o.out.rhPct, weight: o.weight })),
    );
    const temp700Items = outputs.flatMap((o) =>
      o.out.temp700mbC !== null ? [{ value: o.out.temp700mbC, weight: o.weight }] : [],
    );
    const temp700Mean =
      temp700Items.length > 0 ? weightedMeanAndStd(temp700Items).mean : null;

    const snowSlrItems = outputs
      .filter((o) => o.out.slr > 0)
      .map((o) => ({ value: o.out.slr, weight: o.weight }));
    const slr = snowSlrItems.length > 0 ? roundTo(weightedMeanAndStd(snowSlrItems).mean, 1) : 0;

    const snowfallCm = roundTo(Math.max(0, snowStats.mean), 2);
    const hourRange = calibrateSnowRange(snowfallCm, snowStats.std, i + 1);
    const precipMm = roundTo(Math.max(0, precipStats.mean), 2);
    const tempC = roundTo(tempStats.mean, 1);
    const windKph = roundTo(Math.max(0, windStats.mean), 1);

    const snowQuality = classifySnowQuality({
      tempC,
      windKph,
      slr: slr || 10,
      snowCm: snowfallCm,
      precipMm,
      snowFraction: fracStats.mean,
    });

    // A snow line is one height for the whole mountain, so every band reports the mid band's
    const snowLineM =
      mountainSnowLineM?.get(i) ?? Math.round(Math.max(0, snowLineStats.mean));
    snowLineBySourceHour.set(i, snowLineM);

    hourly.push({
      time,
      tempC,
      apparentTempC: roundTo(apparentStats.mean, 1),
      precipMm,
      snowfallCm,
      snowP10Cm: hourRange.p10Cm,
      snowP90Cm: hourRange.p90Cm,
      slr,
      windKph,
      windGustKph: roundTo(Math.max(windKph, gustStats.mean), 1),
      windDirDeg: Math.round(windDirMeanDeg) % 360,
      freezingLevelM: Math.round(freezingStats.mean),
      snowLineM,
      precipProbPct: Math.round(clamp(probStats.mean, 0, 100)),
      cloudCoverPct: Math.round(clamp(cloudStats.mean, 0, 100)),
      visibilityM: Math.round(Math.max(100, visStats.mean)),
      snowQuality,
    });
    hourlyRhPct.push(clamp(rhStats.mean, 10, 100));
    hourlyTemp700mbC.push(temp700Mean);
    sourceHours.push(i);
  }

  // Hours missing from every model are absent from `hourly`, so count by source hour, not position
  const countWithin = (hours: number) => sourceHours.filter((h) => h < hours).length;
  const hours24 = countWithin(24);
  const hours48 = countWithin(48);
  const hours168 = countWithin(168);
  const slice24 = hourly.slice(0, hours24);
  const slice48 = hourly.slice(0, hours48);
  const slice7d = hourly.slice(0, hours168);

  const getModelSpreadItems = (horizonHours: number, windowLength: number) => {
    const minCoverageHours = Math.ceil(Math.max(1, windowLength) * 0.85);
    const entries = models.flatMap((m) => {
      const totals = perModelTotals.get(m.spec.modelId);
      if (!totals) return [];
      const value =
        horizonHours <= 24
          ? totals.snow24hCm
          : horizonHours <= 48
            ? totals.snow48hCm
            : totals.snow7dCm;
      const validHours =
        horizonHours <= 24
          ? totals.hours24
          : horizonHours <= 48
            ? totals.hours48
            : totals.hours7d;
      return validHours > 0
        ? [
            {
              value,
              weight: resolveModelWeightForHorizon(
                weightsByBucket,
                m.spec.modelId,
                m.spec.baseWeight,
                horizonHours,
              ),
              validHours,
            },
          ]
        : [];
    });
    const fullCoverage = entries.filter((entry) => entry.validHours >= minCoverageHours);
    return fullCoverage.length > 0 ? fullCoverage : entries;
  };

  const computeHorizonRange = (hours: HourlyPoint[], horizonHours: number) => {
    const p50 = hours.reduce((s, p) => s + p.snowfallCm, 0);
    const spread = weightedMeanAndStd(getModelSpreadItems(horizonHours, hours.length)).std;
    return calibrateSnowRange(p50, spread, horizonHours);
  };

  const activeMlShort = edgeModels?.shortHorizon.mlp ? edgeModels.shortHorizon : undefined;
  const activeMlMh = edgeModels?.multiHorizon.mlp ? edgeModels.multiHorizon : activeMlShort;

  const ml24 = activeMlShort
    ? evaluateMlWindow({
        hourly,
        hourlyRhPct,
        hourlyTemp700mbC,
        sourceHours,
        models,
        weightsByBucket,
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
    : computeHorizonRange(slice24, 24);
  const snow24h = applyCalibratedSnowRange(rawSnow24h, calibration, 24);

  const rawMl48 = activeMlMh
    ? evaluateMlWindow({
        hourly,
        hourlyRhPct,
        hourlyTemp700mbC,
        sourceHours,
        models,
        weightsByBucket,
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
    : computeHorizonRange(slice48, 48);
  const calSnow48h = applyCalibratedSnowRange(uncalibratedSnow48h, calibration, 48);
  const snow48h = (() => {
    const p50Cm = roundTo(Math.max(snow24h.p50Cm, calSnow48h.p50Cm), 1);
    const p10Cm = roundTo(Math.min(p50Cm, Math.max(snow24h.p10Cm, calSnow48h.p10Cm)), 1);
    const p90Cm = roundTo(Math.max(p50Cm, snow24h.p90Cm, calSnow48h.p90Cm), 1);
    return { p10Cm, p50Cm, p90Cm };
  })();

  const hasShortOverride = ml24 !== null || Boolean(calibration?.horizons.short.active);
  const snowOvernightCm = computeOvernightSnowCm(
    slice24,
    hasShortOverride ? snow24h.p50Cm : undefined,
  );

  const snow24Hours = slice24.filter((p) => p.snowfallCm > 0.05);
  const avgSlr24h =
    snow24Hours.length > 0
      ? roundTo(snow24Hours.reduce((s, p) => s + p.slr, 0) / snow24Hours.length, 1)
      : snow24h.p50Cm > 0 && ml24 && ml24.slrP50 > 0
        ? roundTo(ml24.slrP50, 1)
        : 0;

  const first = hourly[0];
  const currentTempC = first ? first.tempC : -5.0;
  const currentWindKph = first ? first.windKph : 15.0;
  const maxWind24h =
    slice24.length > 0 ? Math.max(...slice24.map((p) => p.windKph)) : currentWindKph;
  const precip24h = slice24.reduce((s, p) => s + p.precipMm, 0);
  const avgTemp24h =
    slice24.length > 0 ? slice24.reduce((s, p) => s + p.tempC, 0) / slice24.length : currentTempC;
  const snowQuality = classifySnowQuality({
    tempC: avgTemp24h,
    windKph: maxWind24h,
    slr: avgSlr24h || 10,
    snowCm: snow24h.p50Cm,
    precipMm: precip24h,
    snowFraction: precip24h > 0 ? clamp(snow24h.p50Cm / Math.max(0.5, precip24h * 0.9), 0, 1) : 1,
  });

  const powderScore = computePowderScore({
    snow24hCm: snow24h.p50Cm,
    snowOvernightCm,
    slr: avgSlr24h || 10,
    windKph: maxWind24h,
    tempC: avgTemp24h,
    snowQuality,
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
      dayWeights
        ? evaluateMlWindow({
            hourly,
            hourlyRhPct,
            hourlyTemp700mbC,
            sourceHours,
            models,
            weightsByBucket,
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
      ? applyCalibratedSnowRange(mlDay, calibration, dayHorizonHours)
      : undefined;
    // Day one starts now, not at midnight, so 168 hours end partway through an eighth date
    if (dayEndIdx <= hours168) {
      mlSnow7dCm += calibratedMlDay?.p50Cm ?? 0;
    } else if (entry.startIdx < hours168) {
      const partialDay = evaluateDayUntil(hours168);
      mlSnow7dCm += partialDay
        ? applyCalibratedSnowRange(partialDay, calibration, dayHorizonHours).p50Cm
        : 0;
    }
    const daySummary = buildDailySummary(
      date,
      entry.pts,
      modelAgreementPct,
      dayIdx,
      calibratedMlDay,
    );
    if (!calibratedMlDay && calibration) {
      const calDaySnow = applyCalibratedSnowRange(daySummary.snow, calibration, dayHorizonHours);
      const overnightSnowCm = computeOvernightSnowCm(entry.pts, calDaySnow.p50Cm);
      daily.push({
        ...daySummary,
        snow: calDaySnow,
        overnightSnowCm,
        daytimeSnowCm: roundTo(Math.max(0, calDaySnow.p50Cm - overnightSnowCm), 1),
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
          const spread7d = weightedMeanAndStd(getModelSpreadItems(168, slice7d.length)).std;
          return calibrateSnowRange(p50Cm, spread7d, 168);
        })()
      : applyCalibratedSnowRange(computeHorizonRange(slice7d, 168), calibration, 168);
    const p50Cm = roundTo(Math.max(snow48h.p50Cm, raw7d.p50Cm), 1);
    return {
      p10Cm: roundTo(Math.min(p50Cm, Math.max(snow48h.p10Cm, raw7d.p10Cm)), 1),
      p50Cm,
      p90Cm: roundTo(Math.max(p50Cm, snow48h.p90Cm, raw7d.p90Cm), 1),
    };
  })();

  const microclimateNotes: string[] = [];
  if (band.key === "summit" && hasScour24h) {
    microclimateNotes.push("Ridge wind-scour & leeward loading active (summit gusts > 55 kph).");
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
      hourly,
      daily,
      hourlyHighlights: computeHourlyHighlights(hourly, {
        h24: hours24,
        h72: countWithin(72),
        h168: hours168,
      }),
      summerMetrics: computeSummerMetrics(slice24),
      ...(microclimateNotes.length > 0 ? { microclimateNote: microclimateNotes.join(" ") } : {}),
    },
    hours24,
    hours48,
    perModelTotals,
    snowLineBySourceHour,
  };
}

function computeModelAgreementPct(
  models: RawModelSeries[],
  weightsByBucket: Record<"short" | "mid" | "extended", Map<string, number>>,
  midBand: ElevationBand,
  gridElevM: number,
  horizonHours: number,
): number {
  const totals: Array<{ value: number; weight: number }> = [];
  for (const m of models) {
    let sum = 0;
    let validHours = 0;
    const count = Math.min(horizonHours, m.tempC.length);
    for (let i = 0; i < count; i++) {
      const out = computeModelHourForBand(m, i, gridElevM, midBand);
      if (!out?.hasPrecip) continue;
      sum += out.snowfallCm;
      validHours += 1;
    }
    if (validHours > 0) {
      totals.push({
        value: sum,
        weight: resolveModelWeightForHorizon(
          weightsByBucket,
          m.spec.modelId,
          m.spec.baseWeight,
          horizonHours,
        ),
      });
    }
  }
  const { mean, std } = weightedMeanAndStd(totals);
  if (mean < 1.0) {
    return Math.round(clamp(92 - std * 8, 70, 96));
  }
  const cv = std / Math.max(mean, 1.0);
  return Math.round(clamp(96 - cv * 48, 48, 96));
}

function findBestWindow(hourly: HourlyPoint[]): string {
  const windowHours = hourly.length;
  if (windowHours < 4) return "Next 24h";
  let bestSum = 0;
  let bestStart = 0;
  const span = Math.min(6, windowHours);
  for (let i = 0; i <= windowHours - span; i++) {
    let sum = 0;
    for (let j = 0; j < span; j++) {
      sum += hourly[i + j]?.snowfallCm ?? 0;
    }
    if (sum > bestSum) {
      bestSum = sum;
      bestStart = i;
    }
  }
  if (bestSum < 1.0) {
    return "Clear groomer window through tomorrow morning";
  }
  const startPt = hourly[bestStart];
  const endPt = hourly[Math.min(hourly.length - 1, bestStart + span - 1)];
  if (!startPt || !endPt) return "Next 24h";
  const day = formatDayName(startPt.time.slice(0, 10));
  const startHr = startPt.time.slice(11, 16);
  const endHr = endPt.time.slice(11, 16);
  return `${day} ${startHr} – ${endHr}`;
}

function buildBriefing(params: {
  resort: Resort;
  mid: BandForecast;
  summit: BandForecast;
  hours24: number;
  hours48: number;
  modelAgreementPct: number;
}): StormBriefing {
  const { resort, mid, summit, hours24, hours48, modelAgreementPct } = params;
  const summit24 = summit.hourly.slice(0, hours24);
  const maxSummitWind =
    summit24.length > 0 ? Math.max(...summit24.map((h) => h.windKph)) : summit.currentWindKph;
  const maxSummitGust =
    summit24.length > 0
      ? Math.max(...summit24.map((h) => h.windGustKph))
      : summit.currentWindKph * 1.4;
  const windHoldRisk = computeWindHoldRisk(maxSummitWind, maxSummitGust);
  const snow24 = roundTo(mid.snow24h.p50Cm, 0);
  const powderDayAlert = mid.snow24h.p50Cm >= 12 || mid.powderScore >= 7.5;
  const bestWindow = findBestWindow(mid.hourly.slice(0, hours48));

  const qualityLabel = mid.snowQuality.replaceAll("_", " ");
  const headline =
    snow24 >= 2
      ? `${roundTo(mid.snow24h.p50Cm, 1)} cm of ${qualityLabel} targeting ${resort.bands.mid.label} over the next 24h.`
      : `Dry alpine conditions at ${resort.bands.mid.label} with ${roundTo(mid.snow7d.p50Cm, 1)} cm in the 7-day outlook.`;

  const slrNote =
    mid.avgSlr24h >= 8
      ? `${mid.avgSlr24h}:1 SLR ${qualityLabel}`
      : "Settled pack with dry surface snow";
  // The same hour the snow line cards show
  const snowLineM =
    mid.hourly[0]?.snowLineM ??
    (mid.daily[0] !== undefined
      ? Math.round((mid.daily[0].snowLineMinM + mid.daily[0].snowLineMaxM) / 2)
      : resort.bands.base.elevationM);
  const windScourNote =
    maxSummitGust > 55 ? " Ridge wind-scour/leeward loading expected above treeline." : "";
  const snowQualityNote = `${slrNote}; snow line near ${snowLineM.toLocaleString("en-US")} m with ${windHoldRisk} ridge wind hold risk.${windScourNote}`;

  return {
    headline,
    powderDayAlert,
    bestWindow,
    snowQualityNote,
    windHoldRisk,
    modelAgreementPct,
  };
}

/** Turns parsed model series into a forecast. Exported for `testing.ts`; app code calls `generateResortForecast`. */
export function assembleForecastResponse(params: {
  resort: Resort;
  env: ForecastEnvConfig;
  times: string[];
  models: RawModelSeries[];
  gridElevM: number;
  now: Date;
  cacheStatus: "live" | "fallback";
  dataSources: string[];
  edgeModels?: RegionalEdgeModels;
  calibration?: OnlineCalibrationProfile;
}): ForecastResponse {
  const {
    resort,
    env,
    times,
    models,
    gridElevM,
    now,
    cacheStatus,
    dataSources,
    edgeModels,
    calibration,
  } = params;
  const weightsByBucket = buildHorizonWeightMaps(models, calibration);
  const modelAgreementPct = computeModelAgreementPct(
    models,
    weightsByBucket,
    resort.bands.mid,
    gridElevM,
    48,
  );

  // Mid first: the other bands take its snow line
  const mid = buildBandForecast({
    band: resort.bands.mid,
    times,
    models,
    weightsByBucket,
    gridElevM,
    modelAgreementPct,
    edgeModels,
    calibration,
  });
  const base = buildBandForecast({
    band: resort.bands.base,
    times,
    models,
    weightsByBucket,
    gridElevM,
    modelAgreementPct,
    edgeModels,
    calibration,
    mountainSnowLineM: mid.snowLineBySourceHour,
  });
  const summit = buildBandForecast({
    band: resort.bands.summit,
    times,
    models,
    weightsByBucket,
    gridElevM,
    modelAgreementPct,
    edgeModels,
    calibration,
    mountainSnowLineM: mid.snowLineBySourceHour,
  });

  const initializedAt = `${now.toISOString().slice(0, 13)}:00:00Z`;
  const modelBreakdowns: ModelBreakdown[] = models.map((m) => {
    const totals = mid.perModelTotals.get(m.spec.modelId) ?? {
      snow24hCm: 0,
      snow48hCm: 0,
      snow7dCm: 0,
    };
    const effectiveWeight = weightsByBucket.short.get(m.spec.modelId) ?? m.spec.baseWeight;
    return {
      modelId: m.spec.modelId,
      displayName: m.spec.displayName,
      provider: m.spec.provider,
      resolutionKm: m.spec.resolutionKm,
      weight: roundTo(effectiveWeight, 3),
      snow24hCm: roundTo(totals.snow24hCm, 1),
      snow48hCm: roundTo(totals.snow48hCm, 1),
      snow7dCm: roundTo(totals.snow7dCm, 1),
      initializedAt,
    };
  });

  const briefing = buildBriefing({
    resort,
    mid: mid.forecast,
    summit: summit.forecast,
    hours24: mid.hours24,
    hours48: mid.hours48,
    modelAgreementPct,
  });

  return ForecastResponseSchema.parse({
    resortSlug: resort.slug,
    resortName: resort.name,
    region: resort.region,
    timezone: resort.timezone,
    briefing,
    bands: {
      base: base.forecast,
      mid: mid.forecast,
      summit: summit.forecast,
    },
    models: modelBreakdowns,
    provenance: {
      generatedAt: now.toISOString(),
      engineVersion: resolveEngineVersion(env),
      mlModelVersion:
        env.ML_MODEL_VERSION ??
        (edgeModels?.shortHorizon.mlp
          ? edgeModels.shortHorizon.version
          : SLR_MODEL_WEIGHTS.version),
      modelsUsed: modelBreakdowns.map((m) => m.modelId),
      dataSources,
      cacheStatus,
    },
  });
}

/**
 * Builds a forecast from live weather models. Rejects with `ForecastUnavailableError` when the
 * models cannot be reached or return nothing usable.
 */
export async function generateResortForecast(
  resort: Resort,
  env: ForecastEnvConfig,
  options?: {
    fetchFn?: FetcherLike;
    now?: Date;
    edgeModels?: RegionalEdgeModels | Promise<RegionalEdgeModels | undefined>;
    calibration?: OnlineCalibrationProfile;
  },
): Promise<ForecastResponse> {
  const now = options?.now ?? new Date();
  const fetchFn: FetcherLike = options?.fetchFn ?? fetch;
  const candidateModels = selectModelsForResort(resort);

  const url = new URL(OPEN_METEO_URL);
  url.searchParams.set("latitude", String(resort.latitude));
  url.searchParams.set("longitude", String(resort.longitude));
  url.searchParams.set(
    "hourly",
    [
      "temperature_2m",
      "relative_humidity_2m",
      "apparent_temperature",
      "precipitation",
      "snowfall",
      "precipitation_probability",
      "cloud_cover",
      "visibility",
      "wind_speed_10m",
      "wind_gusts_10m",
      "wind_direction_10m",
      "freezing_level_height",
      "temperature_850hPa",
      "temperature_700hPa",
    ].join(","),
  );
  url.searchParams.set("models", candidateModels.map((m) => m.openMeteoId).join(","));
  url.searchParams.set("forecast_days", "15");
  url.searchParams.set("timezone", resort.timezone);
  url.searchParams.set("wind_speed_unit", "kmh");
  url.searchParams.set("precipitation_unit", "mm");

  let response: Response;
  let loadedEdgeModels: RegionalEdgeModels | undefined;
  try {
    [response, loadedEdgeModels] = await Promise.all([
      fetchOpenMeteoWithRetry(fetchFn, url.toString()),
      options?.edgeModels !== undefined
        ? // ML is an enhancement: a failed lookup must not discard live weather
          Promise.resolve(options.edgeModels).catch(() => undefined)
        : env.FORECAST_BUCKET
          ? loadEdgeModelsForCountry(env.FORECAST_BUCKET, resort.country)
          : Promise.resolve(undefined),
    ]);
  } catch (error) {
    throw new ForecastUnavailableError(resort.slug, "upstream_unreachable", { cause: error });
  }

  if (!response.ok) {
    throw new ForecastUnavailableError(resort.slug, "upstream_status", {
      cause: new Error(`HTTP ${response.status}`),
    });
  }

  try {
    const payload = (await response.json()) as OpenMeteoPayload;
    const hourly = payload?.hourly;
    const rawTimes = hourly?.time;
    if (!hourly || !Array.isArray(rawTimes) || rawTimes.length === 0) {
      throw new ForecastUnavailableError(resort.slug, "no_model_data");
    }

    const stringTimes = rawTimes.map((t) => String(t));
    const utcOffsetSeconds =
      typeof payload.utc_offset_seconds === "number" && Number.isFinite(payload.utc_offset_seconds)
        ? payload.utc_offset_seconds
        : 0;
    const anchorIdx = findAnchorHourIndex(stringTimes, now, utcOffsetSeconds);
    const times = stringTimes.slice(anchorIdx, anchorIdx + 360);

    const parsedModels: RawModelSeries[] = [];
    for (const spec of candidateModels) {
      const tempC = getNumericSeries(
        hourly,
        "temperature_2m",
        spec.openMeteoId,
        stringTimes.length,
      ).slice(anchorIdx, anchorIdx + 360);
      if (!hasAnyFiniteValue(tempC)) continue;

      parsedModels.push({
        spec,
        tempC,
        rhPct: getNumericSeries(
          hourly,
          "relative_humidity_2m",
          spec.openMeteoId,
          stringTimes.length,
        ).slice(anchorIdx, anchorIdx + 360),
        precipMm: getNumericSeries(
          hourly,
          "precipitation",
          spec.openMeteoId,
          stringTimes.length,
        ).slice(anchorIdx, anchorIdx + 360),
        precipProbPct: getNumericSeries(
          hourly,
          "precipitation_probability",
          spec.openMeteoId,
          stringTimes.length,
        ).slice(anchorIdx, anchorIdx + 360),
        cloudCoverPct: getNumericSeries(
          hourly,
          "cloud_cover",
          spec.openMeteoId,
          stringTimes.length,
        ).slice(anchorIdx, anchorIdx + 360),
        visibilityM: getNumericSeries(
          hourly,
          "visibility",
          spec.openMeteoId,
          stringTimes.length,
        ).slice(anchorIdx, anchorIdx + 360),
        windKph: getNumericSeries(
          hourly,
          "wind_speed_10m",
          spec.openMeteoId,
          stringTimes.length,
        ).slice(anchorIdx, anchorIdx + 360),
        windGustKph: getNumericSeries(
          hourly,
          "wind_gusts_10m",
          spec.openMeteoId,
          stringTimes.length,
        ).slice(anchorIdx, anchorIdx + 360),
        windDirDeg: getNumericSeries(
          hourly,
          "wind_direction_10m",
          spec.openMeteoId,
          stringTimes.length,
        ).slice(anchorIdx, anchorIdx + 360),
        freezingLevelM: getNumericSeries(
          hourly,
          "freezing_level_height",
          spec.openMeteoId,
          stringTimes.length,
        ).slice(anchorIdx, anchorIdx + 360),
        temp850mbC: getNumericSeries(
          hourly,
          "temperature_850hPa",
          spec.openMeteoId,
          stringTimes.length,
        ).slice(anchorIdx, anchorIdx + 360),
        temp700mbC: getNumericSeries(
          hourly,
          "temperature_700hPa",
          spec.openMeteoId,
          stringTimes.length,
        ).slice(anchorIdx, anchorIdx + 360),
      });
    }

    // Missing hours add up as dry, so a mostly empty first day would claim "0 cm in 24h" with
    // no data behind it
    const hoursWithData = times
      .slice(0, 24)
      .filter((_, i) =>
        parsedModels.some((m) => Number.isFinite(m.tempC[i]) && Number.isFinite(m.precipMm[i])),
      );
    if (hoursWithData.length < MIN_FIRST_DAY_HOURS_WITH_DATA) {
      throw new ForecastUnavailableError(resort.slug, "no_model_data");
    }

    // Renormalize weights across models that actually returned valid data
    const weightTotal = parsedModels.reduce((sum, m) => sum + m.spec.baseWeight, 0);
    const normalizedModels = parsedModels.map((m) => ({
      ...m,
      spec: {
        ...m.spec,
        baseWeight: m.spec.baseWeight / weightTotal,
      },
    }));

    const gridElevM =
      typeof payload.elevation === "number" && Number.isFinite(payload.elevation)
        ? payload.elevation
        : resort.bands.mid.elevationM;

    const dataSources = ["Open-Meteo"];
    if (hasSnotelStation(resort)) {
      dataSources.push("USDA NRCS SNOTEL");
    }
    if (resort.nwsGridId) {
      dataSources.push("NOAA NWS");
    }

    return assembleForecastResponse({
      // Point forecasts request "auto"; report the zone Open-Meteo resolved it to
      resort:
        resort.timezone === "auto" ? { ...resort, timezone: payload.timezone || "UTC" } : resort,
      env,
      times,
      models: normalizedModels,
      gridElevM,
      now,
      cacheStatus: "live",
      dataSources,
      edgeModels: loadedEdgeModels,
      calibration: options?.calibration,
    });
  } catch (error) {
    if (error instanceof ForecastUnavailableError) throw error;
    throw new ForecastUnavailableError(resort.slug, "invalid_payload", { cause: error });
  }
}

export function forecastToCompareItem(
  forecast: ForecastResponse,
  resort: Resort,
): CompareResortItem {
  const mid = forecast.bands.mid;
  return CompareResortItemSchema.parse({
    slug: resort.slug,
    name: resort.name,
    region: resort.region,
    country: resort.country,
    midElevationM: resort.bands.mid.elevationM,
    snow24h: mid.snow24h,
    snow48h: mid.snow48h,
    snow7d: mid.snow7d,
    avgSlr24h: mid.avgSlr24h,
    snowQuality: mid.snowQuality,
    powderScore: mid.powderScore,
    confidencePct: forecast.briefing.modelAgreementPct,
    currentTempC: mid.currentTempC,
    windHoldRisk: forecast.briefing.windHoldRisk,
    generatedAt: forecast.provenance.generatedAt,
    ...(forecast.provenance.cacheStatus === "stale" ? { stale: true } : {}),
  });
}
