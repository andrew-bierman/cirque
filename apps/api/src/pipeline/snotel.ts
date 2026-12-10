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
  values?: AwdbValuePoint[];
}

interface AwdbStationPayload {
  stationTriplet?: string;
  data?: AwdbElementSeries[];
}

function formatDateYmd(date: Date): string {
  return date.toISOString().slice(0, 10);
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
  minValidValue = -80,
): Array<{ date: string; value: number }> {
  if (!series?.values?.length) return [];
  const unit = series.stationElement?.storedUnitCode ?? series.stationElement?.originalUnitCode;
  const out: Array<{ date: string; value: number }> = [];
  for (const pt of series.values) {
    if (pt.value === null || !Number.isFinite(pt.value) || pt.value <= -99) continue;
    const converted = converter(pt.value, unit);
    if (converted < minValidValue) continue;
    out.push({ date: pt.date, value: converted });
  }
  return out;
}

function toIsoTimestamp(rawDate: string | undefined, fallbackIso: string): string {
  if (!rawDate) return fallbackIso;
  const normalized = rawDate.includes("T") ? rawDate : rawDate.replace(" ", "T");
  const parsed = new Date(normalized.endsWith("Z") ? normalized : `${normalized}Z`);
  return Number.isNaN(parsed.getTime()) ? fallbackIso : parsed.toISOString();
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
    payload.data?.find((d) => d.stationElement?.elementCode?.toUpperCase() === code);

  const snwd = extractValidSeries(findSeries("SNWD"), convertSnowDepthToCm, 0);
  const wteq = extractValidSeries(findSeries("WTEQ"), convertSweToMm, 0);
  const tobs = extractValidSeries(findSeries("TOBS"), convertTempToC, -60);

  if (snwd.length === 0 && wteq.length === 0 && tobs.length === 0) {
    return null;
  }

  const latestDepth = snwd.length > 0 ? snwd[snwd.length - 1] : undefined;
  const snowDepthCm = latestDepth ? roundTo(Math.max(0, latestDepth.value), 1) : 0;

  const idx24h = Math.max(0, snwd.length - 25);
  const idx72h = Math.max(0, snwd.length - 73);
  const depth24hAgo = snwd[idx24h]?.value ?? snowDepthCm;
  const depth72hAgo = snwd[idx72h]?.value ?? snowDepthCm;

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

  const observedAt = toIsoTimestamp(
    latestDepth?.date ?? latestSwe?.date ?? latestTemp?.date,
    nowIso,
  );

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
  const endDate = formatDateYmd(now);
  const beginDate = formatDateYmd(new Date(now.getTime() - 4 * 24 * 60 * 60 * 1000));
  const triplets = snotelStations.map((s) => s.stationId).join(",");

  const url = new URL(AWDB_DATA_URL);
  url.searchParams.set("stationTriplets", triplets);
  url.searchParams.set("elements", "SNWD,WTEQ,TOBS");
  url.searchParams.set("duration", "HOURLY");
  url.searchParams.set("beginDate", beginDate);
  url.searchParams.set("endDate", endDate);

  try {
    const response = await fetchFn(url.toString(), {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(SNOTEL_TIMEOUT_MS),
    });

    if (!response.ok) {
      throw new Error(`AWDB HTTP ${response.status}`);
    }

    const raw = (await response.json()) as AwdbStationPayload[];
    if (!Array.isArray(raw)) {
      throw new Error("Invalid AWDB payload shape");
    }

    const stations: SnotelObservation[] = [];
    let anyLive = false;

    for (const station of snotelStations) {
      const payload = raw.find(
        (item) => item.stationTriplet?.toUpperCase() === station.stationId.toUpperCase(),
      );
      const parsed = parseStationPayload(station, payload, nowIso);
      if (parsed) {
        stations.push(parsed);
        anyLive = true;
      } else {
        stations.push(buildFallbackStationObservation(station, nowIso));
      }
    }

    return {
      observations: ObservationsResponseSchema.parse({
        resortSlug: resort.slug,
        resortName: resort.name,
        stations,
        updatedAt: nowIso,
      }),
      live: anyLive,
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
