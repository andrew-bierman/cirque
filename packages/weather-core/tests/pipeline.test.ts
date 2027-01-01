import { describe, expect, it } from "bun:test";
import { ForecastResponseSchema, RESORTS_CATALOG, getResortBySlug } from "@cirque/contracts";
import {
  CIRQUE_CONUS_MH_MODEL_R2_KEY,
  CIRQUE_CONUS_MODEL_R2_KEY,
  CIRQUE_GLOBAL_MODEL_R2_KEY,
  type CirqueEdgeModelWeights,
  DEFAULT_CIRQUE_EDGE_MODEL,
  type ObjectBucketLike,
  type QuantileMlpWeights,
  fetchResortObservations,
  generateResortForecast,
  loadEdgeModelsForCountry,
  selectModelsForResort,
  type FetcherLike,
} from "../src/index";
import { buildFallbackForecast } from "../src/testing";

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
    expect(usIds).toContain("msc_gem");
    expect(usIds).toContain("dwd_icon");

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

  it("builds a schema-valid deterministic sample forecast for tests respecting env overrides", () => {
    const alta = getResortBySlug("alta")!;
    const forecast = buildFallbackForecast(
      alta,
      { ENGINE_VERSION: "1.0.3-test", ML_MODEL_VERSION: "cirque-2.0-conus" },
      new Date("2026-12-14T00:00:00Z"),
    );

    const parsed = ForecastResponseSchema.safeParse(forecast);
    expect(parsed.success).toBe(true);
    expect(forecast.provenance.engineVersion).toBe("1.0.3-test");
    // A US resort runs no trained layer, so the override cannot name one for it.
    expect(forecast.provenance.mlModelVersion).toBe("slr-rf-lgbm-v2");
    const abroad = buildFallbackForecast(
      { ...alta, country: "CH" },
      { ENGINE_VERSION: "1.0.3-test", ML_MODEL_VERSION: "cirque-2.0-conus" },
      new Date("2026-12-14T00:00:00Z"),
    );
    expect(abroad.provenance.mlModelVersion).toBe("cirque-2.0-conus");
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

  it("computes SNOTEL 24h/72h deltas by timestamp across hourly gaps and names a silent station instead of estimating it (#356)", async () => {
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
          // Second station omitted -> it must be named, not estimated
        ]),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );

    const result = await fetchResortObservations(alta, {
      fetchFn: partialFetch,
      now: new Date(endMs),
    });
    expect(result.live).toBe(true);
    expect(result.observations.stations.map((s) => s.stationId)).toEqual([primary.stationId]);
    expect(result.observations.unavailableStations).toEqual(
      snotelStations.slice(1).map((s) => ({ stationId: s.stationId, stationName: s.name })),
    );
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

  it("loads horizon-routed regional edge models via loadEdgeModelsForCountry (#355)", async () => {
    const makeMlpWeights = (version: string): CirqueEdgeModelWeights => ({
      ...DEFAULT_CIRQUE_EDGE_MODEL,
      version,
    });
    const store = new Map<string, string>([
      [CIRQUE_CONUS_MODEL_R2_KEY, JSON.stringify(makeMlpWeights("cirque-3.0-conus"))],
      [CIRQUE_CONUS_MH_MODEL_R2_KEY, JSON.stringify(makeMlpWeights("cirque-3.1-conus-mh"))],
      [CIRQUE_GLOBAL_MODEL_R2_KEY, JSON.stringify(makeMlpWeights("cirque-3.2-global-residual"))],
    ]);
    const bucket: ObjectBucketLike = {
      async get(key: string) {
        const raw = store.get(key);
        return raw ? { json: async () => JSON.parse(raw) } : null;
      },
    };

    const usModels = await loadEdgeModelsForCountry(bucket, "US");
    expect(usModels.shortHorizon.version).toBe("cirque-3.0-conus");
    expect(usModels.multiHorizon.version).toBe("cirque-3.1-conus-mh");

    const jpModels = await loadEdgeModelsForCountry(bucket, "JP");
    expect(jpModels.shortHorizon.version).toBe("cirque-3.2-global-residual");
    expect(jpModels.multiHorizon.version).toBe("cirque-3.2-global-residual");

    const emptyModels = await loadEdgeModelsForCountry(undefined, "US");
    expect(emptyModels.shortHorizon.version).toBe(DEFAULT_CIRQUE_EDGE_MODEL.version);
    expect(emptyModels.multiHorizon.version).toBe(DEFAULT_CIRQUE_EDGE_MODEL.version);
  });

  it("wires Cirque-3.x Quantile MLP + Mondrian Conformal inference, horizon routing, and slopeDeg into generateResortForecast (#355)", async () => {
    const makeTestMlp = (outputBiasBoost: number, slopeWeight = 0): QuantileMlpWeights => ({
      inputMean: Array.from({ length: 14 }, () => 0),
      inputStd: Array.from({ length: 14 }, () => 1),
      conformalOffsetCm: 0.5,
      mondrianConformal: {
        featureIndex: 1,
        binEdges: [5, 15],
        lowerOffsetsCm: [0.2, 0.8, 1.5],
        upperOffsetsCm: [0.5, 2.0, 4.0],
      },
      layers: [
        {
          weight: [
            Array.from({ length: 14 }, (_, i) => (i === 1 ? 0.15 : i === 10 ? slopeWeight : 0)),
            Array.from({ length: 14 }, () => 0),
            Array.from({ length: 14 }, () => 0),
          ],
          bias: [0, 1.0, 0.5],
        },
        {
          weight: [
            [1.0, 0.2, 0],
            [1.4, 0.3, 0],
            [1.8, 0.4, 0],
          ],
          bias: [1.0, 2.0 + outputBiasBoost, 3.0],
        },
      ],
    });

    const conusShort: CirqueEdgeModelWeights = {
      ...DEFAULT_CIRQUE_EDGE_MODEL,
      version: "cirque-3.0-conus",
      mlp: makeTestMlp(0, 0.2),
    };
    const conusMh: CirqueEdgeModelWeights = {
      ...DEFAULT_CIRQUE_EDGE_MODEL,
      version: "cirque-3.1-conus-mh",
      mlp: makeTestMlp(2.5, 0.2),
    };
    const globalRes: CirqueEdgeModelWeights = {
      ...DEFAULT_CIRQUE_EDGE_MODEL,
      version: "cirque-3.2-global-residual",
      mlp: makeTestMlp(0, 0.2),
    };

    const store = new Map<string, string>([
      [CIRQUE_CONUS_MODEL_R2_KEY, JSON.stringify(conusShort)],
      [CIRQUE_CONUS_MH_MODEL_R2_KEY, JSON.stringify(conusMh)],
      [CIRQUE_GLOBAL_MODEL_R2_KEY, JSON.stringify(globalRes)],
    ]);
    let bucketReads = 0;
    const bucket: ObjectBucketLike = {
      async get(key: string) {
        bucketReads += 1;
        const raw = store.get(key);
        return raw ? { json: async () => JSON.parse(raw) } : null;
      },
    };

    const now = new Date("2026-12-14T00:00:00Z");
    const totalHours = 168;
    const times = Array.from({ length: totalHours }, (_, h) =>
      new Date(now.getTime() + h * 3600 * 1000).toISOString().slice(0, 16),
    );
    const fill = (v: number) => Array.from({ length: totalHours }, () => v);
    const mockFetch: FetcherLike = async () =>
      new Response(
        JSON.stringify({
          elevation: 2800,
          hourly: {
            time: times,
            // Dense snow keeps the storm lift toward physics below the fake model medians.
            temperature_2m: fill(0),
            relative_humidity_2m: fill(85),
            precipitation: fill(0.45),
            wind_speed_10m: fill(18),
            wind_gusts_10m: fill(28),
            wind_direction_10m: fill(290),
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );

    // The trained layer is off for US resorts: the weights are not even read.
    const alta = getResortBySlug("alta")!;
    const readsBefore = bucketReads;
    const usForecast = await generateResortForecast(
      alta,
      { FORECAST_BUCKET: bucket },
      { fetchFn: mockFetch, now },
    );
    expect(usForecast.provenance.mlModelVersion).toBe("slr-rf-lgbm-v2");
    expect(bucketReads).toBe(readsBefore);

    // Same mountain filed outside the US, where the trained layer still runs.
    const chamonix = { ...alta, country: "CH" };
    const mlForecast = await generateResortForecast(
      chamonix,
      { FORECAST_BUCKET: bucket },
      { fetchFn: mockFetch, now },
    );
    expect(mlForecast.provenance.mlModelVersion).toBe("cirque-3.2-global-residual");
    expect(mlForecast.bands.mid.snow24h.p10Cm).toBeLessThanOrEqual(mlForecast.bands.mid.snow24h.p50Cm);
    expect(mlForecast.bands.mid.snow24h.p50Cm).toBeLessThanOrEqual(mlForecast.bands.mid.snow24h.p90Cm);
    expect(mlForecast.bands.mid.snow48h.p50Cm).toBeGreaterThanOrEqual(mlForecast.bands.mid.snow24h.p50Cm);
    expect(mlForecast.bands.mid.snow7d.p50Cm).toBeGreaterThanOrEqual(mlForecast.bands.mid.snow48h.p50Cm);

    // Real band slopeDeg flows into MLP inference
    const steepChamonix = {
      ...chamonix,
      bands: {
        ...chamonix.bands,
        mid: { ...chamonix.bands.mid, slopeDeg: 42 },
      },
    };
    const gentleChamonix = {
      ...chamonix,
      bands: {
        ...chamonix.bands,
        mid: { ...chamonix.bands.mid, slopeDeg: 8 },
      },
    };
    const steepForecast = await generateResortForecast(
      steepChamonix,
      { FORECAST_BUCKET: bucket },
      { fetchFn: mockFetch, now },
    );
    const gentleForecast = await generateResortForecast(
      gentleChamonix,
      { FORECAST_BUCKET: bucket },
      { fetchFn: mockFetch, now },
    );
    expect(steepForecast.bands.mid.snow24h.p50Cm).not.toBe(gentleForecast.bands.mid.snow24h.p50Cm);

    // Fallback to heuristic SLR when R2 bucket is unavailable
    const heuristicForecast = await generateResortForecast(chamonix, {}, { fetchFn: mockFetch, now });
    expect(heuristicForecast.provenance.mlModelVersion).toBe("slr-rf-lgbm-v2");
    expect(heuristicForecast.bands.mid.snow24h.p50Cm).not.toBe(mlForecast.bands.mid.snow24h.p50Cm);

    // Validate end-to-end across all 40 catalog resorts
    expect(RESORTS_CATALOG.length).toBeGreaterThanOrEqual(40);
    for (const resort of RESORTS_CATALOG) {
      const res = await generateResortForecast(
        resort,
        { FORECAST_BUCKET: bucket },
        { fetchFn: mockFetch, now },
      );
      expect(ForecastResponseSchema.safeParse(res).success).toBe(true);
      const expectedVersion =
        resort.country.toUpperCase() === "US" ? "slr-rf-lgbm-v2" : "cirque-3.2-global-residual";
      expect(res.provenance.mlModelVersion).toBe(expectedVersion);
      for (const band of [res.bands.base, res.bands.mid, res.bands.summit]) {
        expect(band.snow24h.p10Cm).toBeLessThanOrEqual(band.snow24h.p50Cm);
        expect(band.snow24h.p50Cm).toBeLessThanOrEqual(band.snow24h.p90Cm);
        expect(band.snow48h.p50Cm).toBeGreaterThanOrEqual(band.snow24h.p50Cm);
        expect(band.snow7d.p50Cm).toBeGreaterThanOrEqual(band.snow48h.p50Cm);
      }
    }
  });

  it("anchors naive Open-Meteo local timestamps using utc_offset_seconds", async () => {
    const alta = getResortBySlug("alta")!;
    // 2026-12-14T20:00:00Z is 13:00 MST (utc_offset_seconds = -25200)
    const now = new Date("2026-12-14T20:00:00Z");
    const times = Array.from({ length: 48 }, (_, h) => {
      const localMs = Date.parse("2026-12-14T00:00:00Z") + h * 3600_000;
      return new Date(localMs).toISOString().slice(0, 16);
    });
    const mockFetch: FetcherLike = async () =>
      new Response(
        JSON.stringify({
          elevation: 2600,
          utc_offset_seconds: -25200,
          hourly: {
            time: times,
            temperature_2m_ecmwf_ifs025: times.map(() => -5),
            relative_humidity_2m_ecmwf_ifs025: times.map(() => 80),
            precipitation_ecmwf_ifs025: times.map(() => 0),
            wind_speed_10m_ecmwf_ifs025: times.map(() => 15),
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );

    const forecast = await generateResortForecast(alta, {}, { fetchFn: mockFetch, now });
    expect(forecast.bands.mid.hourly[0]?.time).toBe("2026-12-14T13:00");

    // Positive offset: Niseko JST (UTC+9, +32400s). 2026-12-14T15:00:00Z is 2026-12-15T00:00 JST.
    const niseko = getResortBySlug("niseko")!;
    const jstNow = new Date("2026-12-14T15:00:00Z");
    const jstFetch: FetcherLike = async () =>
      new Response(
        JSON.stringify({
          elevation: 800,
          utc_offset_seconds: 32400,
          hourly: {
            time: times,
            temperature_2m_ecmwf_ifs025: times.map(() => -4),
            relative_humidity_2m_ecmwf_ifs025: times.map(() => 85),
            precipitation_ecmwf_ifs025: times.map(() => 0),
            wind_speed_10m_ecmwf_ifs025: times.map(() => 12),
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );

    const jstForecast = await generateResortForecast(niseko, {}, { fetchFn: jstFetch, now: jstNow });
    expect(jstForecast.bands.mid.hourly[0]?.time).toBe("2026-12-15T00:00");
  });

  it("computes freezing-level fallback with gridElevM + rawTemp / 0.0065 clamped to >= 0", async () => {
    const alta = getResortBySlug("alta")!;
    const now = new Date("2026-12-14T00:00:00Z");
    const times = Array.from({ length: 24 }, (_, h) =>
      new Date(now.getTime() + h * 3600_000).toISOString().slice(0, 16),
    );
    // Warm grid (+10 C at 2000m -> freezing level ~3538m) on hour 0, very cold (-25 C -> 0m) on hour 1
    const temps = times.map((_, h) => (h === 1 ? -25 : 10));
    const mockFetch: FetcherLike = async () =>
      new Response(
        JSON.stringify({
          elevation: 2000,
          utc_offset_seconds: 0,
          hourly: {
            time: times,
            temperature_2m_ecmwf_ifs025: temps,
            relative_humidity_2m_ecmwf_ifs025: times.map(() => 60),
            precipitation_ecmwf_ifs025: times.map(() => 0),
            wind_speed_10m_ecmwf_ifs025: times.map(() => 10),
            freezing_level_height_ecmwf_ifs025: times.map(() => null),
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );

    const forecast = await generateResortForecast(alta, {}, { fetchFn: mockFetch, now });
    expect(forecast.bands.mid.hourly[0]?.freezingLevelM).toBe(Math.round(2000 + 10 / 0.0065));
    expect(forecast.bands.summit.hourly[0]?.freezingLevelM).toBe(Math.round(2000 + 10 / 0.0065));
    expect(forecast.bands.mid.hourly[1]?.freezingLevelM).toBe(0);
  });

  it("ignores post-48h HRRR nulls when computing ensemble spread on days 3-7", async () => {
    const alta = getResortBySlug("alta")!;
    const now = new Date("2026-12-14T00:00:00Z");
    const hours = 168;
    const times = Array.from({ length: hours }, (_, h) =>
      new Date(now.getTime() + h * 3600_000).toISOString().slice(0, 16),
    );
    const makePrecip = (isHrrr: boolean) =>
      times.map((_, h) => {
        if (isHrrr && h >= 48) return null;
        return h >= 72 && h < 96 ? 1.5 : 0;
      });
    const makeSeries = (val: number, isHrrr: boolean) =>
      times.map((_, h) => (isHrrr && h >= 48 ? null : val));

    const makeMockFetch = (includeHrrr: boolean): FetcherLike => async () =>
      new Response(
        JSON.stringify({
          elevation: 2600,
          utc_offset_seconds: 0,
          hourly: {
            time: times,
            temperature_2m_ecmwf_ifs025: makeSeries(-7, false),
            relative_humidity_2m_ecmwf_ifs025: makeSeries(88, false),
            precipitation_ecmwf_ifs025: makePrecip(false),
            wind_speed_10m_ecmwf_ifs025: makeSeries(15, false),
            temperature_2m_ncep_nbm_conus: makeSeries(-7, false),
            relative_humidity_2m_ncep_nbm_conus: makeSeries(88, false),
            precipitation_ncep_nbm_conus: makePrecip(false),
            wind_speed_10m_ncep_nbm_conus: makeSeries(15, false),
            temperature_2m_gfs_seamless: makeSeries(-7, false),
            relative_humidity_2m_gfs_seamless: makeSeries(88, false),
            precipitation_gfs_seamless: makePrecip(false),
            wind_speed_10m_gfs_seamless: makeSeries(15, false),
            ...(includeHrrr
              ? {
                  temperature_2m_ncep_hrrr_conus: makeSeries(-7, true),
                  relative_humidity_2m_ncep_hrrr_conus: makeSeries(88, true),
                  precipitation_ncep_hrrr_conus: makePrecip(true),
                  wind_speed_10m_ncep_hrrr_conus: makeSeries(15, true),
                }
              : {}),
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );

    const edgeModels = {
      shortHorizon: DEFAULT_CIRQUE_EDGE_MODEL,
      multiHorizon: DEFAULT_CIRQUE_EDGE_MODEL,
    };
    const withHrrr = await generateResortForecast(alta, {}, { fetchFn: makeMockFetch(true), now, edgeModels });
    const withoutHrrr = await generateResortForecast(alta, {}, { fetchFn: makeMockFetch(false), now, edgeModels });

    // Day 3 (hours 72..96) and 7d spread must match when all extended models agree, unaffected by HRRR nulls after 48h
    expect(withHrrr.bands.mid.daily[3]!.snow).toEqual(withoutHrrr.bands.mid.daily[3]!.snow);
    expect(withHrrr.bands.mid.snow7d).toEqual(withoutHrrr.bands.mid.snow7d);
  });
});
