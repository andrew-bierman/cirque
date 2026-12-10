import { Elysia } from "elysia";
import { getRequestRuntime } from "./runtime";

export function createHealthRouter() {
  return new Elysia({ prefix: "/v1/health", aot: false }).get("/", () => {
    const { env } = getRequestRuntime();
    const hasCacheApi =
      typeof (globalThis as unknown as { caches?: { default?: unknown } }).caches?.default !==
      "undefined";

    return {
      status: "ok" as const,
      service: "cirque-api",
      version: env.ENGINE_VERSION ?? "0.1.0",
      mlModelVersion: env.ML_MODEL_VERSION ?? "slr-rf-lgbm-v1",
      timestamp: new Date().toISOString(),
      dataSources: [
        "Open-Meteo (ECMWF IFS, NOAA HRRR, NOAA NBM, DWD ICON, NOAA GFS)",
        "USDA NRCS SNOTEL AWDB",
      ],
      bindings: {
        d1: Boolean(env.DB),
        r2: Boolean(env.FORECAST_BUCKET),
        cacheApi: hasCacheApi,
      },
    };
  });
}
