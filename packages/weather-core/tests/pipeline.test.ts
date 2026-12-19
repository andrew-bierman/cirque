import { describe, expect, it } from "bun:test";
import { ForecastResponseSchema, getResortBySlug } from "@cirque/contracts";
import {
  buildFallbackForecast,
  fetchResortObservations,
  generateResortForecast,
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
    const snotelStations = alta.stations.filter((s) => s.network === "SNOTEL");
    const mockFetch: FetcherLike = async () =>
      new Response(
        JSON.stringify(
          snotelStations.map((s) => ({
            stationTriplet: s.stationId,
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
          })),
        ),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );

    const result = await fetchResortObservations(alta, {
      fetchFn: mockFetch,
      now: new Date("2026-12-14T00:00:00Z"),
    });
    expect(result.live).toBe(true);
    expect(result.observations.stations.length).toBe(snotelStations.length);
    expect(result.observations.stations[0]?.snowDepthCm).toBeCloseTo(46 * 2.54, 1);
    expect(result.observations.stations[0]?.snow24hCm).toBeCloseTo(6 * 2.54, 1);
    expect(result.observations.stations[0]?.tempC).toBeCloseTo(-10, 1);
  });

  it("computes SNOTEL 24h/72h deltas by timestamp across hourly gaps and marks partial outages non-live (#356)", async () => {
    const alta = getResortBySlug("alta")!;
    const snotelStations = alta.stations.filter((s) => s.network === "SNOTEL");
    expect(snotelStations.length).toBeGreaterThanOrEqual(2);

    const primary = snotelStations[0]!;
    const endMs = Date.parse("2026-12-14T00:00:00Z");
    // Build sparse hourly series over 72h with intentional hourly gaps (10 missing hours),
    // including a missing exact -24h reading (nearest is -23h).
    const snwdValues: Array<{ date: string; value: number }> = [];
    for (let h = -72; h <= 0; h++) {
      // Drop -24h and several other hours to break index-offset assumptions
      if (h === -24 || (h > -60 && h < -50)) continue;
      const ts = new Date(endMs + h * 3600_000).toISOString().slice(0, 16).replace("T", " ");
      const value = h < -25 ? 30 : h < 0 ? 35 : 41;
      snwdValues.push({ date: ts, value });
    }

    const partialFetch: FetcherLike = async () =>
      new Response(
        JSON.stringify([
          {
            stationTriplet: primary.stationId,
            data: [
              { stationElement: { elementCode: "SNWD", storedUnitCode: "in" }, values: snwdValues },
              {
                stationElement: { elementCode: "WTEQ", storedUnitCode: "in" },
                values: [{ date: "2026-12-14 00:00", value: 12 }],
              },
              {
                stationElement: { elementCode: "TOBS", storedUnitCode: "degf" },
                values: [{ date: "2026-12-14 00:00", value: 14 }],
              },
            ],
          },
          // Second station omitted -> triggers synthetic fallback for station 2
        ]),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );

    const result = await fetchResortObservations(alta, {
      fetchFn: partialFetch,
      now: new Date(endMs),
    });
    expect(result.live).toBe(false);
    expect(result.observations.stations.length).toBe(snotelStations.length);
    // 41 - 35 = 6 in = 15.2 cm (nearest to -24h is -23h @ 35 in)
    expect(result.observations.stations[0]?.snow24hCm).toBeCloseTo(6 * 2.54, 1);
    // 41 - 30 = 11 in = 27.9 cm (-72h @ 30 in)
    expect(result.observations.stations[0]?.snow72hCm).toBeCloseTo(11 * 2.54, 1);
  });

  it("blends ensemble wind direction circularly across 350° and 10° in generateResortForecast (#349)", async () => {
    const alta = getResortBySlug("alta")!;
    const now = new Date("2026-12-14T00:00:00Z");
    const times = Array.from({ length: 24 }, (_, h) =>
      new Date(now.getTime() + h * 3600 * 1000).toISOString().slice(0, 16),
    );
    const fill = (v: number) => Array.from({ length: 24 }, () => v);

    const mockFetch: FetcherLike = async () =>
      new Response(
        JSON.stringify({
          elevation: alta.bands.mid.elevationM,
          hourly: {
            time: times,
            temperature_2m_ecmwf_ifs025: fill(-6),
            relative_humidity_2m_ecmwf_ifs025: fill(80),
            precipitation_ecmwf_ifs025: fill(0.5),
            wind_speed_10m_ecmwf_ifs025: fill(20),
            wind_gusts_10m_ecmwf_ifs025: fill(30),
            wind_direction_10m_ecmwf_ifs025: fill(350),
            temperature_2m_gfs_seamless: fill(-6),
            relative_humidity_2m_gfs_seamless: fill(80),
            precipitation_gfs_seamless: fill(0.5),
            wind_speed_10m_gfs_seamless: fill(20),
            wind_gusts_10m_gfs_seamless: fill(30),
            wind_direction_10m_gfs_seamless: fill(10),
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );

    const forecast = await generateResortForecast(alta, {}, { fetchFn: mockFetch, now });
    const dir = forecast.bands.mid.hourly[0]!.windDirDeg;
    // Circular mean of 350° and 10° is northerly (near 0°/355°..5°), NOT southerly (~180°)
    expect(dir <= 15 || dir >= 345).toBe(true);
  });
});
