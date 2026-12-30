import {
  type ObservationsResponse,
  type Resort,
  type SnotelObservation,
  type StationReadingField,
  StationReadingFieldSchema,
  type StationRef,
  type UnavailableStation,
} from "@cirque/contracts";
import type { FetcherLike } from "./fetch-types";
import { clamp, roundTo } from "./physics";

const AWDB_DATA_URL = "https://wcc.sc.egov.usda.gov/awdbRestApi/services/v1/data";
const SNOTEL_TIMEOUT_MS = 4500;

interface AwdbValuePoint {
  date: string;
  value: number | null;
}

interface AwdbElementSeries {
  stationElement?: {
    elementCode?: string;
    storedUnitCode?: string;
    originalUnitCode?: string;
  };
  values?: Array<AwdbValuePoint | null>;
}

interface AwdbStationPayload {
  stationTriplet?: string;
  data?: Array<AwdbElementSeries | null>;
}

export interface SnotelTimestampedValue {
  timestampMs: number;
  value: number;
}

export interface SnotelStationHourlySeries {
  station: StationRef;
  snwdCm: SnotelTimestampedValue[];
  wteqMm: SnotelTimestampedValue[];
  tobsC: SnotelTimestampedValue[];
}

const DEFAULT_BOUNDARY_TOLERANCE_MS = 3 * 3600_000;
const OBSERVATION_LOOKBACK_TOLERANCE_MS = 6 * 3600_000;
/** A station that has not reported snow depth for this long has no current reading. */
const MAX_READING_AGE_MS = 24 * 3600_000;
/** Stands in for a value named in `missing`; installed apps cannot decode null. */
const MISSING_PLACEHOLDER = 0;

const isSnotelStation = ({ network }: Resort["stations"][number]) => network === "SNOTEL";

/** True when a real station measures snow here. Without one, snowfall is only ever an estimate. */
export function hasSnotelStation(resort: Resort): boolean {
  return resort.stations.some(isSnotelStation);
}

function formatDateYmd(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/** AWDB reports SNOTEL data in station standard time: Alaska UTC-9, elsewhere UTC-8. */
function awdbUtcOffset(stationId: string): string {
  return stationId.split(":")[1]?.toUpperCase() === "AK" ? "-09:00" : "-08:00";
}

const AWDB_ZONE_SUFFIX_RE = /[+-]\d{2}:?\d{2}$/;
const DAYS_IN_GREGORIAN_MONTH = [0, 31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31] as const;

function daysInGregorianMonth(year: number, month: number): number {
  if (month === 2 && ((year % 4 === 0 && year % 100 !== 0) || year % 400 === 0)) {
    return 29;
  }
  return DAYS_IN_GREGORIAN_MONTH[month] ?? 0;
}

function parseAsciiInt(raw: string, start: number, len: number): number {
  let out = 0;
  for (let i = start; i < start + len; i++) {
    const d = raw.charCodeAt(i) - 48;
    if (d < 0 || d > 9) return -1;
    out = out * 10 + d;
  }
  return out;
}

function parseAwdbTimestampMs(rawDate: unknown, utcOffset: string): number {
  if (typeof rawDate !== "string" || !rawDate) return Number.NaN;
  const len = rawDate.length;
  // Fast path for standard AWDB hourly timestamps: "YYYY-MM-DD HH:MM" (16) or "YYYY-MM-DD HH:MM:SS" (19)
  if ((len === 16 || len === 19) && (utcOffset === "-08:00" || utcOffset === "-09:00")) {
    const sep = rawDate.charCodeAt(10);
    if (
      rawDate.charCodeAt(4) === 45 &&
      rawDate.charCodeAt(7) === 45 &&
      (sep === 32 || sep === 84) &&
      rawDate.charCodeAt(13) === 58 &&
      (len === 16 || rawDate.charCodeAt(16) === 58)
    ) {
      const year = parseAsciiInt(rawDate, 0, 4);
      const month = parseAsciiInt(rawDate, 5, 2);
      const day = parseAsciiInt(rawDate, 8, 2);
      const hour = parseAsciiInt(rawDate, 11, 2);
      const minute = parseAsciiInt(rawDate, 14, 2);
      const second = len === 19 ? parseAsciiInt(rawDate, 17, 2) : 0;
      if (
        year >= 1900 &&
        hour >= 0 &&
        hour <= 23 &&
        minute >= 0 &&
        minute <= 59 &&
        second >= 0 &&
        second <= 59
      ) {
        if (month < 1 || month > 12 || day < 1 || day > daysInGregorianMonth(year, month)) {
          return Number.NaN;
        }
        return (
          Date.UTC(year, month - 1, day, hour, minute, second) +
          (utcOffset === "-09:00" ? 9 : 8) * 3600_000
        );
      }
    }
  }
  let normalized = rawDate.includes("T") ? rawDate : rawDate.replace(" ", "T");
  if (!normalized.includes("T")) normalized = `${normalized}T00:00`;
  const withZone =
    normalized.endsWith("Z") || AWDB_ZONE_SUFFIX_RE.test(normalized)
      ? normalized
      : `${normalized}${utcOffset}`;
  return Date.parse(withZone);
}

type UnitConverter = (value: number) => number;

function resolveSnowDepthConverter(unitCode?: string): UnitConverter {
  const unit = (unitCode ?? "in").toLowerCase();
  if (unit === "cm") return (value) => value;
  if (unit === "m") return (value) => value * 100;
  if (unit === "mm") return (value) => value / 10;
  return (value) => value * 2.54;
}

function resolveSweConverter(unitCode?: string): UnitConverter {
  const unit = (unitCode ?? "in").toLowerCase();
  if (unit === "mm") return (value) => value;
  if (unit === "cm") return (value) => value * 10;
  if (unit === "m") return (value) => value * 1000;
  return (value) => value * 25.4;
}

function resolveTempConverter(unitCode?: string): UnitConverter {
  const unit = (unitCode ?? "degf").toLowerCase();
  if (unit === "degc" || unit === "c" || unit === "celsius") return (value) => value;
  return (value) => ((value - 32) * 5) / 9;
}

/**
 * No station reading, in any unit it is stored in, comes within orders of magnitude of this. A
 * finite-but-absurd reading (1e308) overflows its unit conversion, or the rounding and sums
 * downstream, so it is dropped like the sentinels instead of reaching clients as a non-finite
 * number the schema accepts and JSON can only serialize as null.
 */
const MAX_READING_MAGNITUDE = 1e6;

function extractValidSeries(
  series: AwdbElementSeries | undefined,
  resolveConverter: (unit?: string) => UnitConverter,
  minValidValue: number,
  utcOffset: string,
): SnotelTimestampedValue[] {
  if (!series?.values?.length) return [];
  const unit = series.stationElement?.storedUnitCode ?? series.stationElement?.originalUnitCode;
  const convert = resolveConverter(unit);
  const out: SnotelTimestampedValue[] = [];
  let prevTimestampMs = Number.NEGATIVE_INFINITY;
  let isSorted = true;
  for (const pt of series.values) {
    if (!pt || pt.value === null || !Number.isFinite(pt.value) || pt.value <= -99) continue;
    const timestampMs = parseAwdbTimestampMs(pt.date, utcOffset);
    if (!Number.isFinite(timestampMs)) continue;
    const converted = convert(pt.value);
    if (!Number.isFinite(converted) || Math.abs(converted) > MAX_READING_MAGNITUDE) continue;
    if (converted < minValidValue) continue;
    if (timestampMs < prevTimestampMs) {
      isSorted = false;
    }
    prevTimestampMs = timestampMs;
    out.push({ timestampMs, value: converted });
  }
  if (!isSorted) {
    out.sort((a, b) => a.timestampMs - b.timestampMs);
  }
  return out;
}

/**
 * Finds the point in a timestamp-sorted series closest to `targetMs` within `maxOffsetMs`
 * using O(log N) binary search while preserving first-match tie-breaking.
 */
export function findNearestSeriesValue(
  series: SnotelTimestampedValue[],
  targetMs: number,
  maxOffsetMs = DEFAULT_BOUNDARY_TOLERANCE_MS,
): SnotelTimestampedValue | null {
  const n = series.length;
  if (n === 0 || !Number.isFinite(targetMs) || maxOffsetMs < 0) return null;

  let lo = 0;
  let hi = n;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (series[mid]!.timestampMs < targetMs) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }

  let best: SnotelTimestampedValue | null = null;
  let bestDiff = Number.POSITIVE_INFINITY;

  if (lo > 0) {
    let leftIdx = lo - 1;
    const leftTs = series[leftIdx]!.timestampMs;
    while (leftIdx > 0 && series[leftIdx - 1]!.timestampMs === leftTs) {
      leftIdx--;
    }
    const leftPt = series[leftIdx]!;
    const leftDiff = targetMs - leftPt.timestampMs;
    if (leftDiff <= maxOffsetMs) {
      best = leftPt;
      bestDiff = leftDiff;
    }
  }

  if (lo < n) {
    const rightPt = series[lo]!;
    const rightDiff = rightPt.timestampMs - targetMs;
    if (rightDiff <= maxOffsetMs && rightDiff < bestDiff) {
      best = rightPt;
    }
  }

  return best;
}

const MAX_INTERIOR_SPIKE_SPAN_MS = 6 * 3600_000;
const MAX_EDGE_SPIKE_SPAN_MS = 2 * 3600_000;
const INTERIOR_SPIKE_DEVIATION_CM = 25;
const INTERIOR_NEIGHBOR_CONSISTENCY_CM = 15;
const EDGE_SPIKE_DEVIATION_CM = 35;
const EDGE_NEIGHBOR_CONSISTENCY_CM = 10;

function isSnowDepthSpikeAt(series: readonly SnotelTimestampedValue[], i: number): boolean {
  const curr = series[i]!;
  if (i > 0 && i < series.length - 1) {
    const prev = series[i - 1]!;
    const next = series[i + 1]!;
    const dtPrev = curr.timestampMs - prev.timestampMs;
    const dtNext = next.timestampMs - curr.timestampMs;
    if (
      dtPrev > 0 &&
      dtNext > 0 &&
      dtPrev <= MAX_INTERIOR_SPIKE_SPAN_MS &&
      dtNext <= MAX_INTERIOR_SPIKE_SPAN_MS
    ) {
      const diffPrev = Math.abs(curr.value - prev.value);
      const diffNext = Math.abs(curr.value - next.value);
      const neighborDiff = Math.abs(next.value - prev.value);
      if (
        diffPrev > INTERIOR_SPIKE_DEVIATION_CM &&
        diffNext > INTERIOR_SPIKE_DEVIATION_CM &&
        neighborDiff <= INTERIOR_NEIGHBOR_CONSISTENCY_CM
      ) {
        return true;
      }
    }
  } else if (i === 0) {
    const next = series[1]!;
    const next2 = series[2]!;
    const dt1 = next.timestampMs - curr.timestampMs;
    const dt2 = next2.timestampMs - next.timestampMs;
    if (
      dt1 > 0 &&
      dt2 > 0 &&
      dt1 <= MAX_EDGE_SPIKE_SPAN_MS &&
      dt2 <= MAX_INTERIOR_SPIKE_SPAN_MS &&
      Math.abs(curr.value - next.value) > EDGE_SPIKE_DEVIATION_CM &&
      Math.abs(next2.value - next.value) <= EDGE_NEIGHBOR_CONSISTENCY_CM
    ) {
      return true;
    }
  } else if (i === series.length - 1) {
    const prev = series[i - 1]!;
    const prev2 = series[i - 2]!;
    const dt1 = curr.timestampMs - prev.timestampMs;
    const dt2 = prev.timestampMs - prev2.timestampMs;
    if (
      dt1 > 0 &&
      dt2 > 0 &&
      dt1 <= MAX_EDGE_SPIKE_SPAN_MS &&
      dt2 <= MAX_INTERIOR_SPIKE_SPAN_MS &&
      Math.abs(curr.value - prev.value) > EDGE_SPIKE_DEVIATION_CM &&
      Math.abs(prev.value - prev2.value) <= EDGE_NEIGHBOR_CONSISTENCY_CM
    ) {
      return true;
    }
  }
  return false;
}

function findFirstSnowDepthSpikeIndex(series: readonly SnotelTimestampedValue[]): number {
  if (series.length < 3) return -1;
  for (let i = 0; i < series.length; i++) {
    if (isSnowDepthSpikeAt(series, i)) return i;
  }
  return -1;
}

/**
 * Rejects isolated single-sample SNOTEL ultrasonic snow-depth glitches (transducer bridging,
 * blowing-snow echoes, or brief 0 cm dropouts) without distorting legitimate snowfall ramps.
 * Preserves series with fewer than 3 readings untouched.
 */
export function despikeSnowDepthSeries(
  series: readonly SnotelTimestampedValue[],
): SnotelTimestampedValue[] {
  const firstSpike = findFirstSnowDepthSpikeIndex(series);
  if (firstSpike === -1) return [...series];

  const kept = series.slice(0, firstSpike);
  for (let i = firstSpike + 1; i < series.length; i++) {
    if (!isSnowDepthSpikeAt(series, i)) {
      kept.push(series[i]!);
    }
  }
  return kept;
}

/**
 * Computes net snow depth change (cm) over `[windowStartMs, windowEndMs]` using timestamp lookup
 * on despiked SNOTEL depth readings. Returns `null` when either boundary lacks telemetry within
 * `maxOffsetMs`.
 */
export function computeWindowDepthDeltaCm(
  snwdCm: SnotelTimestampedValue[],
  windowStartMs: number,
  windowEndMs: number,
  maxOffsetMs = DEFAULT_BOUNDARY_TOLERANCE_MS,
): number | null {
  if (!Number.isFinite(windowStartMs) || !Number.isFinite(windowEndMs) || windowEndMs <= windowStartMs) {
    return null;
  }
  // Zero-alloc fast path when the series contains no ultrasonic spikes (the common case).
  const firstSpike = findFirstSnowDepthSpikeIndex(snwdCm);
  let cleaned: SnotelTimestampedValue[] = snwdCm;
  if (firstSpike !== -1) {
    cleaned = snwdCm.slice(0, firstSpike);
    for (let i = firstSpike + 1; i < snwdCm.length; i++) {
      if (!isSnowDepthSpikeAt(snwdCm, i)) {
        cleaned.push(snwdCm[i]!);
      }
    }
  }
  const startPt = findNearestSeriesValue(cleaned, windowStartMs, maxOffsetMs);
  const endPt = findNearestSeriesValue(cleaned, windowEndMs, maxOffsetMs);
  if (!startPt || !endPt || endPt.timestampMs <= startPt.timestampMs) {
    return null;
  }
  return roundTo(Math.max(0, endPt.value - startPt.value), 2);
}

/**
 * Computes net snow water equivalent (SWE) gain in mm over `[windowStartMs, windowEndMs]`.
 * Returns `null` when either boundary lacks telemetry within `maxOffsetMs`.
 */
export function computeWindowSweDeltaMm(
  wteqMm: SnotelTimestampedValue[],
  windowStartMs: number,
  windowEndMs: number,
  maxOffsetMs = DEFAULT_BOUNDARY_TOLERANCE_MS,
): number | null {
  if (!Number.isFinite(windowStartMs) || !Number.isFinite(windowEndMs) || windowEndMs <= windowStartMs) {
    return null;
  }
  const startPt = findNearestSeriesValue(wteqMm, windowStartMs, maxOffsetMs);
  const endPt = findNearestSeriesValue(wteqMm, windowEndMs, maxOffsetMs);
  if (!startPt || !endPt || endPt.timestampMs <= startPt.timestampMs) {
    return null;
  }
  return roundTo(Math.max(0, endPt.value - startPt.value), 2);
}

/** Drops readings older than 24 hours and names those stations as unavailable instead. */
export function withRecentReadingsOnly(
  observations: ObservationsResponse,
  nowMs: number,
): ObservationsResponse {
  const stations = observations.stations;
  let firstSilentIdx = -1;
  for (let i = 0; i < stations.length; i++) {
    const obs = stations[i]!;
    if (!(nowMs - Date.parse(obs.observedAt) <= MAX_READING_AGE_MS)) {
      firstSilentIdx = i;
      break;
    }
  }
  if (firstSilentIdx === -1) return observations;
  const recent: SnotelObservation[] = stations.slice(0, firstSilentIdx);
  const unavailable: UnavailableStation[] = observations.unavailableStations
    ? [...observations.unavailableStations]
    : [];
  const firstSilent = stations[firstSilentIdx]!;
  unavailable.push({ stationId: firstSilent.stationId, stationName: firstSilent.stationName });
  for (let i = firstSilentIdx + 1; i < stations.length; i++) {
    const obs = stations[i]!;
    if (nowMs - Date.parse(obs.observedAt) <= MAX_READING_AGE_MS) {
      recent.push(obs);
    } else {
      unavailable.push({ stationId: obs.stationId, stationName: obs.stationName });
    }
  }
  return {
    ...observations,
    stations: recent,
    unavailableStations: unavailable,
  };
}

function indexStationElements(
  data: Array<AwdbElementSeries | null> | undefined,
): Map<string, AwdbElementSeries> {
  const byCode = new Map<string, AwdbElementSeries>();
  if (!data) return byCode;
  for (const entry of data) {
    const code = entry?.stationElement?.elementCode?.toUpperCase();
    if (code && !byCode.has(code)) {
      byCode.set(code, entry!);
    }
  }
  return byCode;
}

function indexAwdbStations(
  raw: Array<AwdbStationPayload | null> | null,
): Map<string, AwdbStationPayload> {
  const byTriplet = new Map<string, AwdbStationPayload>();
  if (!raw) return byTriplet;
  for (const item of raw) {
    const triplet = item?.stationTriplet?.toUpperCase();
    if (triplet && !byTriplet.has(triplet)) {
      byTriplet.set(triplet, item!);
    }
  }
  return byTriplet;
}

function parseStationPayload(
  station: StationRef,
  payload: AwdbStationPayload | undefined,
  nowMs: number,
): SnotelObservation | null {
  if (!payload?.data?.length) return null;

  const elements = indexStationElements(payload.data);
  const offset = awdbUtcOffset(station.stationId);
  const snwd = despikeSnowDepthSeries(
    extractValidSeries(elements.get("SNWD"), resolveSnowDepthConverter, 0, offset),
  );
  const wteq = extractValidSeries(elements.get("WTEQ"), resolveSweConverter, 0, offset);
  const tobs = extractValidSeries(elements.get("TOBS"), resolveTempConverter, -60, offset);

  const latestDepth = snwd[snwd.length - 1];
  if (!latestDepth || nowMs - latestDepth.timestampMs > MAX_READING_AGE_MS) return null;

  const snowDepthCm = roundTo(latestDepth.value, 1);
  const depthGainSince = (hoursAgo: number): number | null => {
    const earlier = findNearestSeriesValue(
      snwd,
      latestDepth.timestampMs - hoursAgo * 3600_000,
      OBSERVATION_LOOKBACK_TOLERANCE_MS,
    );
    return earlier ? roundTo(Math.max(0, snowDepthCm - earlier.value), 1) : null;
  };
  // Other sensors must have reported around the same time to describe the same conditions
  const valueNearDepth = (series: SnotelTimestampedValue[]): number | null => {
    const nearest = findNearestSeriesValue(
      series,
      latestDepth.timestampMs,
      OBSERVATION_LOOKBACK_TOLERANCE_MS,
    );
    return nearest ? roundTo(nearest.value, 1) : null;
  };

  const snow24hCm = depthGainSince(24);
  const gain72hCm = depthGainSince(72);
  const measured: Record<StationReadingField, number | null> = {
    sweMm: valueNearDepth(wteq),
    snow24hCm,
    snow72hCm: gain72hCm === null ? null : Math.max(snow24hCm ?? 0, gain72hCm),
    tempC: valueNearDepth(tobs),
  };
  const missing = StationReadingFieldSchema.options.filter((field) => measured[field] === null);

  return {
    stationId: station.stationId,
    stationName: station.name,
    network: station.network,
    elevationM: station.elevationM,
    observedAt: new Date(latestDepth.timestampMs).toISOString(),
    snowDepthCm,
    sweMm: measured.sweMm ?? MISSING_PLACEHOLDER,
    snow24hCm: measured.snow24hCm ?? MISSING_PLACEHOLDER,
    snow72hCm: measured.snow72hCm ?? MISSING_PLACEHOLDER,
    tempC: measured.tempC ?? MISSING_PLACEHOLDER,
    ...(snowDepthCm > 0 && measured.sweMm
      ? { densityPct: roundTo(clamp((measured.sweMm / (snowDepthCm * 10)) * 100, 0, 100), 1) }
      : {}),
    ...(missing.length > 0 ? { missing } : {}),
  };
}

async function fetchAwdbPayload(
  snotelStations: StationRef[],
  beginDate: Date,
  endDate: Date,
  fetchFn: FetcherLike,
): Promise<Array<AwdbStationPayload | null>> {
  const triplets = snotelStations.map((s) => s.stationId).join(",");

  const url = new URL(AWDB_DATA_URL);
  url.searchParams.set("stationTriplets", triplets);
  url.searchParams.set("elements", "SNWD,WTEQ,TOBS");
  url.searchParams.set("duration", "HOURLY");
  url.searchParams.set("beginDate", formatDateYmd(beginDate));
  // A date-only endDate means 00:00 of that day, so ask for the following day
  url.searchParams.set("endDate", formatDateYmd(new Date(endDate.getTime() + 24 * 3600_000)));

  const response = await fetchFn(url.toString(), {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(SNOTEL_TIMEOUT_MS),
  });

  if (!response.ok) {
    throw new Error(`AWDB HTTP ${response.status}`);
  }

  const raw = (await response.json()) as Array<AwdbStationPayload | null>;
  if (!Array.isArray(raw)) {
    throw new Error("Invalid AWDB payload shape");
  }

  return raw;
}

/**
 * Fetches timestamp-indexed SNOTEL hourly series for all SNOTEL stations of a resort
 * over `[beginDate, endDate]`. Returns `null` if the upstream request fails.
 */
export async function fetchSnotelHourlySeries(
  resort: Resort,
  options: { beginDate: Date; endDate: Date; fetchFn?: FetcherLike },
): Promise<SnotelStationHourlySeries[] | null> {
  const snotelStations = resort.stations.filter(isSnotelStation);
  if (snotelStations.length === 0) {
    return [];
  }

  const fetchFn: FetcherLike = options.fetchFn ?? fetch;
  try {
    const raw = await fetchAwdbPayload(snotelStations, options.beginDate, options.endDate, fetchFn);
    const stationsByTriplet = indexAwdbStations(raw);
    const out: SnotelStationHourlySeries[] = [];
    for (const station of snotelStations) {
      const payload = stationsByTriplet.get(station.stationId.toUpperCase());
      if (!payload?.data?.length) continue;

      const elements = indexStationElements(payload.data);
      const offset = awdbUtcOffset(station.stationId);
      out.push({
        station,
        snwdCm: extractValidSeries(elements.get("SNWD"), resolveSnowDepthConverter, 0, offset),
        wteqMm: extractValidSeries(elements.get("WTEQ"), resolveSweConverter, 0, offset),
        tobsC: extractValidSeries(elements.get("TOBS"), resolveTempConverter, -60, offset),
      });
    }
    return out;
  } catch {
    return null;
  }
}

/**
 * Reads current station observations. `live` is false when the station network could not be read,
 * in which case every station is listed as unavailable; a station that is merely silent is listed
 * the same way in a live answer.
 */
export async function fetchResortObservations(
  resort: Resort,
  options?: { fetchFn?: FetcherLike; now?: Date },
): Promise<{ observations: ObservationsResponse; live: boolean }> {
  const now = options?.now ?? new Date();
  const snotelStations = resort.stations.filter(isSnotelStation);
  const fetchFn: FetcherLike = options?.fetchFn ?? fetch;
  const beginDate = new Date(now.getTime() - 4 * 24 * 60 * 60 * 1000);

  let raw: Array<AwdbStationPayload | null> | null = [];
  if (snotelStations.length > 0) {
    try {
      raw = await fetchAwdbPayload(snotelStations, beginDate, now, fetchFn);
    } catch {
      raw = null;
    }
  }

  const stationsByTriplet = indexAwdbStations(raw);
  const stations: SnotelObservation[] = [];
  const unavailableStations: UnavailableStation[] = [];
  for (const station of snotelStations) {
    const payload = stationsByTriplet.get(station.stationId.toUpperCase());
    const parsed = parseStationPayload(station, payload, now.getTime());
    if (parsed) {
      stations.push(parsed);
    } else {
      unavailableStations.push({ stationId: station.stationId, stationName: station.name });
    }
  }

  const observations: ObservationsResponse = {
    resortSlug: resort.slug,
    resortName: resort.name,
    stations,
    updatedAt: now.toISOString(),
    ...(unavailableStations.length > 0 ? { unavailableStations } : {}),
  };

  return {
    observations,
    live: raw !== null,
  };
}
