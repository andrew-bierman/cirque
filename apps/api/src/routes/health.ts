import { CIRQUE_HEALTH_MODEL_VERSION } from "@cirque/contracts";
import { Elysia } from "elysia";
import { getRequestRuntime } from "./runtime";
import { resolveEngineVersion } from "../version";

const HEALTH_DATA_SOURCES = [
  "Open-Meteo (ECMWF IFS, NOAA HRRR, NOAA NBM, DWD ICON, NOAA GFS)",
  "USDA NRCS SNOTEL AWDB",
] as const;

export function createHealthRouter() {
  return new Elysia({ prefix: "/v1/health", aot: false }).get("/", () => {
    const { env } = getRequestRuntime();
    const hasCacheApi =
      typeof (globalThis as unknown as { caches?: { default?: unknown } }).caches?.default !==
      "undefined";

    return {
      status: "ok" as const,
      service: "cirque-api",
      version: resolveEngineVersion(env),
      mlModelVersion: env.ML_MODEL_VERSION ?? CIRQUE_HEALTH_MODEL_VERSION,
      timestamp: new Date().toISOString(),
      dataSources: HEALTH_DATA_SOURCES,
      bindings: {
        d1: Boolean(env.DB),
        r2: Boolean(env.FORECAST_BUCKET),
        cacheApi: hasCacheApi,
      },
    };
  });
}
