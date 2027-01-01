import { type Resort } from "@cirque/contracts";
import pkg from "../package.json" with { type: "json" };
import {
  type OnlineCalibrationProfile,
  resolveCalibratedHorizonModelWeights,
} from "./calibration";
import { type ObjectBucketLike } from "./edge-ml";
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

  constructor(
    resortSlug: string,
    reason: ForecastUnavailableReason,
    options?: ErrorOptions,
  ) {
    super(`No weather model output for ${resortSlug} (${reason})`, options);
    this.name = "ForecastUnavailableError";
    this.resortSlug = resortSlug;
    this.reason = reason;
  }
}

export function resolveEngineVersion(env?: ForecastEnvConfig): string {
  return env?.ENGINE_VERSION ?? pkg.version;
}

export const OPEN_METEO_URL = "https://api.open-meteo.com/v1/forecast";

const OPEN_METEO_TIMEOUT_MS = 6000;

const OPEN_METEO_RETRY_DELAYS_MS = [250, 750] as const;

const MAX_RETRY_AFTER_MS = 2000;

const RETRYABLE_UPSTREAM_STATUSES = new Set([429]);

function parseRetryAfterMs(
  headerValue: string | null,
  maxMs: number,
): number | null {
  if (!headerValue) return null;
  const seconds = Number(headerValue.trim());
  if (!Number.isFinite(seconds) || seconds < 0) return null;
  return Math.min(Math.round(seconds * 1000), maxMs);
}

/**
 * Fetches an Open-Meteo URL and retries transient rate-limit/gateway responses with bounded backoff.
 */
export async function fetchOpenMeteoWithRetry(
  fetchFn: FetcherLike,
  url: string,
  retryDelaysMs: readonly number[] = OPEN_METEO_RETRY_DELAYS_MS,
): Promise<Response> {
  for (let attempt = 0; attempt <= retryDelaysMs.length; attempt += 1) {
    const response = await fetchFn(url, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(OPEN_METEO_TIMEOUT_MS),
    });
    if (
      response.ok ||
      !RETRYABLE_UPSTREAM_STATUSES.has(response.status) ||
      attempt === retryDelaysMs.length
    ) {
      return response;
    }
    const retryAfterMs = parseRetryAfterMs(
      response.headers.get("retry-after"),
      MAX_RETRY_AFTER_MS,
    );
    await response.body?.cancel().catch(() => {});
    const delayMs = retryAfterMs ?? retryDelaysMs[attempt] ?? 250;
    await new Promise((resolve) => setTimeout(resolve, delayMs));
  }
  throw new Error("Unreachable retry loop termination");
}

export const EUROPEAN_COUNTRIES = new Set([
  "FR",
  "CH",
  "AT",
  "IT",
  "NO",
  "SE",
  "DE",
  "AD",
  "ES",
]);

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
  {
    openMeteoId: "gfs_global",
    modelId: "noaa_gfs",
    displayName: "NOAA GFS",
    provider: "NOAA",
    resolutionKm: 13.0,
    baseWeight: 0.21,
  },
];

const MODEL_SPECS_BY_ID = new Map(MODEL_SPECS.map((m) => [m.openMeteoId, m]));

export function resolveModelWeightForHorizon(
  weightsByBucket: Record<"short" | "mid" | "extended", Map<string, number>>,
  modelId: string,
  fallbackWeight: number,
  horizonHours: number,
): number {
  const bucket =
    horizonHours <= 24 ? "short" : horizonHours <= 48 ? "mid" : "extended";
  return weightsByBucket[bucket].get(modelId) ?? fallbackWeight;
}

export function buildHorizonWeightMaps(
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
    extended: resolveCalibratedHorizonModelWeights(
      descriptors,
      72,
      calibration,
    ),
  };
}

export interface OpenMeteoPayload {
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

export interface BandHourModelOutput {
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

function buildNormalizedModelSpecs(
  modelIds: readonly string[],
): readonly OpenMeteoModelSpec[] {
  const selected = modelIds
    .map((id) => MODEL_SPECS_BY_ID.get(id))
    .filter((spec): spec is OpenMeteoModelSpec => spec !== undefined);
  const total = selected.reduce((sum, m) => sum + m.baseWeight, 0);
  return selected.map((m) =>
    Object.freeze({
      ...m,
      baseWeight: m.baseWeight / total,
    }),
  );
}

/** `gfs_seamless` returns HRRR's own numbers in the US, which counted HRRR twice. */
const CONUS_MODELS = buildNormalizedModelSpecs([
  "ecmwf_ifs025",
  "ncep_hrrr_conus",
  "ncep_nbm_conus",
  "gfs_global",
  "gem_seamless",
  "icon_seamless",
]);
const CANADA_MODELS = buildNormalizedModelSpecs([
  "ecmwf_ifs025",
  "gem_seamless",
  "gfs_seamless",
  "icon_seamless",
]);
const EUROPE_MODELS = buildNormalizedModelSpecs([
  "ecmwf_ifs025",
  "icon_seamless",
  "meteofrance_seamless",
  "gfs_seamless",
]);
const JAPAN_MODELS = buildNormalizedModelSpecs([
  "ecmwf_ifs025",
  "jma_seamless",
  "gfs_seamless",
  "icon_seamless",
]);
const GLOBAL_MODELS = buildNormalizedModelSpecs([
  "ecmwf_ifs025",
  "icon_seamless",
  "gfs_seamless",
]);

function isWithinConus(lat: number, lon: number): boolean {
  return lat >= 24 && lat <= 50 && lon >= -125 && lon <= -66;
}

export function selectModelsForResort(resort: Resort): OpenMeteoModelSpec[] {
  const country = resort.country.toUpperCase();
  if (country === "US" && isWithinConus(resort.latitude, resort.longitude)) {
    return [...CONUS_MODELS];
  }
  if (country === "CA") {
    return [...CANADA_MODELS];
  }
  if (EUROPEAN_COUNTRIES.has(country)) {
    return [...EUROPE_MODELS];
  }
  if (country === "JP") {
    return [...JAPAN_MODELS];
  }
  return [...GLOBAL_MODELS];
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

export function getNumericSeries(
  hourly: Record<string, Array<number | null> | string[] | undefined>,
  field: string,
  openMeteoId: string,
  length: number,
  startIndex = 0,
  maxLength?: number,
): Array<number | null> {
  const start = Math.max(0, startIndex);
  const suffixed = hourly[`${field}_${openMeteoId}`];
  const series: unknown[] | undefined = Array.isArray(suffixed)
    ? suffixed
    : hourly[field];
  if (Array.isArray(series)) {
    const end =
      maxLength !== undefined
        ? Math.min(series.length, start + maxLength)
        : series.length;
    const outLen = Math.max(0, end - start);
    const out = new Array<number | null>(outLen);
    const maxMagnitude = MAX_SERIES_MAGNITUDE[field];
    // Anything but a finite number in range (strings, 1e999 -> Infinity, 1e308) is a missing sample
    for (let i = 0; i < outLen; i++) {
      const v = series[start + i];
      out[i] =
        typeof v === "number" &&
        Number.isFinite(v) &&
        (maxMagnitude === undefined || Math.abs(v) <= maxMagnitude)
          ? v
          : null;
    }
    return out;
  }
  const missingLen =
    maxLength !== undefined
      ? Math.max(0, Math.min(length - start, maxLength))
      : Math.max(0, length - start);
  return new Array<number | null>(missingLen).fill(null);
}

/** Hours of the first 24 that need a temperature and precipitation from at least one model. */
export const MIN_FIRST_DAY_HOURS_WITH_DATA = 18;

export function hasAnyFiniteValue(arr: Array<number | null>): boolean {
  for (let i = 0; i < arr.length; i++) {
    const v = arr[i];
    if (typeof v === "number" && Number.isFinite(v)) return true;
  }
  return false;
}

export function weightedMeanAndStd(
  items: Array<{ value: number; weight: number }>,
): {
  mean: number;
  std: number;
} {
  const len = items.length;
  if (len === 0) return { mean: 0, std: 0 };
  let weightSum = 0;
  let weightedSum = 0;
  for (let i = 0; i < len; i++) {
    const item = items[i]!;
    weightSum += item.weight;
    weightedSum += item.value * item.weight;
  }
  if (weightSum <= 0) return { mean: 0, std: 0 };
  const mean = weightedSum / weightSum;
  let varSum = 0;
  for (let i = 0; i < len; i++) {
    const item = items[i]!;
    const diff = item.value - mean;
    varSum += item.weight * diff * diff;
  }
  return { mean, std: Math.sqrt(Math.max(0, varSum / weightSum)) };
}

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

export function weightedCircularMeanDeg(
  items: Array<{ value: number; weight: number }>,
): number {
  if (items.length === 0) return 0;
  let sinSum = 0;
  let cosSum = 0;
  let weightSum = 0;
  for (let i = 0; i < items.length; i++) {
    const item = items[i]!;
    if (
      !Number.isFinite(item.value) ||
      !Number.isFinite(item.weight) ||
      item.weight <= 0
    ) {
      continue;
    }
    const rad = item.value * DEG_TO_RAD;
    sinSum += Math.sin(rad) * item.weight;
    cosSum += Math.cos(rad) * item.weight;
    weightSum += item.weight;
  }
  if (weightSum <= 0) return 0;
  const meanSin = sinSum / weightSum;
  const meanCos = cosSum / weightSum;
  if (Math.hypot(meanSin, meanCos) < 1e-12) return 0;
  const deg = Math.atan2(meanSin, meanCos) * RAD_TO_DEG;
  return ((deg % 360) + 360) % 360;
}

const ISO_TWO_DIGIT_HOUR_RE = /T(\d{2}):/;
const UTC_WEEKDAY_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
const SAKAMOTO_MONTH_OFFSETS = [0, 3, 2, 5, 0, 3, 5, 1, 4, 6, 2, 4] as const;
const DAYS_IN_GREGORIAN_MONTH = [0, 31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31] as const;
const EXPLICIT_ZONE_RE = /(?:Z|[+-]\d{2}:?\d{2})$/i;

function parseAsciiDigits(str: string, start: number, len: number): number {
  let out = 0;
  for (let i = 0; i < len; i++) {
    const d = str.charCodeAt(start + i) - 48;
    if (d < 0 || d > 9) return -1;
    out = out * 10 + d;
  }
  return out;
}

function daysInGregorianMonth(year: number, month: number): number {
  if (month === 2 && ((year % 4 === 0 && year % 100 !== 0) || year % 400 === 0)) {
    return 29;
  }
  return DAYS_IN_GREGORIAN_MONTH[month] ?? 0;
}

export function parseIsoHour(timeStr: string): number {
  if (timeStr.length >= 14 && timeStr.charCodeAt(10) === 84 && timeStr.charCodeAt(13) === 58) {
    const d1 = timeStr.charCodeAt(11) - 48;
    const d2 = timeStr.charCodeAt(12) - 48;
    if (d1 >= 0 && d1 <= 9 && d2 >= 0 && d2 <= 9) {
      return d1 * 10 + d2;
    }
  }
  const match = ISO_TWO_DIGIT_HOUR_RE.exec(timeStr);
  return match ? Number(match[1]) : 12;
}

export function isOvernightHour(hour: number): boolean {
  return hour < 8 || hour >= 18;
}

export function formatDayName(dateStr: string): string {
  // Pure-integer Sakamoto fast path for canonical YYYY-MM-DD strings (zero Date/string allocation).
  if (
    dateStr.length === 10 &&
    dateStr.charCodeAt(4) === 45 &&
    dateStr.charCodeAt(7) === 45
  ) {
    const year = parseAsciiDigits(dateStr, 0, 4);
    const month = parseAsciiDigits(dateStr, 5, 2);
    const day = parseAsciiDigits(dateStr, 8, 2);
    if (
      year >= 1 &&
      month >= 1 &&
      month <= 12 &&
      day >= 1 &&
      day <= daysInGregorianMonth(year, month)
    ) {
      const y = month < 3 ? year - 1 : year;
      const dow =
        (y +
          Math.floor(y / 4) -
          Math.floor(y / 100) +
          Math.floor(y / 400) +
          SAKAMOTO_MONTH_OFFSETS[month - 1]! +
          day) %
        7;
      return UTC_WEEKDAY_SHORT[dow] ?? "Day";
    }
  }
  const dt = new Date(`${dateStr}T12:00:00Z`);
  if (Number.isNaN(dt.getTime())) return "Day";
  return UTC_WEEKDAY_SHORT[dt.getUTCDay()] ?? "Day";
}

function parseOpenMeteoTimestampMs(
  timeStr: string,
  utcOffsetSeconds: number,
): number {
  const len = timeStr.length;
  // Fast path for Open-Meteo's canonical wall-clock format: "YYYY-MM-DDTHH:MM" or "YYYY-MM-DDTHH:MM:SS"
  if (
    (len === 16 || len === 19) &&
    timeStr.charCodeAt(4) === 45 &&
    timeStr.charCodeAt(7) === 45 &&
    timeStr.charCodeAt(10) === 84 &&
    timeStr.charCodeAt(13) === 58 &&
    (len === 16 || timeStr.charCodeAt(16) === 58)
  ) {
    const year = parseAsciiDigits(timeStr, 0, 4);
    const month = parseAsciiDigits(timeStr, 5, 2);
    const day = parseAsciiDigits(timeStr, 8, 2);
    const hour = parseAsciiDigits(timeStr, 11, 2);
    const minute = parseAsciiDigits(timeStr, 14, 2);
    const second = len === 19 ? parseAsciiDigits(timeStr, 17, 2) : 0;
    if (
      year >= 1 &&
      month >= 1 &&
      month <= 12 &&
      day >= 1 &&
      day <= daysInGregorianMonth(year, month) &&
      hour >= 0 &&
      hour <= 23 &&
      minute >= 0 &&
      minute <= 59 &&
      second >= 0 &&
      second <= 59
    ) {
      const offsetSeconds = Number.isFinite(utcOffsetSeconds)
        ? utcOffsetSeconds
        : 0;
      return (
        Date.UTC(year, month - 1, day, hour, minute, second) -
        offsetSeconds * 1000
      );
    }
  }
  if (EXPLICIT_ZONE_RE.test(timeStr)) {
    return Date.parse(timeStr);
  }
  const wallClockUtcMs = Date.parse(`${timeStr}Z`);
  if (!Number.isFinite(wallClockUtcMs)) {
    return Number.NaN;
  }
  const offsetSeconds = Number.isFinite(utcOffsetSeconds)
    ? utcOffsetSeconds
    : 0;
  return wallClockUtcMs - offsetSeconds * 1000;
}

export function findAnchorHourIndex(
  times: string[],
  now: Date,
  utcOffsetSeconds = 0,
): number {
  const thresholdMs = now.getTime() - 30 * 60 * 1000;
  const offsetSeconds = Number.isFinite(utcOffsetSeconds) ? utcOffsetSeconds : 0;
  let idx = -1;
  for (let i = 0; i < times.length; i++) {
    const parsed = parseOpenMeteoTimestampMs(times[i]!, offsetSeconds);
    if (Number.isFinite(parsed) && parsed >= thresholdMs) {
      idx = i;
      break;
    }
  }
  if (idx <= 0) return 0;
  return times.length - idx >= 24 ? idx : 0;
}
