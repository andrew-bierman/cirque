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

const DECIMAL_NUMBER_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i;

function parseOptionalNumber(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed.length > 0 && DECIMAL_NUMBER_RE.test(trimmed)) {
      const parsed = Number(trimmed);
      if (Number.isFinite(parsed)) {
        return parsed;
      }
    }
  }
  return undefined;
}

// Mirrors the bounds enforced by GET /v1/forecast/point
// (apps/api/src/routes/point-forecast.ts); values outside them are a 400 there,
// so they are dropped here and the API defaults apply instead.
const MIN_POINT_ELEVATION_M = -500;
const MAX_POINT_ELEVATION_M = 9000;
const MAX_TIMEZONE_LENGTH = 100;
const MAX_NAME_LENGTH = 100;
const MAX_REGION_LENGTH = 128;
const MAX_COUNTRY_LENGTH = 64;
const MAX_LABEL_LENGTH = {
  name: MAX_NAME_LENGTH,
  region: MAX_REGION_LENGTH,
  country: MAX_COUNTRY_LENGTH,
} as const;

const MAX_VALID_TIMEZONE_CACHE_ENTRIES = 128;
const validTimezoneCache = new Map<string, boolean>();

function isValidPointTimezone(timezone: string): boolean {
  if (timezone === "auto") {
    return true;
  }
  if (timezone.length === 0 || timezone.length > MAX_TIMEZONE_LENGTH) {
    return false;
  }
  const cached = validTimezoneCache.get(timezone);
  if (cached !== undefined) {
    validTimezoneCache.delete(timezone);
    validTimezoneCache.set(timezone, cached);
    return cached;
  }
  let valid: boolean;
  try {
    new Intl.DateTimeFormat(undefined, { timeZone: timezone });
    valid = true;
  } catch {
    valid = false;
  }
  while (validTimezoneCache.size >= MAX_VALID_TIMEZONE_CACHE_ENTRIES) {
    const oldestKey = validTimezoneCache.keys().next().value;
    if (oldestKey === undefined) break;
    validTimezoneCache.delete(oldestKey);
  }
  validTimezoneCache.set(timezone, valid);
  return valid;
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
    if (
      elevationM !== undefined &&
      elevationM >= MIN_POINT_ELEVATION_M &&
      elevationM <= MAX_POINT_ELEVATION_M
    ) {
      result.elevationM = Math.round(elevationM);
    } else if (search.elevationM !== undefined) {
      // TanStack Router builds match.search as { ...rawUrlSearch, ...validated }, so a
      // rejected value has to be overridden explicitly or Route.useSearch() still
      // returns the raw one.
      result.elevationM = undefined;
    }
    for (const key of ["name", "region", "country"] as const) {
      const label = parseOptionalString(search[key]);
      if (label && label.length <= MAX_LABEL_LENGTH[key]) result[key] = label;
    }
    const timezone = parseOptionalString(search.timezone);
    if (timezone && isValidPointTimezone(timezone)) {
      result.timezone = timezone;
    } else if (search.timezone !== undefined) {
      // Same raw-search pass-through as elevationM above.
      result.timezone = undefined;
    }
    for (const key of ["name", "region", "country"] as const) {
      if (search[key] !== undefined && result[key] === undefined) result[key] = undefined;
    }
  } else {
    // Same pass-through: without this a junk `lat` reaches `.toFixed()` and a numeric
    // `name` reaches `.trim()`.
    for (const key of ["lat", "lon", "elevationM", "name", "region", "country", "timezone"] as const) {
      if (search[key] !== undefined) result[key] = undefined;
    }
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
    // The API resolves "auto" from the coordinates; UTC would shift every hour and day label
    timezone: search.timezone ?? "auto",
    isCurated: false,
  };
}
