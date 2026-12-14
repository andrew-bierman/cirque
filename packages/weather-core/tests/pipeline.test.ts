import { describe, expect, it } from "bun:test";
import { ForecastResponseSchema, getResortBySlug } from "@cirque/contracts";
import {
  buildFallbackForecast,
  fetchResortObservations,
  selectModelsForResort,
  type FetcherLike,
} from "../src/index";

describe("@cirque/weather-core pipeline", () => {
  it("selects US, European, and global model ensembles appropriately", () => {
    const alta = getResortBySlug("alta");
    const chamonix = getResortBySlug("chamonix");
    const niseko = getResortBySlug("niseko");
    expect(alta).toBeDefined();
    expect(chamonix).toBeDefined();
    expect(niseko).toBeDefined();

    const usIds = selectModelsForResort(alta!).map((m) => m.modelId);
    expect(usIds).toContain("noaa_hrrr");
    expect(usIds).toContain("noaa_nbm");
    expect(usIds).not.toContain("dwd_icon");

    const euIds = selectModelsForResort(chamonix!).map((m) => m.modelId);
    expect(euIds).toContain("dwd_icon");
    expect(euIds).toContain("meteofrance_arome");
    expect(euIds).not.toContain("noaa_hrrr");

    const jpIds = selectModelsForResort(niseko!).map((m) => m.modelId);
    expect(jpIds).toContain("ecmwf_ifs");
    expect(jpIds).toContain("jma_msm");
    expect(jpIds).not.toContain("noaa_hrrr");
    expect(jpIds).not.toContain("meteofrance_arome");
  });

  it("builds a schema-valid deterministic fallback forecast respecting env overrides", () => {
    const alta = getResortBySlug("alta")!;
    const forecast = buildFallbackForecast(
      alta,
      { ENGINE_VERSION: "1.0.3-test", ML_MODEL_VERSION: "cirque-2.0-conus" },
      new Date("2026-12-14T00:00:00Z"),
    );

    const parsed = ForecastResponseSchema.safeParse(forecast);
    expect(parsed.success).toBe(true);
    expect(forecast.provenance.engineVersion).toBe("1.0.3-test");
    expect(forecast.provenance.mlModelVersion).toBe("cirque-2.0-conus");
    expect(forecast.provenance.cacheStatus).toBe("fallback");
    expect(forecast.bands.summit.snow24h.p90Cm).toBeGreaterThanOrEqual(
      forecast.bands.summit.snow24h.p10Cm,
    );
  });

  it("fetches and parses SNOTEL observations via injected FetcherLike", async () => {
    const alta = getResortBySlug("alta")!;
    const snotelStation = alta.stations.find((s) => s.network === "SNOTEL")!;
    const mockFetch: FetcherLike = async () =>
      new Response(
        JSON.stringify([
          {
            stationTriplet: snotelStation.stationId,
            data: [
              {
                stationElement: { elementCode: "SNWD", storedUnitCode: "in" },
                values: [
                  { date: "2026-12-12", value: 40 },
                  { date: "2026-12-13", value: 46 },
                ],
              },
              {
                stationElement: { elementCode: "WTEQ", storedUnitCode: "in" },
                values: [
                  { date: "2026-12-12", value: 10 },
                  { date: "2026-12-13", value: 11 },
                ],
              },
              {
                stationElement: { elementCode: "TOBS", storedUnitCode: "degf" },
                values: [{ date: "2026-12-13", value: 14 }],
              },
            ],
          },
        ]),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );

    const result = await fetchResortObservations(alta, {
      fetchFn: mockFetch,
      now: new Date("2026-12-14T00:00:00Z"),
    });
    expect(result.live).toBe(true);
    expect(result.observations.stations.length).toBeGreaterThanOrEqual(1);
    expect(result.observations.stations[0]?.snowDepthCm).toBeCloseTo(46 * 2.54, 1);
    expect(result.observations.stations[0]?.tempC).toBeCloseTo(-10, 1);
  });
});
