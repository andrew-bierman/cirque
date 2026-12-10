import { ResortSchema } from "@cirque/contracts";
import { Hono } from "hono";
import { getOrFetchForecast } from "../pipeline/service";
import type { AppBindings, RuntimeDeps } from "../types";

const METERS_TO_FEET = 3.28084;

function parseBoundedNumber(raw: string | undefined, min: number, max: number): number | null {
  if (raw === undefined || raw.trim() === "") return null;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < min || value > max) return null;
  return value;
}

function isWithinConus(lat: number, lon: number): boolean {
  return lat >= 24 && lat <= 50 && lon >= -125 && lon <= -66;
}

/**
 * Creates the arbitrary point-forecast router (`GET /v1/forecast/point`).
 */
export function createPointForecastRouter(deps?: RuntimeDeps): Hono<AppBindings> {
  const router = new Hono<AppBindings>();

  router.get("/point", async (c) => {
    const lat = parseBoundedNumber(c.req.query("lat"), -90, 90);
    if (lat === null) {
      return c.json({ error: "Invalid or missing 'lat' parameter (-90..90)" }, 400);
    }

    const lon = parseBoundedNumber(c.req.query("lon"), -180, 180);
    if (lon === null) {
      return c.json({ error: "Invalid or missing 'lon' parameter (-180..180)" }, 400);
    }

    const rawElevation = c.req.query("elevationM");
    let elevationM = 2400;
    if (rawElevation !== undefined && rawElevation.trim() !== "") {
      const parsedElevation = parseBoundedNumber(rawElevation, -500, 9000);
      if (parsedElevation === null) {
        return c.json({ error: "Invalid 'elevationM' parameter (-500..9000)" }, 400);
      }
      elevationM = parsedElevation;
    }

    const name = c.req.query("name")?.trim() || "Custom Peak";
    const timezone = c.req.query("timezone")?.trim() || "auto";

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

    const refresh = c.req.query("refresh") === "true";
    let waitUntil: ((p: Promise<unknown>) => void) | undefined;
    try {
      const ctx = c.executionCtx;
      if (ctx && typeof ctx.waitUntil === "function") {
        waitUntil = (p) => ctx.waitUntil(p);
      }
    } catch {
      // Hono throws when executionCtx is absent (e.g. direct app.request in tests)
    }

    const forecast = await getOrFetchForecast(syntheticResort, c.env ?? {}, {
      refresh,
      fetchFn: deps?.fetchFn,
      waitUntil,
    });

    return c.json(forecast);
  });

  return router;
}
