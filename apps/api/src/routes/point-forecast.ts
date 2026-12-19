import { ResortSchema } from "@cirque/contracts";
import { Elysia, status, t } from "elysia";
import { getOrFetchForecast } from "../pipeline/service";
import type { RuntimeDeps } from "../types";
import { getRequestRuntime, getWaitUntil } from "./runtime";

const METERS_TO_FEET = 3.28084;
const EDGE_CACHE_CONTROL = "public, max-age=300, s-maxage=1800";
const MAX_POINT_NAME_LENGTH = 100;
const MAX_TIMEZONE_LENGTH = 100;

function isValidTimezone(tz: string): boolean {
  if (tz === "auto") return true;
  if (tz.length === 0 || tz.length > MAX_TIMEZONE_LENGTH) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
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
  const value = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(value) || value < min || value > max) return null;
  return value;
}

function isWithinConus(lat: number, lon: number): boolean {
  return lat >= 24 && lat <= 50 && lon >= -125 && lon <= -66;
}

/**
 * Creates the arbitrary point-forecast router (`GET /v1/forecast/point`).
 */
export function createPointForecastRouter(deps?: RuntimeDeps) {
  return new Elysia({ prefix: "/v1/forecast", aot: false }).get(
    "/point",
    async ({ query, set }) => {
      const lat = parseBoundedNumber(query.lat, -90, 90);
      if (lat === null) {
        return status(400, { error: "Invalid or missing 'lat' parameter (-90..90)" });
      }

      const lon = parseBoundedNumber(query.lon, -180, 180);
      if (lon === null) {
        return status(400, { error: "Invalid or missing 'lon' parameter (-180..180)" });
      }

      const rawElevation = query.elevationM;
      let elevationM = 2400;
      if (
        rawElevation !== undefined &&
        (typeof rawElevation === "number" || rawElevation.trim() !== "")
      ) {
        const parsedElevation = parseBoundedNumber(rawElevation, -500, 9000);
        if (parsedElevation === null) {
          return status(400, { error: "Invalid 'elevationM' parameter (-500..9000)" });
        }
        elevationM = parsedElevation;
      }

      const rawName = query.name?.trim();
      if (rawName !== undefined && rawName.length > MAX_POINT_NAME_LENGTH) {
        return status(400, {
          error: `Invalid 'name' parameter (max ${MAX_POINT_NAME_LENGTH} characters)`,
        });
      }
      const name = rawName || "Custom Peak";

      const timezone = query.timezone?.trim() || "auto";
      if (!isValidTimezone(timezone)) {
        return status(400, {
          error: "Invalid 'timezone' parameter (expected IANA timezone or 'auto')",
        });
      }

      const baseElevM = Math.max(0, Math.round(elevationM - 400));
      const midElevM = Math.round(elevationM);
      const summitElevM = Math.round(elevationM + 450);

      const snappedLat = Math.round(lat * 50) / 50;
      const snappedLon = Math.round(lon * 50) / 50;

      const syntheticResort = ResortSchema.parse({
        slug: `point-${snappedLat.toFixed(2)}-${snappedLon.toFixed(2)}`,
        name,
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
            label: `${name} Base`,
            elevationM: baseElevM,
            elevationFt: Math.round(baseElevM * METERS_TO_FEET),
          },
          mid: {
            key: "mid",
            label: `${name} Mid`,
            elevationM: midElevM,
            elevationFt: Math.round(midElevM * METERS_TO_FEET),
          },
          summit: {
            key: "summit",
            label: `${name} Summit`,
            elevationM: summitElevM,
            elevationFt: Math.round(summitElevM * METERS_TO_FEET),
          },
        },
        stations: [],
      });

      const { env } = getRequestRuntime();
      const refresh = query.refresh === "true" || query.refresh === true;

      const forecast = await getOrFetchForecast(syntheticResort, env, {
        refresh,
        fetchFn: deps?.fetchFn,
        waitUntil: getWaitUntil(),
      });
      set.headers["Cache-Control"] =
        forecast.provenance.cacheStatus === "fallback" ? "no-store" : EDGE_CACHE_CONTROL;

      return forecast;
    },
    {
      query: t.Object({
        lat: t.Optional(t.Union([t.String(), t.Number()])),
        lon: t.Optional(t.Union([t.String(), t.Number()])),
        elevationM: t.Optional(t.Union([t.String(), t.Number()])),
        name: t.Optional(t.String({ maxLength: 128 })),
        timezone: t.Optional(t.String({ maxLength: 128 })),
        refresh: t.Optional(t.Union([t.String(), t.Boolean()])),
      }),
    },
  );
}
