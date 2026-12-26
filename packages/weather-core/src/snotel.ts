import {
  type ObservationsResponse,
  ObservationsResponseSchema,
  type Resort,
  type SnotelObservation,
  type StationRef,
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

function formatDateYmd(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/** AWDB reports SNOTEL data in station standard time: Alaska UTC-9, elsewhere UTC-8. */
function awdbUtcOffset(stationId: string): string {
  return stationId.split(":")[1]?.toUpperCase() === "AK" ? "-09:00" : "-08:00";
}

function parseAwdbTimestampMs(rawDate: unknown, utcOffset: string): number {
  if (typeof rawDate !== "string" || !rawDate) return Number.NaN;
  let normalized = rawDate.includes("T") ? rawDate : rawDate.replace(" ", "T");
  if (!normalized.includes("T")) normalized = `${normalized}T00:00`;
  const withZone =
    normalized.endsWith("Z") || /[+-]\d{2}:?\d{2}$/.test(normalized)
      ? normalized
      : `${normalized}${utcOffset}`;
  return Date.parse(withZone);
}

function convertSnowDepthToCm(value: number, unitCode?: string): number {
  const unit = (unitCode ?? "in").toLowerCase();
  if (unit === "cm") return value;
  if (unit === "m") return value * 100;
  if (unit === "mm") return value / 10;
  return value * 2.54;
}

function convertSweToMm(value: number, unitCode?: string): number {
  const unit = (unitCode ?? "in").toLowerCase();
  if (unit === "mm") return value;
  if (unit === "cm") return value * 10;
  if (unit === "m") return value * 1000;
  return value * 25.4;
}

function convertTempToC(value: number, unitCode?: string): number {
  const unit = (unitCode ?? "degf").toLowerCase();
  if (unit === "degc" || unit === "c" || unit === "celsius") return value;
  return ((value - 32) * 5) / 9;
}

function extractValidSeries(
  series: AwdbElementSeries | undefined,
  converter: (val: number, unit?: string) => number,
  minValidValue: number,
  utcOffset: string,
): SnotelTimestampedValue[] {
  if (!series?.values?.length) return [];
  const unit = series.stationElement?.storedUnitCode ?? series.stationElement?.originalUnitCode;
  const out: SnotelTimestampedValue[] = [];
  for (const pt of series.values) {
    if (!pt || pt.value === null || !Number.isFinite(pt.value) || pt.value <= -99) continue;
    const timestampMs = parseAwdbTimestampMs(pt.date, utcOffset);
    if (!Number.isFinite(timestampMs)) continue;
    const converted = converter(pt.value, unit);
    if (converted < minValidValue) continue;
    out.push({ timestampMs, value: converted });
  }
  out.sort((a, b) => a.timestampMs - b.timestampMs);
  return out;
}

/**
 * Finds the point in a timestamp-sorted series closest to `targetMs` within `maxOffsetMs`.
 */
export function findNearestSeriesValue(
  series: SnotelTimestampedValue[],
  targetMs: number,
  maxOffsetMs = DEFAULT_BOUNDARY_TOLERANCE_MS,
): SnotelTimestampedValue | null {
  if (series.length === 0 || !Number.isFinite(targetMs)) return null;
  let best: SnotelTimestampedValue | null = null;
  let bestDiff = Number.POSITIVE_INFINITY;
  for (const pt of series) {
    const diff = Math.abs(pt.timestampMs - targetMs);
    if (diff <= maxOffsetMs && diff < bestDiff) {
      best = pt;
      bestDiff = diff;
    }
  }
  return best;
}

/**
 * Computes net snow depth change (cm) over `[windowStartMs, windowEndMs]` using timestamp lookup.
 * Returns `null` when either boundary lacks telemetry within `maxOffsetMs`.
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
  const startPt = findNearestSeriesValue(snwdCm, windowStartMs, maxOffsetMs);
  const endPt = findNearestSeriesValue(snwdCm, windowEndMs, maxOffsetMs);
  if (!startPt || !endPt || endPt.timestampMs <= startPt.timestampMs) {
    return null;
  }
  return roundTo(Math.max(0, endPt.value - startPt.value), 2);
}

function buildFallbackStationObservation(station: StationRef, nowIso: string): SnotelObservation {
  const elevKm = station.elevationM / 1000;
  const baseDepth = Math.round(95 + elevKm * 28);
  const sweMm = Math.round(baseDepth * 2.6);
  const densityPct = roundTo(clamp((sweMm / (baseDepth * 10)) * 100, 5, 65), 1);
  return {
    stationId: station.stationId,
    stationName: station.name,
    network: station.network,
    elevationM: station.elevationM,
    observedAt: nowIso,
    snowDepthCm: baseDepth,
    sweMm,
    snow24hCm: 0,
    snow72hCm: 0,
    tempC: roundTo(-2.5 - (elevKm - 2.0) * 5.8, 1),
    densityPct,
  };
}

function parseStationPayload(
  station: StationRef,
  payload: AwdbStationPayload | undefined,
  nowIso: string,
): SnotelObservation | null {
  if (!payload?.data?.length) return null;

  const findSeries = (code: string): AwdbElementSeries | undefined =>
    payload.data?.find((d) => d?.stationElement?.elementCode?.toUpperCase() === code) ?? undefined;

  const offset = awdbUtcOffset(station.stationId);
  const snwd = extractValidSeries(findSeries("SNWD"), convertSnowDepthToCm, 0, offset);
  const wteq = extractValidSeries(findSeries("WTEQ"), convertSweToMm, 0, offset);
  const tobs = extractValidSeries(findSeries("TOBS"), convertTempToC, -60, offset);

  if (snwd.length === 0 && wteq.length === 0 && tobs.length === 0) {
    return null;
  }

  const latestDepth = snwd.length > 0 ? snwd[snwd.length - 1] : undefined;
  const snowDepthCm = latestDepth ? roundTo(Math.max(0, latestDepth.value), 1) : 0;

  const depth24hPt = latestDepth
    ? findNearestSeriesValue(
        snwd,
        latestDepth.timestampMs - 24 * 3600_000,
        OBSERVATION_LOOKBACK_TOLERANCE_MS,
      )
    : null;
  const depth72hPt = latestDepth
    ? findNearestSeriesValue(
        snwd,
        latestDepth.timestampMs - 72 * 3600_000,
        OBSERVATION_LOOKBACK_TOLERANCE_MS,
      )
    : null;
  const depth24hAgo = depth24hPt?.value ?? snowDepthCm;
  const depth72hAgo = depth72hPt?.value ?? snowDepthCm;

  const snow24hCm = roundTo(Math.max(0, snowDepthCm - depth24hAgo), 1);
  const snow72hCm = roundTo(Math.max(snow24hCm, snowDepthCm - depth72hAgo), 1);

  const latestSwe = wteq.length > 0 ? wteq[wteq.length - 1] : undefined;
  const sweMm = latestSwe ? roundTo(Math.max(0, latestSwe.value), 1) : 0;

  const latestTemp = tobs.length > 0 ? tobs[tobs.length - 1] : undefined;
  const tempC = latestTemp ? roundTo(latestTemp.value, 1) : -4.0;

  const densityPct =
    snowDepthCm > 0 && sweMm > 0
      ? roundTo(clamp((sweMm / (snowDepthCm * 10)) * 100, 0, 100), 1)
      : undefined;

  const latestTs = latestDepth?.timestampMs ?? latestSwe?.timestampMs ?? latestTemp?.timestampMs;
  const observedAt = latestTs !== undefined ? new Date(latestTs).toISOString() : nowIso;

  return {
    stationId: station.stationId,
    stationName: station.name,
    network: station.network,
    elevationM: station.elevationM,
    observedAt,
    snowDepthCm,
    sweMm,
    snow24hCm,
    snow72hCm,
    tempC,
    ...(densityPct !== undefined ? { densityPct } : {}),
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
  const snotelStations = resort.stations.filter((s) => s.network === "SNOTEL");
  if (snotelStations.length === 0) {
    return [];
  }

  const fetchFn: FetcherLike = options.fetchFn ?? fetch;
  try {
    const raw = await fetchAwdbPayload(snotelStations, options.beginDate, options.endDate, fetchFn);
    const out: SnotelStationHourlySeries[] = [];
    for (const station of snotelStations) {
      const payload = raw.find(
        (item) => item?.stationTriplet?.toUpperCase() === station.stationId.toUpperCase(),
      );
      if (!payload?.data?.length) continue;

      const findSeries = (code: string): AwdbElementSeries | undefined =>
        payload.data?.find((d) => d?.stationElement?.elementCode?.toUpperCase() === code) ??
        undefined;

      const offset = awdbUtcOffset(station.stationId);
      out.push({
        station,
        snwdCm: extractValidSeries(findSeries("SNWD"), convertSnowDepthToCm, 0, offset),
        wteqMm: extractValidSeries(findSeries("WTEQ"), convertSweToMm, 0, offset),
        tobsC: extractValidSeries(findSeries("TOBS"), convertTempToC, -60, offset),
      });
    }
    return out;
  } catch {
    return null;
  }
}

export async function fetchResortObservations(
  resort: Resort,
  options?: { fetchFn?: FetcherLike; now?: Date },
): Promise<{ observations: ObservationsResponse; live: boolean }> {
  const now = options?.now ?? new Date();
  const nowIso = now.toISOString();
  const snotelStations = resort.stations.filter((s) => s.network === "SNOTEL");

  if (snotelStations.length === 0) {
    return {
      observations: ObservationsResponseSchema.parse({
        resortSlug: resort.slug,
        resortName: resort.name,
        stations: [],
        updatedAt: nowIso,
      }),
      live: true,
    };
  }

  const fetchFn: FetcherLike = options?.fetchFn ?? fetch;
  const beginDate = new Date(now.getTime() - 4 * 24 * 60 * 60 * 1000);

  try {
    const raw = await fetchAwdbPayload(snotelStations, beginDate, now, fetchFn);

    const stations: SnotelObservation[] = [];
    let allLive = true;

    for (const station of snotelStations) {
      const payload = raw.find(
        (item) => item?.stationTriplet?.toUpperCase() === station.stationId.toUpperCase(),
      );
      const parsed = parseStationPayload(station, payload ?? undefined, nowIso);
      if (parsed) {
        stations.push(parsed);
      } else {
        stations.push(buildFallbackStationObservation(station, nowIso));
        allLive = false;
      }
    }

    return {
      observations: ObservationsResponseSchema.parse({
        resortSlug: resort.slug,
        resortName: resort.name,
        stations,
        updatedAt: nowIso,
      }),
      live: allLive,
    };
  } catch {
    return {
      observations: ObservationsResponseSchema.parse({
        resortSlug: resort.slug,
        resortName: resort.name,
        stations: snotelStations.map((s) => buildFallbackStationObservation(s, nowIso)),
        updatedAt: nowIso,
      }),
      live: false,
    };
  }
}
