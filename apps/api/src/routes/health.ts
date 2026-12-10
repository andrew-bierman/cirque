import { Hono } from "hono";
import type { AppBindings } from "../types";

export function createHealthRouter(): Hono<AppBindings> {
  const router = new Hono<AppBindings>();

  router.get("/", (c) => {
    const hasCacheApi =
      typeof (globalThis as unknown as { caches?: { default?: unknown } }).caches?.default !==
      "undefined";

    return c.json({
      status: "ok",
      service: "cirque-api",
      version: c.env?.ENGINE_VERSION ?? "0.1.0",
      mlModelVersion: c.env?.ML_MODEL_VERSION ?? "slr-rf-lgbm-v1",
      timestamp: new Date().toISOString(),
      dataSources: [
        "Open-Meteo (ECMWF IFS, NOAA HRRR, NOAA NBM, DWD ICON, NOAA GFS)",
        "USDA NRCS SNOTEL AWDB",
      ],
      bindings: {
        d1: Boolean(c.env?.DB),
        r2: Boolean(c.env?.FORECAST_BUCKET),
        cacheApi: hasCacheApi,
      },
    });
  });

  return router;
}
