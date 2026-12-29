import { describe, expect, it } from "bun:test";
import { getResortBySlug } from "@cirque/contracts";
import { buildFallbackForecast } from "@cirque/weather-core/testing";
import { archiveForecastLedger } from "../src/storage/cache";
import type { Env } from "../src/types";

describe("R2 historical NWP & verification archival", () => {
  it("archives live forecast snapshots to R2 under archive/forecasts/YYYY-MM-DD/<slug>/", async () => {
    const stored = new Map<string, string>();
    const mockBucket = {
      put: async (key: string, value: string) => {
        stored.set(key, value);
        return null;
      },
      get: async () => null,
    } as unknown as R2Bucket;

    const forecast = buildFallbackForecast(getResortBySlug("alta")!, {});
    const liveForecast = {
      ...forecast,
      provenance: {
        ...forecast.provenance,
        generatedAt: "2026-12-29T05:00:00.000Z",
        cacheStatus: "live" as const,
      },
    };

    const env: Env = { FORECAST_BUCKET: mockBucket };
    await archiveForecastLedger(env, liveForecast, "cirque-3.7-conus", "cirque-3.5-conus-mh");

    const key = "archive/forecasts/2026-12-29/alta/2026-12-29T05-00-00-000Z.json";
    expect(stored.has(key)).toBe(true);
    const parsed = JSON.parse(stored.get(key)!) as {
      resortSlug: string;
      edgeModelVersion: string;
      multiHorizonEdgeModelVersion: string;
      models: unknown[];
      bands: { base: unknown; mid: unknown; summit: unknown };
    };
    expect(parsed.resortSlug).toBe("alta");
    expect(parsed.edgeModelVersion).toBe("cirque-3.7-conus");
    expect(parsed.multiHorizonEdgeModelVersion).toBe("cirque-3.5-conus-mh");
    expect(Array.isArray(parsed.models)).toBe(true);
    expect(parsed.bands.mid).toBeDefined();
  });

  it("does not archive non-live forecasts to R2", async () => {
    const stored = new Map<string, string>();
    const mockBucket = {
      put: async (key: string, value: string) => {
        stored.set(key, value);
        return null;
      },
      get: async () => null,
    } as unknown as R2Bucket;

    const forecast = buildFallbackForecast(getResortBySlug("alta")!, {});
    await archiveForecastLedger({ FORECAST_BUCKET: mockBucket }, forecast, "v1", "v1");
    expect(stored.size).toBe(0);
  });
});
