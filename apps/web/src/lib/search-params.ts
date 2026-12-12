import type { ElevationBandKey, SearchLocationResult } from "@cirque/contracts";

export type AppTab = "dashboard" | "forecast" | "compare" | "map" | "accuracy";

export interface CirqueSearchParams {
  resort?: string;
  tab?: AppTab;
  band?: ElevationBandKey;
}

export interface ForecastSearchParams {
  band?: ElevationBandKey;
  lat?: number;
  lon?: number;
  elevationM?: number;
  name?: string;
  region?: string;
  country?: string;
  timezone?: string;
}

export interface ResortContextSearchParams {
  resort?: string;
}

const VALID_TABS = new Set<AppTab>(["dashboard", "forecast", "compare", "map", "accuracy"]);
const VALID_BANDS = new Set<ElevationBandKey>(["base", "mid", "summit"]);

function parseOptionalString(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function parseOptionalNumber(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }
  return undefined;
}

export function validateCirqueSearch(
  search: Record<string, unknown>,
): CirqueSearchParams {
  const rawResort = parseOptionalString(search.resort);
  const rawTab = parseOptionalString(search.tab);
  const rawBand = parseOptionalString(search.band);

  const result: CirqueSearchParams = {};
  if (rawResort) {
    result.resort = rawResort;
  }
  if (rawTab && VALID_TABS.has(rawTab as AppTab)) {
    result.tab = rawTab as AppTab;
  }
  if (rawBand && VALID_BANDS.has(rawBand as ElevationBandKey)) {
    result.band = rawBand as ElevationBandKey;
  }
  return result;
}

export function validateForecastSearch(
  search: Record<string, unknown>,
): ForecastSearchParams {
  const result: ForecastSearchParams = {};
  const rawBand = parseOptionalString(search.band);
  if (rawBand && VALID_BANDS.has(rawBand as ElevationBandKey)) {
    result.band = rawBand as ElevationBandKey;
  }

  const lat = parseOptionalNumber(search.lat);
  const lon = parseOptionalNumber(search.lon);
  if (
    lat !== undefined &&
    lon !== undefined &&
    lat >= -90 &&
    lat <= 90 &&
    lon >= -180 &&
    lon <= 180
  ) {
    result.lat = lat;
    result.lon = lon;
    const elevationM = parseOptionalNumber(search.elevationM);
    if (elevationM !== undefined) {
      result.elevationM = Math.round(elevationM);
    }
    const name = parseOptionalString(search.name);
    if (name) result.name = name;
    const region = parseOptionalString(search.region);
    if (region) result.region = region;
    const country = parseOptionalString(search.country);
    if (country) result.country = country;
    const timezone = parseOptionalString(search.timezone);
    if (timezone) result.timezone = timezone;
  }

  return result;
}

export function validateResortContextSearch(
  search: Record<string, unknown>,
): ResortContextSearchParams {
  const resort = parseOptionalString(search.resort);
  return resort ? { resort } : {};
}

export function pointLocationFromForecastSearch(
  search: ForecastSearchParams,
): SearchLocationResult | null {
  if (search.lat === undefined || search.lon === undefined) {
    return null;
  }
  return {
    name: search.name ?? `${search.lat.toFixed(2)}°, ${search.lon.toFixed(2)}°`,
    region: search.region ?? "Alpine",
    country: search.country ?? "",
    latitude: search.lat,
    longitude: search.lon,
    elevationM: search.elevationM ?? 2500,
    timezone: search.timezone ?? "UTC",
    isCurated: false,
  };
}
