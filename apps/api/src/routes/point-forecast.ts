import type { ForecastResponse, Resort } from "@cirque/contracts";
import { Elysia, t } from "elysia";
import { getOrFetchForecast } from "../pipeline/service";
import type { RuntimeDeps } from "../types";
import {
  errorResponse,
  markImmutableJsonPayload,
  respondWithConditionalJson,
} from "./http-cache";
import { parseDecimalNumber } from "./query-number";
import { getRequestRuntime, getWaitUntil } from "./runtime";

const METERS_TO_FEET = 3.28084;
const EDGE_CACHE_CONTROL = "public, max-age=300, s-maxage=1800";
const CANONICAL_POINT_NAME = "Custom Peak";
const MAX_POINT_NAME_LENGTH = 100;
const MAX_TIMEZONE_LENGTH = 100;
const MAX_VALID_TIMEZONE_CACHE = 128;
const MAX_INVALID_TIMEZONE_CACHE = 64;
const MAX_STAMPED_VARIANTS_PER_FORECAST = 16;

// WeakMap keyed by the underlying cached ForecastResponse so custom-named point variants
// reuse pre-serialized JSON & SHA-256 ETags while auto-expiring on every refresh/eviction.
const stampedPointForecastCache = new WeakMap<ForecastResponse, Map<string, ForecastResponse>>();

const validTimezoneCache = new Set<string>([
  "auto",
  "UTC",
  "America/Denver",
  "America/Los_Angeles",
  "America/New_York",
  "America/Anchorage",
  "America/Vancouver",
  "Europe/Zurich",
  "Europe/Paris",
  "Europe/Vienna",
  "Asia/Tokyo",
  "Pacific/Auckland",
]);
const invalidTimezoneCache = new Set<string>();

function addBoundedSetEntry(set: Set<string>, value: string, maxSize: number): void {
  if (set.size >= maxSize) {
    const oldest = set.values().next().value;
    if (oldest !== undefined) set.delete(oldest);
  }
  set.add(value);
}

export function isValidTimezone(tz: string): boolean {
  if (tz.length === 0 || tz.length > MAX_TIMEZONE_LENGTH) return false;
  if (validTimezoneCache.has(tz)) return true;
  if (invalidTimezoneCache.has(tz)) return false;
  try {
    new Intl.DateTimeFormat(undefined, { timeZone: tz });
    addBoundedSetEntry(validTimezoneCache, tz, MAX_VALID_TIMEZONE_CACHE);
    return true;
  } catch {
    addBoundedSetEntry(invalidTimezoneCache, tz, MAX_INVALID_TIMEZONE_CACHE);
    return false;
  }
}

function parseBoundedNumber(
  raw: string | number | undefined,
  min: number,
  max: number,
): number | null {
  if (raw === undefined) return null;
  if (typeof raw === "string" && raw.trim() === "") return null;
  const value = parseDecimalNumber(raw);
  if (!Number.isFinite(value) || value < min || value > max) return null;
  return value;
}

function isWithinConus(lat: number, lon: number): boolean {
  return lat >= 24 && lat <= 50 && lon >= -125 && lon <= -66;
}

export function buildPointForecastCacheKey(params: {
  lat: number;
  lon: number;
  elevationM: number;
  timezone: string;
  name?: string;
}): string {
  const snappedLat = Math.round(params.lat * 50) / 50 || 0;
  const snappedLon = Math.round(params.lon * 50) / 50 || 0;
  const snappedElevM = Math.round(Math.max(0, Math.round(params.elevationM)) / 50) * 50 || 0;
  return `point-${snappedLat.toFixed(2)}-${snappedLon.toFixed(2)}:e${snappedElevM}:${encodeURIComponent(params.timezone)}`;
}

function applyRequestedPointMetadata(
  forecast: ForecastResponse,
  requestedName: string,
  requestedRegion: string,
): ForecastResponse {
  if (forecast.resortName === requestedName && forecast.region === requestedRegion) {
    return forecast;
  }

  let variants = stampedPointForecastCache.get(forecast);
  const variantKey = `${requestedName}\0${requestedRegion}`;
  const cachedVariant = variants?.get(variantKey);
  if (cachedVariant) {
    return cachedVariant;
  }

  const cachedMidLabel = `${forecast.resortName} Mid`;
  const requestedMidLabel = `${requestedName} Mid`;
  const headline =
    forecast.resortName !== requestedName && forecast.briefing.headline.includes(cachedMidLabel)
      ? forecast.briefing.headline.replaceAll(cachedMidLabel, () => requestedMidLabel)
      : forecast.briefing.headline;
  const stamped: ForecastResponse = {
    ...forecast,
    resortName: requestedName,
    region: requestedRegion,
    briefing: {
      ...forecast.briefing,
      headline,
    },
  };
  markImmutableJsonPayload(stamped);

  if (!variants) {
    variants = new Map();
    stampedPointForecastCache.set(forecast, variants);
  } else if (variants.size >= MAX_STAMPED_VARIANTS_PER_FORECAST) {
    const oldestKey = variants.keys().next().value;
    if (oldestKey !== undefined) {
      variants.delete(oldestKey);
    }
  }
  variants.set(variantKey, stamped);
  return stamped;
}

/**
 * Creates the arbitrary point-forecast router (`GET /v1/forecast/point`).
 */
export function createPointForecastRouter(deps?: RuntimeDeps) {
  return new Elysia({ prefix: "/v1/forecast", aot: false }).get(
    "/point",
    async ({ query, request, set }) => {
      const lat = parseBoundedNumber(query.lat, -90, 90);
      if (lat === null) {
        return errorResponse(set, 400, { error: "Invalid or missing 'lat' parameter (-90..90)" });
      }

      const lon = parseBoundedNumber(query.lon, -180, 180);
      if (lon === null) {
        return errorResponse(set, 400, { error: "Invalid or missing 'lon' parameter (-180..180)" });
      }

      const rawElevation = query.elevationM;
      let elevationM = 2400;
      if (
        rawElevation !== undefined &&
        (typeof rawElevation === "number" || rawElevation.trim() !== "")
      ) {
        const parsedElevation = parseBoundedNumber(rawElevation, -500, 9000);
        if (parsedElevation === null) {
          return errorResponse(set, 400, { error: "Invalid 'elevationM' parameter (-500..9000)" });
        }
        elevationM = parsedElevation;
      }

      const rawName = query.name?.trim();
      if (rawName !== undefined && rawName.length > MAX_POINT_NAME_LENGTH) {
        return errorResponse(set, 400, {
          error: `Invalid 'name' parameter (max ${MAX_POINT_NAME_LENGTH} characters)`,
        });
      }
      const name = rawName || CANONICAL_POINT_NAME;

      const timezone = query.timezone?.trim() || "auto";
      if (!isValidTimezone(timezone)) {
        return errorResponse(set, 400, {
          error: "Invalid 'timezone' parameter (expected IANA timezone or 'auto')",
        });
      }

      const midElevM = Math.max(0, Math.round(elevationM));
      const baseElevM = Math.max(0, midElevM - 400);
      const summitElevM = midElevM + 450;

      const snappedLat = Math.round(lat * 50) / 50 || 0;
      const snappedLon = Math.round(lon * 50) / 50 || 0;
      const cacheKey = buildPointForecastCacheKey({
        lat,
        lon,
        elevationM: midElevM,
        timezone,
      });

      const region = query.region?.trim() || "Custom Point";

      const syntheticResort: Resort = {
        slug: `point-${snappedLat.toFixed(2)}-${snappedLon.toFixed(2)}`,
        name: CANONICAL_POINT_NAME,
        region: "Custom Point",
        country: isWithinConus(lat, lon) ? "US" : "INTL",
        timezone,
        latitude: lat,
        longitude: lon,
        primaryAspect: "N",
        featured: false,
        bands: {
          base: {
            key: "base",
            label: `${CANONICAL_POINT_NAME} Base`,
            elevationM: baseElevM,
            elevationFt: Math.round(baseElevM * METERS_TO_FEET),
          },
          mid: {
            key: "mid",
            label: `${CANONICAL_POINT_NAME} Mid`,
            elevationM: midElevM,
            elevationFt: Math.round(midElevM * METERS_TO_FEET),
          },
          summit: {
            key: "summit",
            label: `${CANONICAL_POINT_NAME} Summit`,
            elevationM: summitElevM,
            elevationFt: Math.round(summitElevM * METERS_TO_FEET),
          },
        },
        stations: [],
      };

      const { env } = getRequestRuntime();
      const refresh = query.refresh === "true" || query.refresh === true;

      const rawForecast = await getOrFetchForecast(syntheticResort, env, {
        refresh,
        fetchFn: deps?.fetchFn,
        waitUntil: getWaitUntil(),
        cacheKey,
        recordRun: false,
        persistToR2: false,
      });
      const forecast = applyRequestedPointMetadata(rawForecast, name, region);
      const cacheControl =
        forecast.provenance.cacheStatus === "stale" ? "no-store" : EDGE_CACHE_CONTROL;

      return respondWithConditionalJson({
        request,
        set,
        payload: forecast,
        cacheControl,
      });
    },
    {
      query: t.Object({
        lat: t.Optional(t.Union([t.String(), t.Number()])),
        lon: t.Optional(t.Union([t.String(), t.Number()])),
        elevationM: t.Optional(t.Union([t.String(), t.Number()])),
        name: t.Optional(t.String({ maxLength: 128 })),
        region: t.Optional(t.String({ maxLength: 128 })),
        country: t.Optional(t.String({ maxLength: 64 })),
        timezone: t.Optional(t.String({ maxLength: 128 })),
        refresh: t.Optional(t.Union([t.String(), t.Boolean()])),
      }),
      detail: {
        summary: "Forecast for any point",
        description:
          "Model output only. When the weather models cannot be reached and no unexpired copy exists, the answer is 503 `forecast_unavailable` with `Retry-After`.",
      },
    },
  );
}
