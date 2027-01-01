import { Database, type SQLQueryBindings } from "bun:sqlite";
import { beforeEach, describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import {
  AccuracyScorecardSchema,
  AlertsResponseSchema,
  CompareResortItemSchema,
  DashboardResponseSchema,
  ForecastResponseSchema,
  ForecastUnavailableResponseSchema,
  HourlyHighlightsSchema,
  type HourlyPoint,
  LiveVerificationSummarySchema,
  ObservationsResponseSchema,
  RESORTS_CATALOG,
  ResortSchema,
  SearchLocationResultSchema,
  StormAnalysisSchema,
  getResortBySlug,
} from "@cirque/contracts";
import { buildFallbackForecast } from "@cirque/weather-core/testing";
import { z } from "zod";
import apiPackageJson from "../package.json";
import { checkRateLimit, createApp } from "../src/app";
import { ALERTS_CACHE_CONTROL, mapNwsFeatures } from "../src/routes/alerts";
import { MAX_CONCURRENT_RESORT_FETCHES, fetchCompareForecasts } from "../src/routes/compare";
import { FORECAST_CACHE_CONTROL } from "../src/routes/forecast";
import { OBSERVATIONS_CACHE_CONTROL } from "../src/routes/observations";
import {
  EDGE_SW_CACHE_CONTROL,
  computeEtag,
  matchesIfNoneMatch,
} from "../src/routes/http-cache";
import {
  refreshFeaturedResorts,
  refreshModelOnlyResorts,
  refreshSnotelResorts,
} from "../src/scheduled";
import type { FetcherLike } from "../src/pipeline/fetch-types";
import { computeHourlyHighlights, selectModelsForResort } from "../src/pipeline/forecast";
import {
  computeEffectiveLapseRateCPerKm,
  computeLapseAdjustedTempC,
  computeRidgeWindScourFactor,
} from "../src/pipeline/physics";
import {
  CIRQUE_CONUS_MODEL_R2_KEY,
  CirqueEdgeModelWeightsSchema,
  DEFAULT_CIRQUE_EDGE_MODEL,
  evaluateCirqueEdgeModel,
  isCirqueEdgeModelWeights,
  loadCirqueEdgeModel,
  loadEdgeModelForCountry,
  selectEdgeModelKey,
} from "../src/services/edge-ml";
import { computePinballCrpsCm, scoreClosedLedgerEntries } from "../src/services/ledger-scorer";
import { clearLedgerMemoryCaches } from "../src/storage/ledger";
import {
  FORECAST_FAILURE_TTL_MS,
  FORECAST_TTL_MS,
  VerificationLedgerResponseSchema,
  archiveForecastLedger,
  clearInMemoryCaches,
  getCachedAlerts,
  getCachedForecast,
  getCachedObservations,
  getLatestScorecard,
  getLiveVerificationSummary,
  getVerificationLedger,
  parseNumericRecord,
  putCachedAlerts,
  putCachedForecast,
  putCachedObservations,
  recordForecastRun,
} from "../src/storage/cache";
import type { Env } from "../src/types";

function buildMockOpenMeteoResponse(options?: { models?: string[]; hours?: number }) {
  const totalHours = options?.hours ?? 168;
  const baseTime = Math.floor(Date.now() / 3_600_000) * 3_600_000;
  const time: string[] = [];

  for (let h = 0; h < totalHours; h++) {
    const dt = new Date(baseTime + h * 3600 * 1000);
    time.push(dt.toISOString().slice(0, 16));
  }

  const models =
    options?.models && options.models.length > 0
      ? options.models
      : [
        "ecmwf_ifs025",
        "ncep_hrrr_conus",
        "ncep_nbm_conus",
        "gfs_global",
        "gem_seamless",
        "icon_seamless",
      ];

  const hourly: Record<string, unknown> = { time };

  models.forEach((modelId, mIdx) => {
    const temp: Array<number | null> = [];
    const rh: Array<number | null> = [];
    const apparent: Array<number | null> = [];
    const precip: Array<number | null> = [];
    const snowfall: Array<number | null> = [];
    const prob: Array<number | null> = [];
    const cloud: Array<number | null> = [];
    const vis: Array<number | null> = [];
    const wind: Array<number | null> = [];
    const gust: Array<number | null> = [];
    const dir: Array<number | null> = [];
    const fzl: Array<number | null> = [];

    for (let h = 0; h < totalHours; h++) {
      // Simulate HRRR stopping after 48 hours
      if (modelId === "ncep_hrrr_conus" && h >= 48) {
        temp.push(null);
        rh.push(null);
        apparent.push(null);
        precip.push(null);
        snowfall.push(null);
        prob.push(null);
        cloud.push(null);
        vis.push(null);
        wind.push(null);
        gust.push(null);
        dir.push(null);
        fzl.push(null);
        continue;
      }

      const stormPeak = h >= 4 && h < 20 ? 1.8 : h >= 30 && h < 42 ? 1.1 : 0.0;
      temp.push(-8.5 + (mIdx - 1) * 0.4 + Math.sin(h / 6) * 1.2);
      rh.push(86);
      apparent.push(-14.0);
      precip.push(stormPeak * (1 + mIdx * 0.08));
      snowfall.push(stormPeak * 1.4);
      prob.push(stormPeak > 0 ? 90 : 20);
      cloud.push(stormPeak > 0 ? 96 : 30);
      vis.push(stormPeak > 0 ? 750 : 18000);
      wind.push(20 + mIdx * 1.5);
      gust.push(34 + mIdx * 2.0);
      dir.push(300);
      fzl.push(1750);
    }

    hourly[`temperature_2m_${modelId}`] = temp;
    hourly[`relative_humidity_2m_${modelId}`] = rh;
    hourly[`apparent_temperature_${modelId}`] = apparent;
    hourly[`precipitation_${modelId}`] = precip;
    hourly[`snowfall_${modelId}`] = snowfall;
    hourly[`precipitation_probability_${modelId}`] = prob;
    hourly[`cloud_cover_${modelId}`] = cloud;
    hourly[`visibility_${modelId}`] = vis;
    hourly[`wind_speed_10m_${modelId}`] = wind;
    hourly[`wind_gusts_10m_${modelId}`] = gust;
    hourly[`wind_direction_10m_${modelId}`] = dir;
    hourly[`freezing_level_height_${modelId}`] = fzl;
  });

  return {
    elevation: 2680,
    hourly,
  };
}

/** AWDB timestamps are station standard time (UTC-8 in Utah). */
function awdbDate(utcMs: number): string {
  return new Date(utcMs - 8 * 3600_000).toISOString().slice(0, 16).replace("T", " ");
}

/** SNOTEL series covering the fixed 2026-12-09 to 2026-12-10 windows used by the ledger tests. */
const LEDGER_SNOTEL_START_MS = Date.parse("2026-12-07T00:00:00.000Z");

/** 75 hourly readings from `startMs`; the last one is the newest. */
function buildMockSnotelPayload(startMs: number) {
  const snwdValues = Array.from({ length: 75 }, (_, i) => ({
    date: awdbDate(startMs + i * 3600_000),
    value: i < 48 ? 40.0 : i < 72 ? 43.0 : 47.0,
  }));
  const wteqValues = Array.from({ length: 75 }, (_, i) => ({
    date: awdbDate(startMs + i * 3600_000),
    value: i < 48 ? 10.0 : 11.2,
  }));
  const lastMs = startMs + 74 * 3600_000;
  const tobsValues = [{ date: awdbDate(lastMs), value: 18.0 }];

  return [
    {
      stationTriplet: "1308:UT:SNTL",
      data: [
        {
          stationElement: { elementCode: "SNWD", storedUnitCode: "in" },
          values: snwdValues,
        },
        {
          stationElement: { elementCode: "WTEQ", storedUnitCode: "in" },
          values: wteqValues,
        },
        {
          stationElement: { elementCode: "TOBS", storedUnitCode: "degF" },
          values: tobsValues,
        },
      ],
    },
    {
      stationTriplet: "766:UT:SNTL",
      data: [
        {
          stationElement: { elementCode: "SNWD", storedUnitCode: "in" },
          values: snwdValues.map((v) => ({ ...v, value: v.value + 4 })),
        },
        {
          stationElement: { elementCode: "WTEQ", storedUnitCode: "in" },
          values: wteqValues.map((v) => ({ ...v, value: v.value + 1 })),
        },
        {
          stationElement: { elementCode: "TOBS", storedUnitCode: "degF" },
          values: [{ date: awdbDate(lastMs), value: 14.0 }],
        },
      ],
    },
  ];
}

function createMockFetcher(options?: {
  failOpenMeteo?: boolean;
  failSnotel?: boolean;
  failGeocoding?: boolean;
  failNws?: boolean;
  /** First SNOTEL reading. Defaults to a series whose newest reading is from the past hour. */
  snotelStartMs?: number;
}): {
  fetchFn: FetcherLike;
  openMeteoCalls: () => number;
  snotelCalls: () => number;
  geocodingCalls: () => number;
  nwsCalls: () => number;
  lastNwsHeaders: () => HeadersInit | undefined;
} {
  let omCalls = 0;
  let snCalls = 0;
  let geoCalls = 0;
  let alertCalls = 0;
  let capturedNwsHeaders: HeadersInit | undefined;

  const fetchFn: FetcherLike = async (input, init) => {
    const urlStr =
      typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;

    if (urlStr.startsWith("https://api.open-meteo.com/")) {
      omCalls++;
      if (options?.failOpenMeteo) {
        return new Response(JSON.stringify({ error: true, reason: "Rate limit" }), { status: 429 });
      }
      const u = new URL(urlStr);
      const requestedModels = (u.searchParams.get("models") ?? "")
        .split(",")
        .map((m) => m.trim())
        .filter(Boolean);
      return new Response(JSON.stringify(buildMockOpenMeteoResponse({ models: requestedModels })), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }

    if (urlStr.startsWith("https://geocoding-api.open-meteo.com/")) {
      geoCalls++;
      if (options?.failGeocoding) {
        return new Response("Upstream error", { status: 502 });
      }
      const u = new URL(urlStr);
      const name = (u.searchParams.get("name") ?? "").toLowerCase();
      if (name.includes("alta")) {
        return new Response(
          JSON.stringify({
            results: [
              // Duplicate right near curated Alta Ski Area (40.5885, -111.638) -> should be deduped
              {
                name: "Alta",
                latitude: 40.589,
                longitude: -111.638,
                elevation: 2610,
                country_code: "US",
                country: "United States",
                admin1: "Utah",
                timezone: "America/Denver",
              },
              // Distinct Alta in Norway -> should be kept with isCurated: false
              {
                name: "Alta",
                latitude: 69.9689,
                longitude: 23.2717,
                country_code: "NO",
                country: "Norway",
                admin1: "Finnmark",
                timezone: "Europe/Oslo",
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({
          results: [
            {
              name: "Silverton",
              latitude: 37.8119,
              longitude: -107.6645,
              elevation: 2837,
              country_code: "US",
              country: "United States",
              admin1: "Colorado",
              timezone: "America/Denver",
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }

    if (urlStr.startsWith("https://api.weather.gov/alerts/active")) {
      alertCalls++;
      capturedNwsHeaders = init?.headers;
      if (options?.failNws) {
        return new Response("Service unavailable", { status: 503 });
      }
      return new Response(
        JSON.stringify({
          features: [
            {
              id: "https://api.weather.gov/alerts/urn:oid:2.49.0.1.840.0.test-1",
              properties: {
                id: "urn:oid:2.49.0.1.840.0.test-1",
                event: "Winter Storm Warning",
                severity: "Severe",
                headline: "Winter Storm Warning issued for Wasatch Mountains",
                description:
                  "Heavy snow expected above 7000 feet. Total snow accumulations 14 to 24 inches.",
                onset: new Date(Date.now() - 3600_000).toISOString(),
                expires: new Date(Date.now() + 24 * 3600_000).toISOString(),
                senderName: "NWS Salt Lake City UT",
              },
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/geo+json" } },
      );
    }

    if (urlStr.startsWith("https://wcc.sc.egov.usda.gov/")) {
      snCalls++;
      if (options?.failSnotel) {
        return new Response("Upstream timeout", { status: 503 });
      }
      return new Response(JSON.stringify(buildMockSnotelPayload(options?.snotelStartMs ?? Date.now() - 74.5 * 3600_000)), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }

    return new Response("Not Found", { status: 404 });
  };

  return {
    fetchFn,
    openMeteoCalls: () => omCalls,
    snotelCalls: () => snCalls,
    geocodingCalls: () => geoCalls,
    nwsCalls: () => alertCalls,
    lastNwsHeaders: () => capturedNwsHeaders,
  };
}

function createMockD1Database(): { db: D1Database; sqlite: Database } {
  const sqlite = new Database(":memory:");
  const initSql = readFileSync(new URL("../migrations/0001_init.sql", import.meta.url), "utf8");
  const ledgerSql = readFileSync(
    new URL("../migrations/0002_verification_ledger.sql", import.meta.url),
    "utf8",
  );
  sqlite.exec(initSql);
  sqlite.exec(ledgerSql);

  const db = {
    prepare: (sql: string) => {
      const bindArgs = (args: unknown[]) => {
        const bindings = args as SQLQueryBindings[];
        return {
          raw: async () => sqlite.query(sql).values(...bindings),
          all: async () => ({ results: sqlite.query(sql).all(...bindings) }),
          first: async (col?: string) => {
            const row = sqlite.query(sql).get(...bindings) as Record<string, unknown> | null;
            if (!row) return null;
            return col ? (row[col] ?? null) : row;
          },
          run: async () => {
            const result = sqlite.query(sql).run(...bindings);
            return { success: true, meta: { changes: result.changes } };
          },
        };
      };

      return {
        bind: (...args: unknown[]) => bindArgs(args),
        ...bindArgs([]),
      };
    },
  } as unknown as D1Database;

  return { db, sqlite };
}

describe("@cirque/api routes", () => {
  beforeEach(() => {
    clearInMemoryCaches();
  });

  it("GET /v1/health returns status, version, timestamp, and bindings", async () => {
    const app = createApp();
    const res = await app.request("/v1/health");
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      status: string;
      version: string;
      timestamp: string;
      dataSources: string[];
      bindings: { d1: boolean; r2: boolean; cacheApi: boolean };
    };
    expect(body.status).toBe("ok");
    expect(body.version).toBe(apiPackageJson.version);
    expect(Number.isNaN(Date.parse(body.timestamp))).toBe(false);
    expect(body.dataSources.length).toBeGreaterThan(0);
    expect(body.bindings.d1).toBe(false);
    expect(body.bindings.r2).toBe(false);

    const overrideRes = await app.request("/v1/health", undefined, {
      ENGINE_VERSION: "0.9.9-override",
    });
    expect(overrideRes.status).toBe(200);
    const overrideBody = (await overrideRes.json()) as { version: string };
    expect(overrideBody.version).toBe("0.9.9-override");
  });

  it("GET /v1/resorts returns catalog and supports ?region= filter", async () => {
    const app = createApp();
    const allRes = await app.request("/v1/resorts");
    expect(allRes.status).toBe(200);
    const allData = z.array(ResortSchema).parse(await allRes.json());
    expect(allData.length).toBe(RESORTS_CATALOG.length);

    const wasatchRes = await app.request("/v1/resorts?region=Wasatch");
    expect(wasatchRes.status).toBe(200);
    const wasatchData = z.array(ResortSchema).parse(await wasatchRes.json());
    expect(wasatchData.length).toBe(9);
    expect(wasatchData.every((r) => r.region.toLowerCase().includes("wasatch"))).toBe(true);
  });

  it("GET /v1/resorts/:slug/forecast returns physics-downscaled multi-model ForecastResponse and caches hits", async () => {
    const mock = createMockFetcher();
    const app = createApp({ fetchFn: mock.fetchFn });

    const res1 = await app.request("/v1/resorts/alta/forecast");
    expect(res1.status).toBe(200);
    const forecast1 = ForecastResponseSchema.parse(await res1.json());

    expect(forecast1.resortSlug).toBe("alta");
    expect(forecast1.provenance.cacheStatus).toBe("live");
    expect(forecast1.models.length).toBe(6);
    expect(forecast1.bands.mid.hourly.length).toBeGreaterThan(24);
    expect(forecast1.bands.mid.daily.length).toBeGreaterThanOrEqual(7);
    expect(forecast1.bands.mid.daily.length).toBeLessThanOrEqual(8);

    // Elevation lapse-rate downscaling: summit is colder than mid, mid is colder than base
    expect(forecast1.bands.summit.currentTempC).toBeLessThan(forecast1.bands.mid.currentTempC);
    expect(forecast1.bands.mid.currentTempC).toBeLessThan(forecast1.bands.base.currentTempC);

    // Wet-bulb snow line <= freezing level
    const firstHour = forecast1.bands.mid.hourly[0];
    expect(firstHour).toBeDefined();
    if (firstHour) {
      expect(firstHour.snowLineM).toBeLessThanOrEqual(firstHour.freezingLevelM);
    }

    // HRRR stops at 48h so 7d equals 48h
    const hrrr = forecast1.models.find((m) => m.modelId === "noaa_hrrr");
    expect(hrrr).toBeDefined();
    if (hrrr) {
      expect(hrrr.snow7dCm).toBe(hrrr.snow48hCm);
    }

    // Second request hits cache
    const res2 = await app.request("/v1/resorts/alta/forecast");
    expect(res2.status).toBe(200);
    const forecast2 = ForecastResponseSchema.parse(await res2.json());
    expect(forecast2.provenance.cacheStatus).toBe("hit");
    expect(mock.openMeteoCalls()).toBe(1);

    // ?refresh=true bypasses cache
    const res3 = await app.request("/v1/resorts/alta/forecast?refresh=true");
    expect(res3.status).toBe(200);
    const forecast3 = ForecastResponseSchema.parse(await res3.json());
    expect(forecast3.provenance.cacheStatus).toBe("live");
    expect(mock.openMeteoCalls()).toBe(2);
  });

  it("GET /v1/resorts/:slug/storm returns storm windows, wind loading and trip score", async () => {
    const mock = createMockFetcher();
    const app = createApp({ fetchFn: mock.fetchFn });

    const res = await app.request("/v1/resorts/alta/storm");
    expect(res.status).toBe(200);
    const analysis = StormAnalysisSchema.parse(await res.json());
    expect(analysis.resortSlug).toBe("alta");
    expect(analysis.band).toBe("mid");
    expect(Array.isArray(analysis.stormWindows)).toBe(true);
    expect(Array.isArray(analysis.windLoading)).toBe(true);
    expect(analysis.tripScore.score).toBeGreaterThanOrEqual(0);
    expect(analysis.tripScore.score).toBeLessThanOrEqual(10);
    // The trip score, when it has a window, must name that window's bounds.
    if (analysis.tripScore.windowStartTime !== null) {
      expect(analysis.tripScore.windowEndTime).not.toBeNull();
      expect(analysis.tripScore.windowEndTime! >= analysis.tripScore.windowStartTime).toBe(true);
    }

    const missingRes = await app.request("/v1/resorts/does-not-exist/storm");
    expect(missingRes.status).toBe(404);
  });

  it("GET /v1/resorts/:slug/forecast handles non-US resorts, 404s, and upstream failure", async () => {
    const okMock = createMockFetcher();
    const appOk = createApp({ fetchFn: okMock.fetchFn });

    const chamRes = await appOk.request("/v1/resorts/chamonix/forecast");
    expect(chamRes.status).toBe(200);
    const chamForecast = ForecastResponseSchema.parse(await chamRes.json());
    expect(chamForecast.models.length).toBe(4);
    expect(chamForecast.models.some((m) => m.modelId === "noaa_hrrr")).toBe(false);
    expect(chamForecast.models.some((m) => m.modelId === "meteofrance_arome")).toBe(true);

    const missingRes = await appOk.request("/v1/resorts/does-not-exist/forecast");
    expect(missingRes.status).toBe(404);

    // Upstream 429 with nothing saved is unavailable, never an invented forecast
    clearInMemoryCaches();
    const failMock = createMockFetcher({ failOpenMeteo: true });
    const appFail = createApp({ fetchFn: failMock.fetchFn });
    const fallbackRes = await appFail.request("/v1/resorts/alta/forecast");
    expect(fallbackRes.status).toBe(503);
    expect(ForecastUnavailableResponseSchema.parse(await fallbackRes.json()).error).toBe(
      "forecast_unavailable",
    );
  });

  it("GET /v1/resorts/:slug/observations returns live SNOTEL data and names stations it could not read", async () => {
    const mock = createMockFetcher();
    const app = createApp({ fetchFn: mock.fetchFn });

    const altaRes = await app.request("/v1/resorts/alta/observations");
    expect(altaRes.status).toBe(200);
    const altaObs = ObservationsResponseSchema.parse(await altaRes.json());
    expect(altaObs.resortSlug).toBe("alta");
    expect(altaObs.stations.length).toBe(2);
    expect(altaObs.stations[0]?.snowDepthCm).toBeCloseTo(47 * 2.54, 1);
    expect(altaObs.stations[0]?.sweMm).toBeCloseTo(11.2 * 25.4, 1);
    expect(altaObs.stations[0]?.tempC).toBeCloseTo(((18 - 32) * 5) / 9, 1);

    // Non-US resort without SNOTEL stations returns empty station array without calling AWDB
    const chamRes = await app.request("/v1/resorts/chamonix/observations");
    expect(chamRes.status).toBe(200);
    const chamObs = ObservationsResponseSchema.parse(await chamRes.json());
    expect(chamObs.stations).toEqual([]);
    expect(mock.snotelCalls()).toBe(1);

    // SNOTEL upstream failure names the station and invents nothing
    clearInMemoryCaches();
    const failMock = createMockFetcher({ failSnotel: true });
    const appFail = createApp({ fetchFn: failMock.fetchFn });
    const fallbackObsRes = await appFail.request("/v1/resorts/snowbird/observations");
    expect(fallbackObsRes.status).toBe(200);
    const fallbackObs = ObservationsResponseSchema.parse(await fallbackObsRes.json());
    expect(fallbackObs.stations).toEqual([]);
    expect(fallbackObs.unavailableStations?.length).toBe(1);

    const notFoundRes = await app.request("/v1/resorts/unknown-peak/observations");
    expect(notFoundRes.status).toBe(404);
  });

  it("GET /v1/compare supports featured resorts and ?slugs= filtering", async () => {
    const mock = createMockFetcher();
    const app = createApp({ fetchFn: mock.fetchFn });

    const slugsRes = await app.request("/v1/compare?slugs=alta,chamonix");
    expect(slugsRes.status).toBe(200);
    const slugItems = z.array(CompareResortItemSchema).parse(await slugsRes.json());
    expect(slugItems.map((i) => i.slug)).toEqual(["alta", "chamonix"]);

    const featuredRes = await app.request("/v1/compare");
    expect(featuredRes.status).toBe(200);
    const featuredItems = z.array(CompareResortItemSchema).parse(await featuredRes.json());
    expect(featuredItems.length).toBe(RESORTS_CATALOG.filter((r) => r.featured).length);

    const invalidRes = await app.request("/v1/compare?slugs=nope");
    expect(invalidRes.status).toBe(404);
  });

  it("GET /v1/accuracy returns AccuracyScorecard from fixture or D1 snapshot", async () => {
    const app = createApp();
    const res = await app.request("/v1/accuracy");
    expect(res.status).toBe(200);
    const scorecard = AccuracyScorecardSchema.parse(await res.json());
    expect(scorecard.powderBenchCompatible).toBe(true);
    expect(scorecard.models.length).toBeGreaterThan(0);

    // Verify D1 verification_snapshots takes precedence when bound
    const customScorecard = {
      ...scorecard,
      benchmarkName: "Cirque D1 Live Snapshot",
    };
    const { db: mockDb, sqlite } = createMockD1Database();
    sqlite
      .query(
        `INSERT INTO verification_snapshots (
          id, benchmark_name, region, reference_station, evaluation_period, updated_at, scorecard_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        "snap-1",
        customScorecard.benchmarkName,
        "Wasatch",
        "1308:UT:SNTL",
        "2026-12",
        "2026-12-10T12:00:00.000Z",
        JSON.stringify(customScorecard),
      );

    const env: Env = { DB: mockDb };
    const d1Res = await app.request("/v1/accuracy", {}, env);
    expect(d1Res.status).toBe(200);
    const d1Body = AccuracyScorecardSchema.parse(await d1Res.json());
    expect(d1Body.benchmarkName).toBe("Cirque D1 Live Snapshot");
  });

  it("supports R2 bucket caching and scheduled featured resort refresh", async () => {
    const r2Store = new Map<string, string>();
    const mockBucket = {
      get: async (key: string) => {
        const val = r2Store.get(key);
        if (!val) return null;
        return { json: async () => JSON.parse(val) };
      },
      put: async (key: string, value: string) => {
        r2Store.set(key, value);
      },
    } as unknown as R2Bucket;

    const mock = createMockFetcher();
    const env: Env = { FORECAST_BUCKET: mockBucket };

    const result = await refreshFeaturedResorts(env, { fetchFn: mock.fetchFn });
    expect(result.failed).toEqual([]);
    expect(result.refreshed.length).toBe(RESORTS_CATALOG.filter((r) => r.featured).length);
    expect(r2Store.has("forecasts/alta.json")).toBe(true);

    // Clear in-memory cache so we prove R2 serves the cached hit
    clearInMemoryCaches();
    const app = createApp({ fetchFn: mock.fetchFn });
    const callsBefore = mock.openMeteoCalls();
    const r2HitRes = await app.request("/v1/resorts/alta/forecast", {}, env);
    expect(r2HitRes.status).toBe(200);
    const hitForecast = ForecastResponseSchema.parse(await r2HitRes.json());
    expect(hitForecast.provenance.cacheStatus).toBe("hit");
    expect(mock.openMeteoCalls()).toBe(callsBefore);
  });

  it("GET /v1/resorts/search combines curated matches with Open-Meteo Geocoding and deduplicates", async () => {
    const mock = createMockFetcher();
    const app = createApp({ fetchFn: mock.fetchFn });

    const altaRes = await app.request("/v1/resorts/search?q=alta");
    expect(altaRes.status).toBe(200);
    const altaResults = z.array(SearchLocationResultSchema).parse(await altaRes.json());
    expect(altaResults.length).toBe(2);
    expect(altaResults[0]?.isCurated).toBe(true);
    expect(altaResults[0]?.slug).toBe("alta");
    expect(altaResults[0]?.elevationM).toBe(2945);
    expect(altaResults[1]?.isCurated).toBe(false);
    expect(altaResults[1]?.country).toBe("NO");
    expect(altaResults[1]?.elevationM).toBe(1800);

    // Short query (< 2 chars) skips external geocoding
    const callsBeforeShort = mock.geocodingCalls();
    const shortRes = await app.request("/v1/resorts/search?q=a");
    expect(shortRes.status).toBe(200);
    const shortResults = z.array(SearchLocationResultSchema).parse(await shortRes.json());
    expect(shortResults.length).toBeGreaterThan(0);
    expect(mock.geocodingCalls()).toBe(callsBeforeShort);

    // Empty query returns empty array
    const emptyRes = await app.request("/v1/resorts/search?q=");
    expect(emptyRes.status).toBe(200);
    expect(await emptyRes.json()).toEqual([]);

    // Non-curated query returns Open-Meteo Geocoding location
    const silvertonRes = await app.request("/v1/resorts/search?q=Silverton");
    expect(silvertonRes.status).toBe(200);
    const silvertonResults = z.array(SearchLocationResultSchema).parse(await silvertonRes.json());
    expect(silvertonResults.some((r) => !r.isCurated && r.name === "Silverton")).toBe(true);

    // Geocoding failure gracefully falls back to curated matches
    const failMock = createMockFetcher({ failGeocoding: true });
    const appFail = createApp({ fetchFn: failMock.fetchFn });
    const failRes = await appFail.request("/v1/resorts/search?q=alta");
    expect(failRes.status).toBe(200);
    const failResults = z.array(SearchLocationResultSchema).parse(await failRes.json());
    expect(failResults.length).toBe(1);
    expect(failResults[0]?.slug).toBe("alta");
  });

  it("GET /v1/resorts/search does not edge-cache a curated-only result when geocoding failed", async () => {
    const failMock = createMockFetcher({ failGeocoding: true });
    const appFail = createApp({ fetchFn: failMock.fetchFn });
    const failRes = await appFail.request("/v1/resorts/search?q=alta");
    expect(failRes.status).toBe(200);
    expect(failRes.headers.get("Cache-Control")).toBe("no-store");

    const rejectMock = createMockFetcher();
    const appReject = createApp({
      fetchFn: (input, init) => {
        if (String(input).includes("geocoding-api")) {
          return Promise.resolve(new Response("busy", { status: 503 }));
        }
        return rejectMock.fetchFn(input, init);
      },
    });
    const rejectRes = await appReject.request("/v1/resorts/search?q=alta");
    expect(rejectRes.headers.get("Cache-Control")).toBe("no-store");

    // A query too short to geocode is complete as-is and stays cacheable
    const shortRes = await appFail.request("/v1/resorts/search?q=a");
    expect(shortRes.headers.get("Cache-Control")).toBe("public, max-age=300, s-maxage=1800");
  });

  it("GET /v1/dashboard treats a whitespace-only ?limit= as absent, like an empty one", async () => {
    const mock = createMockFetcher();
    const app = createApp({ fetchFn: mock.fetchFn });
    for (const limit of ["", "%20", "%20%20"]) {
      const res = await app.request(`/v1/dashboard?slugs=alta,snowbird,chamonix&limit=${limit}`);
      expect(res.status).toBe(200);
      const body = DashboardResponseSchema.parse(await res.json());
      expect(body.leaders).toHaveLength(3);
    }
  });

  it("GET /v1/forecast/point synthesizes a Resort and returns full multi-model ForecastResponse", async () => {
    const mock = createMockFetcher();
    const app = createApp({ fetchFn: mock.fetchFn });

    const res = await app.request(
      "/v1/forecast/point?lat=40.592&lon=-111.644&name=Mt%20Superior&elevationM=3360&timezone=America/Denver",
    );
    expect(res.status).toBe(200);
    const forecast = ForecastResponseSchema.parse(await res.json());

    expect(forecast.resortSlug).toBe("point-40.60--111.64");
    expect(forecast.resortName).toBe("Mt Superior");
    expect(forecast.timezone).toBe("America/Denver");
    expect(forecast.bands.base.elevationM).toBe(2960);
    expect(forecast.bands.mid.elevationM).toBe(3360);
    expect(forecast.bands.summit.elevationM).toBe(3810);
    expect(forecast.models.length).toBe(6);
    expect(forecast.briefing.headline).toContain("Mt Superior Mid");
    expect(forecast.bands.summit.currentTempC).toBeLessThan(forecast.bands.mid.currentTempC);
    expect(forecast.bands.mid.currentTempC).toBeLessThan(forecast.bands.base.currentTempC);

    // Optional params default cleanly
    const defaultRes = await app.request("/v1/forecast/point?lat=46.50&lon=7.90");
    expect(defaultRes.status).toBe(200);
    const defaultForecast = ForecastResponseSchema.parse(await defaultRes.json());
    expect(defaultForecast.resortSlug).toBe("point-46.50-7.90");
    expect(defaultForecast.resortName).toBe("Custom Peak");
    expect(defaultForecast.timezone).toBe("UTC");
    expect(defaultForecast.bands.base.elevationM).toBe(2000);
    expect(defaultForecast.bands.mid.elevationM).toBe(2400);
    expect(defaultForecast.bands.summit.elevationM).toBe(2850);
    expect(defaultForecast.models.length).toBe(3);

    // Optional region/country query params from legacy/Apple clients are accepted cleanly
    const withRegionRes = await app.request(
      "/v1/forecast/point?lat=40.588&lon=-111.638&elevationM=3000&name=Mount+Superior&region=Wasatch&country=US&timezone=America%2FDenver",
    );
    expect(withRegionRes.status).toBe(200);
    const withRegionForecast = ForecastResponseSchema.parse(await withRegionRes.json());
    expect(withRegionForecast.resortName).toBe("Mount Superior");
    expect(withRegionForecast.region).toBe("Wasatch");

    // Invalid coordinates return 400
    const badLat = await app.request("/v1/forecast/point?lat=95&lon=-111");
    expect(badLat.status).toBe(400);
    const missingLon = await app.request("/v1/forecast/point?lat=40.5");
    expect(missingLon.status).toBe(400);
  });

  it("GET /v1/resorts/:slug/alerts fetches and caches US NWS alerts and handles non-US/errors", async () => {
    const r2Store = new Map<string, string>();
    const mockBucket = {
      get: async (key: string) => {
        const val = r2Store.get(key);
        if (!val) return null;
        return { json: async () => JSON.parse(val) };
      },
      put: async (key: string, value: string) => {
        r2Store.set(key, value);
      },
    } as unknown as R2Bucket;

    const mock = createMockFetcher();
    const env: Env = { FORECAST_BUCKET: mockBucket };
    const app = createApp({ fetchFn: mock.fetchFn });

    const res1 = await app.request("/v1/resorts/alta/alerts", {}, env);
    expect(res1.status).toBe(200);
    const alerts1 = AlertsResponseSchema.parse(await res1.json());
    expect(alerts1.resortSlug).toBe("alta");
    expect(alerts1.alerts.length).toBe(1);
    expect(alerts1.alerts[0]?.event).toBe("Winter Storm Warning");
    expect(alerts1.alerts[0]?.severity).toBe("severe");
    expect(alerts1.alerts[0]?.source).toBe("NWS Salt Lake City UT");
    expect(mock.nwsCalls()).toBe(1);
    expect((mock.lastNwsHeaders() as Record<string, string>)["User-Agent"]).toBe(
      "CirqueWeather/0.1 (open-source)",
    );
    expect(r2Store.has("alerts/alta.json")).toBe(true);

    // Second call hits cache (prove R2 cache works after clearing in-memory cache)
    clearInMemoryCaches();
    const res2 = await app.request("/v1/resorts/alta/alerts", {}, env);
    expect(res2.status).toBe(200);
    const alerts2 = AlertsResponseSchema.parse(await res2.json());
    expect(alerts2.alerts.length).toBe(1);
    expect(mock.nwsCalls()).toBe(1);

    // Non-US resort skips NWS and returns empty alerts
    const chamRes = await app.request("/v1/resorts/chamonix/alerts", {}, env);
    expect(chamRes.status).toBe(200);
    const chamAlerts = AlertsResponseSchema.parse(await chamRes.json());
    expect(chamAlerts).toMatchObject({ status: "not_covered", alerts: [] });
    expect(mock.nwsCalls()).toBe(1);

    // Unknown resort returns 404
    const notFoundRes = await app.request("/v1/resorts/unknown-resort/alerts", {}, env);
    expect(notFoundRes.status).toBe(404);

    // Upstream NWS failure is reported as unavailable, not as no alerts, and is not cached
    clearInMemoryCaches();
    const failMock = createMockFetcher({ failNws: true });
    const appFail = createApp({ fetchFn: failMock.fetchFn });
    const failRes = await appFail.request("/v1/resorts/snowbird/alerts");
    expect(failRes.status).toBe(200);
    const failAlerts = AlertsResponseSchema.parse(await failRes.json());
    expect(failAlerts).toMatchObject({ status: "unavailable", alerts: [] });
  });

  it("mapNwsFeatures prefers CAP ends over expires for alert expiration (#307)", () => {
    const mapped = mapNwsFeatures(
      [
        {
          id: "watch-1",
          properties: {
            id: "watch-1",
            event: "Winter Storm Watch",
            severity: "Moderate",
            headline: "Winter Storm Watch",
            description: "Heavy snow possible.",
            onset: "2026-12-18T18:00:00Z",
            expires: "2026-12-17T12:00:00Z",
            ends: "2026-12-20T06:00:00Z",
            senderName: "NWS Salt Lake City UT",
          },
        },
        {
          id: "advisory-fallback",
          properties: {
            id: "advisory-fallback",
            event: "Winter Weather Advisory",
            severity: "Minor",
            headline: "Winter Weather Advisory",
            description: "Light snow.",
            onset: "2026-12-17T18:00:00Z",
            expires: "2026-12-18T06:00:00Z",
            ends: null,
            senderName: "NWS Salt Lake City UT",
          },
        },
      ],
      "2026-12-17T00:00:00Z",
    );

    expect(mapped).toHaveLength(2);
    expect(mapped[0]?.startsAt).toBe("2026-12-18T18:00:00Z");
    expect(mapped[0]?.expiresAt).toBe("2026-12-20T06:00:00Z");
    expect(mapped[1]?.expiresAt).toBe("2026-12-18T06:00:00Z");
  });

  it("selectModelsForResort routes regional high-res NWP models across US, CA, EU, JP, and SH", async () => {
    const cases: Array<{
      slug: string;
      expectedOpenMeteoIds: string[];
      expectedModelIds: string[];
    }> = [
      {
        slug: "alta",
        expectedOpenMeteoIds: [
          "ecmwf_ifs025",
          "ncep_hrrr_conus",
          "ncep_nbm_conus",
          "gfs_global",
          "gem_seamless",
          "icon_seamless",
        ],
        expectedModelIds: ["ecmwf_ifs", "noaa_hrrr", "noaa_nbm", "noaa_gfs", "msc_gem", "dwd_icon"],
      },
      {
        slug: "whistler-blackcomb",
        expectedOpenMeteoIds: ["ecmwf_ifs025", "gem_seamless", "gfs_seamless", "icon_seamless"],
        expectedModelIds: ["ecmwf_ifs", "msc_gem", "noaa_gfs", "dwd_icon"],
      },
      {
        slug: "chamonix",
        expectedOpenMeteoIds: [
          "ecmwf_ifs025",
          "icon_seamless",
          "meteofrance_seamless",
          "gfs_seamless",
        ],
        expectedModelIds: ["ecmwf_ifs", "dwd_icon", "meteofrance_arome", "noaa_gfs"],
      },
      {
        slug: "niseko",
        expectedOpenMeteoIds: ["ecmwf_ifs025", "jma_seamless", "gfs_seamless", "icon_seamless"],
        expectedModelIds: ["ecmwf_ifs", "jma_msm", "noaa_gfs", "dwd_icon"],
      },
      {
        slug: "portillo",
        expectedOpenMeteoIds: ["ecmwf_ifs025", "icon_seamless", "gfs_seamless"],
        expectedModelIds: ["ecmwf_ifs", "dwd_icon", "noaa_gfs"],
      },
    ];

    const mock = createMockFetcher();
    const app = createApp({ fetchFn: mock.fetchFn });

    for (const tc of cases) {
      const resort = getResortBySlug(tc.slug);
      expect(resort).toBeDefined();
      if (!resort) continue;

      const selected = selectModelsForResort(resort);
      expect(selected.map((m) => m.openMeteoId)).toEqual(tc.expectedOpenMeteoIds);
      const weightSum = selected.reduce((sum, m) => sum + m.baseWeight, 0);
      expect(weightSum).toBeCloseTo(1, 5);

      const res = await app.request(`/v1/resorts/${tc.slug}/forecast`);
      expect(res.status).toBe(200);
      const forecast = ForecastResponseSchema.parse(await res.json());
      expect(forecast.models.map((m) => m.modelId)).toEqual(tc.expectedModelIds);
      expect(forecast.provenance.modelsUsed).toEqual(tc.expectedModelIds);
    }

    // Verify metadata for newly registered regional models
    const whistler = getResortBySlug("whistler-blackcomb");
    const chamonix = getResortBySlug("chamonix");
    const niseko = getResortBySlug("niseko");
    expect(
      whistler && selectModelsForResort(whistler).find((m) => m.openMeteoId === "gem_seamless"),
    ).toMatchObject({
      displayName: "GEM Regional",
      provider: "MSC",
      resolutionKm: 2.5,
    });
    expect(
      chamonix &&
        selectModelsForResort(chamonix).find((m) => m.openMeteoId === "meteofrance_seamless"),
    ).toMatchObject({
      displayName: "Météo-France AROME/ARPEGE",
      provider: "Météo-France",
      resolutionKm: 2.5,
    });
    expect(
      niseko && selectModelsForResort(niseko).find((m) => m.openMeteoId === "jma_seamless"),
    ).toMatchObject({
      displayName: "JMA GSM/MSM",
      provider: "JMA",
      resolutionKm: 5.0,
    });

    // US resort outside CONUS (e.g. Alaska) falls back to global suite rather than CONUS HRRR/NBM
    const alta = getResortBySlug("alta");
    expect(alta).toBeDefined();
    if (alta) {
      const alaskaResort = { ...alta, slug: "alyeska", latitude: 60.97, longitude: -149.1 };
      expect(selectModelsForResort(alaskaResort).map((m) => m.openMeteoId)).toEqual([
        "ecmwf_ifs025",
        "icon_seamless",
        "gfs_seamless",
      ]);
    }
  });

  it("GET /v1/resorts supports ?continent= filtering across the 40-resort catalog", async () => {
    const app = createApp();
    expect(RESORTS_CATALOG.length).toBe(40);

    const expectations: Array<{
      continent: string;
      expectedCount: number;
      check: (resorts: ReturnType<typeof ResortSchema.parse>[]) => boolean;
    }> = [
      {
        continent: "wasatch",
        expectedCount: 9,
        check: (resorts) => resorts.every((r) => r.region.toLowerCase().includes("wasatch")),
      },
      {
        continent: "north-america",
        expectedCount: 25,
        check: (resorts) => resorts.every((r) => r.country === "US" || r.country === "CA"),
      },
      {
        continent: "europe",
        expectedCount: 8,
        check: (resorts) =>
          resorts.every((r) => ["FR", "CH", "AT", "IT", "SE"].includes(r.country)),
      },
      {
        continent: "japan",
        expectedCount: 4,
        check: (resorts) => resorts.every((r) => r.country === "JP"),
      },
      {
        continent: "southern-hemisphere",
        expectedCount: 3,
        check: (resorts) =>
          resorts.every((r) => r.latitude < 0 && ["CL", "NZ", "AU"].includes(r.country)),
      },
    ];

    for (const item of expectations) {
      const res = await app.request(`/v1/resorts?continent=${item.continent}`);
      expect(res.status).toBe(200);
      const data = z.array(ResortSchema).parse(await res.json());
      expect(data.length).toBe(item.expectedCount);
      expect(item.check(data)).toBe(true);
    }

    // Combines cleanly with ?featured=true and ?region=
    const euFeaturedRes = await app.request("/v1/resorts?continent=europe&featured=true");
    expect(euFeaturedRes.status).toBe(200);
    const euFeatured = z.array(ResortSchema).parse(await euFeaturedRes.json());
    expect(euFeatured.map((r) => r.slug)).toEqual(["chamonix", "zermatt"]);

    const naCoastRes = await app.request("/v1/resorts?continent=north-america&region=Coast");
    expect(naCoastRes.status).toBe(200);
    const naCoast = z.array(ResortSchema).parse(await naCoastRes.json());
    expect(naCoast.map((r) => r.slug)).toEqual(["whistler-blackcomb"]);

    const unknownRes = await app.request("/v1/resorts?continent=antarctica");
    expect(unknownRes.status).toBe(200);
    expect(await unknownRes.json()).toEqual([]);
  });

  it("enforces per-IP rate limiting on dynamic endpoints and snaps point coordinates", async () => {
    const mock = createMockFetcher();
    const app = createApp({ fetchFn: mock.fetchFn });

    const snapRes = await app.request(
      "/v1/forecast/point?lat=40.5881&lon=-111.6371&name=Mt%20Superior",
    );
    expect(snapRes.status).toBe(200);
    const snapped = ForecastResponseSchema.parse(await snapRes.json());
    // Snapped to 0.02° grid
    expect(snapped.resortSlug).toBe("point-40.58--111.64");

    const headers = { "cf-connecting-ip": "203.0.113.42" };
    for (let i = 0; i < 60; i++) {
      const ok = await app.request("/v1/resorts/search?q=alta", { headers });
      expect(ok.status).toBe(200);
    }
    const limited = await app.request("/v1/resorts/search?q=alta", { headers });
    expect(limited.status).toBe(429);
    expect(limited.headers.get("Retry-After")).toBe("60");
  });

  it("evaluateCirqueEdgeModel produces monotonic quantiles, DGZ/lake-effect boosts, and sub-5ms runtime", () => {
    expect(isCirqueEdgeModelWeights(DEFAULT_CIRQUE_EDGE_MODEL)).toBe(true);
    expect(isCirqueEdgeModelWeights({ version: "bad" })).toBe(false);

    const startMs = performance.now();
    const out = evaluateCirqueEdgeModel(
      {
        precipMm: 18,
        precipSpreadMm: 3.5,
        tempC: -13.5,
        rhPct: 92,
        windKph: 16,
        windDirDeg: 320,
        aspectDeg: 335,
        elevationM: 2945,
        horizonHours: 24,
      },
      DEFAULT_CIRQUE_EDGE_MODEL,
    );
    const elapsedMs = performance.now() - startMs;
    expect(elapsedMs).toBeLessThan(5);

    expect(out.sweP10Mm).toBeGreaterThanOrEqual(0);
    expect(out.sweP10Mm).toBeLessThanOrEqual(out.sweP50Mm);
    expect(out.sweP50Mm).toBeLessThanOrEqual(out.sweP90Mm);
    expect(out.snowP10Cm).toBeGreaterThanOrEqual(0);
    expect(out.snowP10Cm).toBeLessThanOrEqual(out.snowP50Cm);
    expect(out.snowP50Cm).toBeLessThanOrEqual(out.snowP90Cm);

    // DGZ temperature (-14 C) yields higher SLR & snow than warmer marginal snow (-2 C)
    const dgzOut = evaluateCirqueEdgeModel({
      precipMm: 15,
      tempC: -14,
      rhPct: 90,
      windKph: 14,
      elevationM: 2800,
    });
    const warmOut = evaluateCirqueEdgeModel({
      precipMm: 15,
      tempC: -2,
      rhPct: 90,
      windKph: 14,
      elevationM: 2800,
    });
    expect(dgzOut.slrP50).toBeGreaterThan(warmOut.slrP50);
    expect(dgzOut.snowP50Cm).toBeGreaterThan(warmOut.snowP50Cm);

    // Lake-effect enhancement increases SLR and p50 snowfall
    const lakeOut = evaluateCirqueEdgeModel({
      precipMm: 15,
      tempC: -10,
      rhPct: 88,
      windKph: 16,
      lakeEffectIndex: 1,
    });
    const nonLakeOut = evaluateCirqueEdgeModel({
      precipMm: 15,
      tempC: -10,
      rhPct: 88,
      windKph: 16,
      lakeEffectIndex: 0,
    });
    expect(lakeOut.slrP50).toBeGreaterThan(nonLakeOut.slrP50);
    expect(lakeOut.snowP50Cm).toBeGreaterThan(nonLakeOut.snowP50Cm);

    // Zero precip yields zero snow/SWE quantiles
    const dryOut = evaluateCirqueEdgeModel({ precipMm: 0, tempC: -12 });
    expect(dryOut).toEqual({
      sweP10Mm: 0,
      sweP50Mm: 0,
      sweP90Mm: 0,
      slrP50: 0,
      snowP10Cm: 0,
      snowP50Cm: 0,
      snowP90Cm: 0,
    });
  });

  it("loadCirqueEdgeModel reads R2 weights when valid and falls back safely otherwise", async () => {
    expect(await loadCirqueEdgeModel(undefined)).toEqual(DEFAULT_CIRQUE_EDGE_MODEL);

    const customWeights = CirqueEdgeModelWeightsSchema.parse({
      version: "edge-ml-v3-trained-2026",
      sweBiasSlope: 1.09,
      sweSpreadScale: 1.22,
      slrBase: 9.8,
      slrDgzBoost: 6.1,
      slrWindPenalty: 0.08,
      slrLakeEffectBoost: 2.7,
      windwardOrographicGain: 0.21,
    });

    const r2Store = new Map<string, string>([
      [CIRQUE_CONUS_MODEL_R2_KEY, JSON.stringify(customWeights)],
    ]);
    const mockBucket = {
      get: async (key: string) => {
        const val = r2Store.get(key);
        if (!val) return null;
        return { json: async () => JSON.parse(val) };
      },
    } as unknown as R2Bucket;

    const loaded = await loadCirqueEdgeModel(mockBucket);
    expect(loaded).toEqual(customWeights);

    // Invalid weights payload in R2 falls back to DEFAULT_CIRQUE_EDGE_MODEL
    r2Store.set(CIRQUE_CONUS_MODEL_R2_KEY, JSON.stringify({ version: "broken" }));
    expect(await loadCirqueEdgeModel(mockBucket)).toEqual(DEFAULT_CIRQUE_EDGE_MODEL);

    // Missing object or R2 error falls back cleanly
    r2Store.clear();
    expect(await loadCirqueEdgeModel(mockBucket)).toEqual(DEFAULT_CIRQUE_EDGE_MODEL);

    const failingBucket = {
      get: async () => {
        throw new Error("R2 unavailable");
      },
    } as unknown as R2Bucket;
    expect(await loadCirqueEdgeModel(failingBucket)).toEqual(DEFAULT_CIRQUE_EDGE_MODEL);

    expect(selectEdgeModelKey("US")).toBe("models/cirque-3.0-conus.json");
    expect(selectEdgeModelKey("JP")).toBe("models/cirque-3.2-global-residual.json");
    expect(selectEdgeModelKey("CH")).toBe("models/cirque-3.2-global-residual.json");
    const usV4Weights = CirqueEdgeModelWeightsSchema.parse({
      ...customWeights,
      version: "edge-ml-v4-trained-2026",
    });
    const globalV4Weights = CirqueEdgeModelWeightsSchema.parse({
      ...customWeights,
      version: "edge-ml-global-v4",
    });
    const globalV5Weights = CirqueEdgeModelWeightsSchema.parse({
      ...customWeights,
      version: "edge-ml-global-v5",
    });
    const globalV6Weights = CirqueEdgeModelWeightsSchema.parse({
      ...customWeights,
      version: "edge-ml-global-v6",
    });
    const dualStore = new Map<string, string>([
      ["models/edge_model_v3.json", JSON.stringify(customWeights)],
      ["models/edge_model_v4.json", JSON.stringify(usV4Weights)],
      ["models/edge_model_global_v4.json", JSON.stringify(globalV4Weights)],
      ["models/edge_model_global_v5.json", JSON.stringify(globalV5Weights)],
      ["models/edge_model_global_v6.json", JSON.stringify(globalV6Weights)],
    ]);
    const dualBucket = {
      get: async (key: string) => {
        const val = dualStore.get(key);
        return val ? { json: async () => JSON.parse(val) } : null;
      },
    } as unknown as R2Bucket;
    expect((await loadEdgeModelForCountry(dualBucket, "US")).version).toBe("edge-ml-v4-trained-2026");
    expect((await loadEdgeModelForCountry(dualBucket, "JP")).version).toBe("edge-ml-global-v6");
    dualStore.delete("models/edge_model_global_v6.json");
    expect((await loadEdgeModelForCountry(dualBucket, "JP")).version).toBe("edge-ml-global-v5");
    dualStore.delete("models/edge_model_global_v5.json");
    expect((await loadEdgeModelForCountry(dualBucket, "JP")).version).toBe("edge-ml-global-v4");
    dualStore.delete("models/edge_model_global_v4.json");
    expect((await loadEdgeModelForCountry(dualBucket, "JP")).version).toBe("edge-ml-v4-trained-2026");
    dualStore.delete("models/edge_model_v4.json");
    expect((await loadEdgeModelForCountry(dualBucket, "US")).version).toBe("edge-ml-v3-trained-2026");
    expect((await loadEdgeModelForCountry(dualBucket, "JP")).version).toBe("edge-ml-v3-trained-2026");
    dualStore.delete("models/edge_model_v3.json");
    expect((await loadEdgeModelForCountry(dualBucket, "US")).version).toBe(DEFAULT_CIRQUE_EDGE_MODEL.version);
  });

  it("GET /v1/accuracy/ledger returns valid schema with and without D1 and archives during refresh", async () => {
    const app = createApp();

    // Without D1 bound -> returns empty ledger summary
    const emptyRes = await app.request("/v1/accuracy/ledger");
    expect(emptyRes.status).toBe(200);
    const emptyBody = VerificationLedgerResponseSchema.parse(await emptyRes.json());
    expect(emptyBody).toEqual({
      entries: [],
      scores: [],
      totalArchived: 0,
      source: "empty",
    });

    // In-memory SQLite-backed D1 recording forecast_runs / forecast_ledger inserts and serving queries
    const { db: mockDb, sqlite } = createMockD1Database();
    sqlite
      .query(
        `INSERT INTO verification_scores (
          id, ledger_id, resort_slug, observed_snow_cm, observed_swe_mm,
          cirque_error_cm, crps_cm, within_p10_p90, raw_model_errors_json, scored_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        "score-alta-1",
        "alta:2026-12-10T00:00:00.000Z:24h:mid",
        "alta",
        24.5,
        18.2,
        -1.4,
        0.95,
        1,
        JSON.stringify({ ecmwf_ifs: -3.2, noaa_hrrr: -2.1 }),
        "2026-12-11T00:05:00.000Z",
      );

    const mock = createMockFetcher();
    const env: Env = { DB: mockDb };
    const refreshRes = await refreshFeaturedResorts(env, { fetchFn: mock.fetchFn });
    expect(refreshRes.failed).toEqual([]);
    const featuredCount = RESORTS_CATALOG.filter((r) => r.featured).length;
    const ledgerRows = sqlite.query("SELECT * FROM forecast_ledger").all() as Array<{
      band_key: string;
      horizon_hours: number;
    }>;
    const forecastRunCount = sqlite.query("SELECT COUNT(*) AS total FROM forecast_runs").get() as {
      total: number;
    };
    expect(forecastRunCount.total).toBe(featuredCount);
    expect(ledgerRows.length).toBe(featuredCount * 2);
    expect(ledgerRows.every((r) => r.band_key === "mid")).toBe(true);
    expect(ledgerRows.some((r) => r.horizon_hours === 24)).toBe(true);
    expect(ledgerRows.some((r) => r.horizon_hours === 48)).toBe(true);

    const d1Res = await app.request("/v1/accuracy/ledger?resort=alta&limit=2", {}, env);
    expect(d1Res.status).toBe(200);
    const d1Body = VerificationLedgerResponseSchema.parse(await d1Res.json());
    expect(d1Body.source).toBe("d1");
    expect(d1Body.totalArchived).toBe(2);
    expect(d1Body.entries.length).toBe(2);
    expect(d1Body.entries.every((e) => e.resortSlug === "alta")).toBe(true);
    expect(d1Body.entries.map((e) => e.horizonHours).sort((a, b) => a - b)).toEqual([24, 48]);
    expect(d1Body.entries[0]?.edgeModelVersion).toBe(DEFAULT_CIRQUE_EDGE_MODEL.version);
    expect(Object.keys(d1Body.entries[0]?.modelTotals ?? {}).length).toBeGreaterThan(0);
    expect(d1Body.scores.length).toBe(1);
    expect(d1Body.scores[0]?.withinP10P90).toBe(true);

    // D1 errors during scheduled refresh never fail the refresh
    const brokenDb = {
      prepare: () => {
        throw new Error("D1 write failure");
      },
    } as unknown as D1Database;
    const brokenRefresh = await refreshFeaturedResorts(
      { DB: brokenDb },
      { fetchFn: mock.fetchFn },
    );
    expect(brokenRefresh.failed).toEqual([]);
  });

  it("enforces cost guardrails on /v1/compare, /v1/accuracy/ledger, /v1/forecast/point, and /v1/resorts/search", async () => {
    const mock = createMockFetcher();
    const app = createApp({ fetchFn: mock.fetchFn });

    // 1. GET /v1/compare caps ?slugs= to at most 15 unique valid resorts
    const twentySlugs = RESORTS_CATALOG.slice(0, 20).map((r) => r.slug);
    const compareRes = await app.request(`/v1/compare?slugs=${twentySlugs.join(",")}`);
    expect(compareRes.status).toBe(200);
    expect(compareRes.headers.get("X-Cirque-Slug-Cap")).toBe("15");
    const compareItems = z.array(CompareResortItemSchema).parse(await compareRes.json());
    expect(compareItems.length).toBeLessThanOrEqual(15);
    expect(compareItems.length).toBe(15);
    expect(compareItems.map((item) => item.slug)).toEqual(twentySlugs.slice(0, 15));
    expect(mock.openMeteoCalls()).toBe(15);

    // 2. GET /v1/accuracy/ledger clamps ?limit= strictly to [1, 500]
    const { db: mockDb, sqlite } = createMockD1Database();
    const insertLedger = sqlite.query(
      `INSERT INTO forecast_ledger (
        id, resort_slug, issued_at, target_window_start, target_window_end,
        horizon_hours, band_key, cirque_p10_cm, cirque_p50_cm, cirque_p90_cm,
        model_totals_json, edge_model_version
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (let i = 0; i < 120; i++) {
      const hour = String(i % 24).padStart(2, "0");
      const day = String(1 + Math.floor(i / 24)).padStart(2, "0");
      const issuedAt = `2026-12-${day}T${hour}:00:00.000Z`;
      insertLedger.run(
        `alta:${issuedAt}:24h:mid:${i}`,
        "alta",
        issuedAt,
        issuedAt,
        `2026-12-${day}T${hour}:00:00.000Z`,
        24,
        "mid",
        10,
        15,
        22,
        JSON.stringify({ ecmwf_ifs: 14 }),
        DEFAULT_CIRQUE_EDGE_MODEL.version,
      );
    }

    const ledgerEnv: Env = { DB: mockDb };
    const highLimitRes = await app.request("/v1/accuracy/ledger?limit=9999", {}, ledgerEnv);
    expect(highLimitRes.status).toBe(200);
    const highLimitBody = VerificationLedgerResponseSchema.parse(await highLimitRes.json());
    expect(highLimitBody.totalArchived).toBe(120);
    expect(highLimitBody.entries.length).toBeLessThanOrEqual(500);
    expect(highLimitBody.entries.length).toBe(120);

    const lowLimitRes = await app.request("/v1/accuracy/ledger?limit=0", {}, ledgerEnv);
    expect(lowLimitRes.status).toBe(200);
    const lowLimitBody = VerificationLedgerResponseSchema.parse(await lowLimitRes.json());
    expect(lowLimitBody.entries.length).toBe(1);

    // 3. GET /v1/forecast/point and GET /v1/resorts/search emit edge CDN Cache-Control headers on 200
    const pointRes = await app.request("/v1/forecast/point?lat=40.592&lon=-111.644");
    expect(pointRes.status).toBe(200);
    expect(pointRes.headers.get("Cache-Control")).toContain("s-maxage=1800");
    expect(pointRes.headers.get("Cache-Control")).toBe("public, max-age=300, s-maxage=1800");

    const badPointRes = await app.request("/v1/forecast/point?lat=999&lon=-111.644");
    expect(badPointRes.status).toBe(400);
    expect(badPointRes.headers.get("Cache-Control")).toBe("no-store");

    const searchRes = await app.request("/v1/resorts/search?q=alta");
    expect(searchRes.status).toBe(200);
    expect(searchRes.headers.get("Cache-Control")).toContain("s-maxage=1800");
    expect(searchRes.headers.get("Cache-Control")).toBe("public, max-age=300, s-maxage=1800");
  });

  it("computePinballCrpsCm computes mean quantile pinball loss across p10, p50, and p90", () => {
    expect(computePinballCrpsCm(15, 15, 15, 15)).toBe(0);
    // p10=10 -> 0.1*(15-10)=0.5; p50=15 -> 0; p90=20 -> 0.1*(20-15)=0.5 => mean 1/3 = 0.333
    expect(computePinballCrpsCm(10, 15, 20, 15)).toBe(0.333);
    // Observed above p90 (30): losses 2.0, 7.5, 9.0 => mean 18.5/3 = 6.167
    expect(computePinballCrpsCm(10, 15, 20, 30)).toBe(6.167);
    // Observed below p10 (2): losses 7.2, 6.5, 1.8 => mean 15.5/3 = 5.167
    expect(computePinballCrpsCm(10, 15, 20, 2)).toBe(5.167);
  });

  it("scoreClosedLedgerEntries scores closed 24h/48h windows and skips future, scored, or non-SNOTEL rows", async () => {
    expect(await scoreClosedLedgerEntries({})).toEqual({ scored: 0, skipped: 0 });

    const { db: mockDb, sqlite } = createMockD1Database();
    const insertLedger = sqlite.query(
      `INSERT INTO forecast_ledger (
        id, resort_slug, issued_at, target_window_start, target_window_end,
        horizon_hours, band_key, cirque_p10_cm, cirque_p50_cm, cirque_p90_cm,
        model_totals_json, edge_model_version
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );

    // Closed 24h window for Alta mid band -> nearest SNOTEL station is Snowbird (mock yields sweMm = 309.88)
    insertLedger.run(
      "alta:2026-12-09T00:00:00.000Z:24h:mid",
      "alta",
      "2026-12-09T00:00:00.000Z",
      "2026-12-09T00:00:00.000Z",
      "2026-12-10T00:00:00.000Z",
      24,
      "mid",
      8,
      12,
      16,
      JSON.stringify({ ecmwf_ifs: 14, noaa_hrrr: 9 }),
      DEFAULT_CIRQUE_EDGE_MODEL.version,
    );

    // Closed 48h window for Alta (mock SNOTEL yields snow72hCm = 17.8 => 17.8 * 48/72 = 11.87)
    insertLedger.run(
      "alta:2026-12-08T00:00:00.000Z:48h:mid",
      "alta",
      "2026-12-08T00:00:00.000Z",
      "2026-12-08T00:00:00.000Z",
      "2026-12-10T00:00:00.000Z",
      48,
      "mid",
      15,
      20,
      26,
      JSON.stringify({ ecmwf_ifs: 22, noaa_hrrr: 18 }),
      DEFAULT_CIRQUE_EDGE_MODEL.version,
    );

    // Open future window -> must NOT be scored
    insertLedger.run(
      "alta:2026-12-11T00:00:00.000Z:24h:mid",
      "alta",
      "2026-12-11T00:00:00.000Z",
      "2026-12-11T00:00:00.000Z",
      "2026-12-12T00:00:00.000Z",
      24,
      "mid",
      5,
      10,
      15,
      JSON.stringify({ ecmwf_ifs: 11 }),
      DEFAULT_CIRQUE_EDGE_MODEL.version,
    );

    // Already-scored closed window -> must NOT be re-scored
    insertLedger.run(
      "alta:2026-12-07T00:00:00.000Z:24h:mid",
      "alta",
      "2026-12-07T00:00:00.000Z",
      "2026-12-07T00:00:00.000Z",
      "2026-12-08T00:00:00.000Z",
      24,
      "mid",
      4,
      7,
      11,
      JSON.stringify({ ecmwf_ifs: 6 }),
      DEFAULT_CIRQUE_EDGE_MODEL.version,
    );
    sqlite
      .query(
        `INSERT INTO verification_scores (
          id, ledger_id, resort_slug, observed_snow_cm, observed_swe_mm,
          cirque_error_cm, crps_cm, within_p10_p90, raw_model_errors_json, scored_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        "existing-score-alta",
        "alta:2026-12-07T00:00:00.000Z:24h:mid",
        "alta",
        7,
        250,
        0,
        0.733,
        1,
        JSON.stringify({ ecmwf_ifs: -1 }),
        "2026-12-08T01:00:00.000Z",
      );

    // Non-SNOTEL resort (Chamonix) -> skipped cleanly without calling SNOTEL
    insertLedger.run(
      "chamonix:2026-12-09T00:00:00.000Z:24h:mid",
      "chamonix",
      "2026-12-09T00:00:00.000Z",
      "2026-12-09T00:00:00.000Z",
      "2026-12-10T00:00:00.000Z",
      24,
      "mid",
      10,
      15,
      20,
      JSON.stringify({ ecmwf_ifs: 16 }),
      DEFAULT_CIRQUE_EDGE_MODEL.version,
    );

    const mock = createMockFetcher({ snotelStartMs: LEDGER_SNOTEL_START_MS });
    const now = new Date("2026-12-11T12:00:00.000Z");
    const env: Env = { DB: mockDb };

    const result = await scoreClosedLedgerEntries(env, { now, fetchImpl: mock.fetchFn });
    expect(result).toEqual({ scored: 2, skipped: 1 });
    // Grouped once per resort for Alta (24h + 48h shared one SNOTEL fetch)
    expect(mock.snotelCalls()).toBe(1);

    const rows = sqlite
      .query("SELECT * FROM verification_scores ORDER BY ledger_id ASC")
      .all() as Array<{
      id: string;
      ledger_id: string;
      resort_slug: string;
      observed_snow_cm: number;
      observed_swe_mm: number | null;
      cirque_error_cm: number;
      crps_cm: number;
      within_p10_p90: number;
      raw_model_errors_json: string;
    }>;

    expect(rows.length).toBe(3);

    const score48h = rows.find((r) => r.ledger_id === "alta:2026-12-08T00:00:00.000Z:48h:mid");
    expect(score48h).toBeDefined();
    expect(score48h?.observed_snow_cm).toBe(17.78);
    expect(score48h?.observed_swe_mm).toBe(309.88);
    expect(score48h?.cirque_error_cm).toBe(2.22);
    expect(score48h?.crps_cm).toBe(computePinballCrpsCm(15, 20, 26, 17.78));
    expect(score48h?.within_p10_p90).toBe(1);
    expect(JSON.parse(score48h?.raw_model_errors_json ?? "{}")).toEqual({
      ecmwf_ifs: 4.22,
      noaa_hrrr: 0.22,
    });

    const score24h = rows.find((r) => r.ledger_id === "alta:2026-12-09T00:00:00.000Z:24h:mid");
    expect(score24h).toBeDefined();
    expect(score24h?.observed_snow_cm).toBe(10.16);
    expect(score24h?.observed_swe_mm).toBe(309.88);
    expect(score24h?.cirque_error_cm).toBe(1.84);
    expect(score24h?.crps_cm).toBe(computePinballCrpsCm(8, 12, 16, 10.16));
    expect(score24h?.within_p10_p90).toBe(1);
    expect(JSON.parse(score24h?.raw_model_errors_json ?? "{}")).toEqual({
      ecmwf_ifs: 3.84,
      noaa_hrrr: -1.16,
    });

    // Future window was not scored
    expect(rows.some((r) => r.ledger_id === "alta:2026-12-11T00:00:00.000Z:24h:mid")).toBe(false);

    // Re-running does not re-score already-scored rows or call SNOTEL for Alta again
    const secondRun = await scoreClosedLedgerEntries(env, { now, fetchImpl: mock.fetchFn });
    expect(secondRun).toEqual({ scored: 0, skipped: 1 });
    expect(mock.snotelCalls()).toBe(1);

    // SNOTEL upstream failure skips gracefully without recording synthetic 0 cm scores
    insertLedger.run(
      "snowbird:2026-12-09T00:00:00.000Z:24h:mid",
      "snowbird",
      "2026-12-09T00:00:00.000Z",
      "2026-12-09T00:00:00.000Z",
      "2026-12-10T00:00:00.000Z",
      24,
      "mid",
      10,
      14,
      18,
      JSON.stringify({ ecmwf_ifs: 15 }),
      DEFAULT_CIRQUE_EDGE_MODEL.version,
    );
    const failMock = createMockFetcher({ failSnotel: true });
    const failRun = await scoreClosedLedgerEntries(env, { now, fetchImpl: failMock.fetchFn });
    expect(failRun).toEqual({ scored: 0, skipped: 2 });
  });

  it("scoreClosedLedgerEntries aligns late-scored SNOTEL rows, handles hourly gaps, and skips unavailable windows (#356)", async () => {
    const { db: mockDb, sqlite } = createMockD1Database();
    const insertLedger = sqlite.query(
      `INSERT INTO forecast_ledger (
        id, resort_slug, issued_at, target_window_start, target_window_end,
        horizon_hours, band_key, cirque_p10_cm, cirque_p50_cm, cirque_p90_cm,
        model_totals_json, edge_model_version
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );

    // 1. Late-scored Alta 24h window (5 days before `now`):
    //    Primary station 1308:UT:SNTL is empty (partial outage); secondary 766:UT:SNTL has
    //    20.0 in at 2026-12-05T01:00Z (1h gap at start) and 25.0 in at 2026-12-06T00:00Z => 12.7 cm,
    //    even though current depth at `now` (2026-12-11) is flat (0 cm 24h delta).
    insertLedger.run(
      "alta:2026-12-05T00:00:00.000Z:24h:mid",
      "alta",
      "2026-12-05T00:00:00.000Z",
      "2026-12-05T00:00:00.000Z",
      "2026-12-06T00:00:00.000Z",
      24,
      "mid",
      10,
      13,
      18,
      JSON.stringify({ ecmwf_ifs: 15 }),
      DEFAULT_CIRQUE_EDGE_MODEL.version,
    );

    // 2. Snowbird window with missing telemetry (only `now` data exists, none in 2026-12-02..03)
    insertLedger.run(
      "snowbird:2026-12-02T00:00:00.000Z:24h:mid",
      "snowbird",
      "2026-12-02T00:00:00.000Z",
      "2026-12-02T00:00:00.000Z",
      "2026-12-03T00:00:00.000Z",
      24,
      "mid",
      5,
      8,
      12,
      JSON.stringify({ ecmwf_ifs: 9 }),
      DEFAULT_CIRQUE_EDGE_MODEL.version,
    );

    const requestedUrls: string[] = [];
    const customFetch: FetcherLike = async (input) => {
      const urlStr =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      requestedUrls.push(urlStr);
      const u = new URL(urlStr);
      const triplets = u.searchParams.get("stationTriplets") ?? "";

      if (triplets.includes("1308:UT:SNTL")) {
        return new Response(
          JSON.stringify([
            { stationTriplet: "1308:UT:SNTL", data: [] },
            {
              stationTriplet: "766:UT:SNTL",
              data: [
                {
                  stationElement: { elementCode: "SNWD", storedUnitCode: "in" },
                  values: [
                    // AWDB local time is UTC-8; 2026-12-05T00:00Z is intentionally omitted to test 1h boundary gap tolerance
                    { date: "2026-12-04 17:00", value: 20.0 },
                    { date: "2026-12-05 16:00", value: 25.0 },
                    { date: "2026-12-09 16:00", value: 25.0 },
                    { date: "2026-12-10 16:00", value: 25.0 },
                  ],
                },
                {
                  stationElement: { elementCode: "WTEQ", storedUnitCode: "in" },
                  values: [{ date: "2026-12-05 16:00", value: 8.0 }],
                },
              ],
            },
          ]),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }

      // Snowbird: only recent `now` data, missing the 2026-12-02..03 window
      return new Response(
        JSON.stringify([
          {
            stationTriplet: "766:UT:SNTL",
            data: [
              {
                stationElement: { elementCode: "SNWD", storedUnitCode: "in" },
                values: [
                  { date: "2026-12-09 16:00", value: 25.0 },
                  { date: "2026-12-10 16:00", value: 30.0 },
                ],
              },
            ],
          },
        ]),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    };

    const now = new Date("2026-12-11T12:00:00.000Z");
    const result = await scoreClosedLedgerEntries({ DB: mockDb }, { now, fetchImpl: customFetch });
    expect(result).toEqual({ scored: 1, skipped: 1 });

    // Verify beginDate covered the historical window (2026-12-04 for 2026-12-05 start)
    const altaUrl = new URL(
      requestedUrls.find((u) => decodeURIComponent(u).includes("1308:UT:SNTL"))!,
    );
    expect(altaUrl.searchParams.get("beginDate")).toBe("2026-12-04");

    const altaScore = sqlite
      .query("SELECT * FROM verification_scores WHERE ledger_id = ?")
      .get("alta:2026-12-05T00:00:00.000Z:24h:mid") as {
      observed_snow_cm: number;
      observed_swe_mm: number | null;
      cirque_error_cm: number;
    } | null;
    expect(altaScore).toBeDefined();
    expect(altaScore?.observed_snow_cm).toBe(12.7);
    expect(altaScore?.observed_swe_mm).toBe(203.2);
    expect(altaScore?.cirque_error_cm).toBe(0.3);

    const snowbirdScore = sqlite
      .query("SELECT * FROM verification_scores WHERE ledger_id = ?")
      .get("snowbird:2026-12-02T00:00:00.000Z:24h:mid");
    expect(snowbirdScore).toBeNull();
  });

  it("emits deterministic ETags, Cache-Control, HEAD, and 304 Not Modified on /v1/resorts, /v1/compare, and /v1/accuracy", async () => {
    const strongTag = await computeEtag({ ok: true });
    const weakTag = await computeEtag({ ok: true }, { weak: true });
    expect(strongTag).toMatch(/^"[0-9a-f]{32}"$/);
    expect(weakTag).toBe(`W/${strongTag}`);
    expect(matchesIfNoneMatch(strongTag, strongTag)).toBe(true);
    expect(matchesIfNoneMatch(weakTag, strongTag)).toBe(true);
    expect(matchesIfNoneMatch(`"other", ${strongTag}`, strongTag)).toBe(true);
    expect(matchesIfNoneMatch("*", strongTag)).toBe(true);
    expect(matchesIfNoneMatch('"mismatch"', strongTag)).toBe(false);

    const mock = createMockFetcher();
    const app = createApp({ fetchFn: mock.fetchFn });

    // 1. /v1/resorts (GET, HEAD, If-None-Match 304, query-scoped ETag)
    const resortsRes1 = await app.request("/v1/resorts");
    expect(resortsRes1.status).toBe(200);
    const resortsEtag = resortsRes1.headers.get("ETag");
    expect(resortsEtag).toMatch(/^"[0-9a-f]{32}"$/);
    expect(resortsRes1.headers.get("Cache-Control")).toBe(EDGE_SW_CACHE_CONTROL);

    const resortsHeadRes = await app.request("/v1/resorts", { method: "HEAD" });
    expect(resortsHeadRes.status).toBe(200);
    expect(resortsHeadRes.headers.get("ETag")).toBe(resortsEtag);
    expect(resortsHeadRes.headers.get("Cache-Control")).toBe(EDGE_SW_CACHE_CONTROL);
    expect(await resortsHeadRes.text()).toBe("");

    const resorts304 = await app.request("/v1/resorts", {
      headers: { "If-None-Match": resortsEtag ?? "" },
    });
    expect(resorts304.status).toBe(304);
    expect(resorts304.headers.get("ETag")).toBe(resortsEtag);
    expect(resorts304.headers.get("Cache-Control")).toBe(EDGE_SW_CACHE_CONTROL);
    expect(await resorts304.text()).toBe("");

    const resortsWeak304 = await app.request("/v1/resorts", {
      headers: { "If-None-Match": `W/${resortsEtag ?? ""}` },
    });
    expect(resortsWeak304.status).toBe(304);

    const resortsMiss = await app.request("/v1/resorts", {
      headers: { "If-None-Match": '"stale-etag"' },
    });
    expect(resortsMiss.status).toBe(200);

    const wasatchRes = await app.request("/v1/resorts?continent=wasatch");
    expect(wasatchRes.status).toBe(200);
    expect(wasatchRes.headers.get("ETag")).not.toBe(resortsEtag);

    // 2. /v1/compare
    const compareRes = await app.request("/v1/compare?slugs=alta");
    expect(compareRes.status).toBe(200);
    const compareEtag = compareRes.headers.get("ETag");
    expect(compareEtag).toMatch(/^"[0-9a-f]{32}"$/);
    expect(compareRes.headers.get("Cache-Control")).toBe(EDGE_SW_CACHE_CONTROL);

    const compare304 = await app.request("/v1/compare?slugs=alta", {
      headers: { "If-None-Match": compareEtag ?? "" },
    });
    expect(compare304.status).toBe(304);
    expect(compare304.headers.get("ETag")).toBe(compareEtag);
    expect(await compare304.text()).toBe("");

    const compare404 = await app.request("/v1/compare?slugs=unknown-resort");
    expect(compare404.status).toBe(404);
    expect(compare404.headers.get("ETag")).toBeNull();
    expect(compare404.headers.get("Cache-Control")).toBe("no-store");

    // 3. /v1/accuracy (fixture + D1 snapshot invalidates ETag)
    const accuracyRes = await app.request("/v1/accuracy");
    expect(accuracyRes.status).toBe(200);
    const accuracyEtag = accuracyRes.headers.get("ETag");
    expect(accuracyEtag).toMatch(/^"[0-9a-f]{32}"$/);
    expect(accuracyRes.headers.get("Cache-Control")).toBe(EDGE_SW_CACHE_CONTROL);

    const accuracy304 = await app.request("/v1/accuracy", {
      headers: { "If-None-Match": accuracyEtag ?? "" },
    });
    expect(accuracy304.status).toBe(304);
    expect(await accuracy304.text()).toBe("");

    const baseScorecard = AccuracyScorecardSchema.parse(await accuracyRes.json());
    const { db: mockDb, sqlite } = createMockD1Database();
    sqlite
      .query(
        `INSERT INTO verification_snapshots (
          id, benchmark_name, region, reference_station, evaluation_period, updated_at, scorecard_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        "snap-etag",
        "Updated Snapshot",
        "Wasatch",
        "1308:UT:SNTL",
        "2026-12",
        "2026-12-11T12:00:00.000Z",
        JSON.stringify({ ...baseScorecard, benchmarkName: "Updated Snapshot" }),
      );

    const staleAfterUpdate = await app.request(
      "/v1/accuracy",
      { headers: { "If-None-Match": accuracyEtag ?? "" } },
      { DB: mockDb },
    );
    expect(staleAfterUpdate.status).toBe(200);
    expect(staleAfterUpdate.headers.get("ETag")).not.toBe(accuracyEtag);
  });

  it("validates ?resort= on GET /v1/accuracy/ledger and isolates single-resort history", async () => {
    const app = createApp();

    // Valid resort without D1 returns empty fallback
    const emptyAlta = await app.request("/v1/accuracy/ledger?resort=alta");
    expect(emptyAlta.status).toBe(200);
    expect(VerificationLedgerResponseSchema.parse(await emptyAlta.json())).toEqual({
      entries: [],
      scores: [],
      totalArchived: 0,
      source: "empty",
    });

    // Invalid slug format returns 400; unknown resort slug returns 404; invalid limit returns 400
    const badSlug = await app.request("/v1/accuracy/ledger?resort=bad%20slug!");
    expect(badSlug.status).toBe(400);

    const unknownResort = await app.request("/v1/accuracy/ledger?resort=unknown-peak");
    expect(unknownResort.status).toBe(404);

    const badLimit = await app.request("/v1/accuracy/ledger?limit=notanumber");
    expect(badLimit.status).toBe(400);

    // D1 rows for multiple resorts filter cleanly to ?resort=alta (case-insensitive)
    const { db: mockDb, sqlite } = createMockD1Database();
    const insertLedger = sqlite.query(
      `INSERT INTO forecast_ledger (
        id, resort_slug, issued_at, target_window_start, target_window_end,
        horizon_hours, band_key, cirque_p10_cm, cirque_p50_cm, cirque_p90_cm,
        model_totals_json, edge_model_version
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    insertLedger.run(
      "alta:2026-12-10T00:00:00.000Z:24h:mid",
      "alta",
      "2026-12-10T00:00:00.000Z",
      "2026-12-10T00:00:00.000Z",
      "2026-12-11T00:00:00.000Z",
      24,
      "mid",
      10,
      15,
      20,
      JSON.stringify({ ecmwf_ifs: 14 }),
      DEFAULT_CIRQUE_EDGE_MODEL.version,
    );
    insertLedger.run(
      "snowbird:2026-12-10T00:00:00.000Z:24h:mid",
      "snowbird",
      "2026-12-10T00:00:00.000Z",
      "2026-12-10T00:00:00.000Z",
      "2026-12-11T00:00:00.000Z",
      24,
      "mid",
      9,
      14,
      19,
      JSON.stringify({ ecmwf_ifs: 13 }),
      DEFAULT_CIRQUE_EDGE_MODEL.version,
    );

    const filteredRes = await app.request("/v1/accuracy/ledger?resort=%20ALTA%20", {}, { DB: mockDb });
    expect(filteredRes.status).toBe(200);
    const filteredBody = VerificationLedgerResponseSchema.parse(await filteredRes.json());
    expect(filteredBody.source).toBe("d1");
    expect(filteredBody.totalArchived).toBe(1);
    expect(filteredBody.entries.map((e) => e.resortSlug)).toEqual(["alta"]);
  });

  it("computes hourlyHighlights on forecast bands and handles edge cases", async () => {
    expect(computeHourlyHighlights([])).toEqual({
      peakSnowHour: null,
      peakGustHour: null,
      minTempC: 0,
      maxTempC: 0,
      minSnowLineM: null,
      maxSnowLineM: null,
      total24hSnowCm: 0,
      total72hSnowCm: 0,
      total7dSnowCm: 0,
    });

    const sampleHours: HourlyPoint[] = Array.from({ length: 80 }, (_, i) => ({
      time: `2026-12-10T${String(i % 24).padStart(2, "0")}:00`,
      tempC: i === 5 ? -14.2 : i === 20 ? 1.5 : -6.0,
      apparentTempC: -10.0,
      precipMm: 1.0,
      snowfallCm: i === 10 ? 4.5 : i < 72 ? 1.0 : 0.5,
      snowP10Cm: 0.5,
      snowP90Cm: 2.0,
      slr: i === 10 ? 15.5 : 12.0,
      windKph: i === 30 ? 42.0 : 15.0,
      windGustKph: i === 30 ? 78.4 : 25.0,
      windDirDeg: 270,
      freezingLevelM: 2200,
      snowLineM: i === 5 ? 1600 : i === 20 ? 2500 : 2000,
      precipProbPct: 80,
      cloudCoverPct: 90,
      visibilityM: 1000,
      snowQuality: "dry_powder",
    }));

    const highlights = computeHourlyHighlights(sampleHours);
    expect(HourlyHighlightsSchema.parse(highlights)).toEqual(highlights);
    expect(highlights.peakSnowHour).toEqual({
      time: sampleHours[10].time,
      snowfallCm: 4.5,
      slr: 15.5,
    });
    expect(highlights.peakGustHour).toEqual({
      time: sampleHours[30].time,
      windGustKph: 78.4,
      windKph: 42.0,
    });
    expect(highlights.minTempC).toBe(-14.2);
    expect(highlights.maxTempC).toBe(1.5);
    expect(highlights.minSnowLineM).toBe(1600);
    expect(highlights.maxSnowLineM).toBe(2500);
    expect(highlights.total24hSnowCm).toBe(27.5);
    expect(highlights.total72hSnowCm).toBe(75.5);
    expect(highlights.total7dSnowCm).toBe(79.5);

    const mock = createMockFetcher();
    const app = createApp({ fetchFn: mock.fetchFn });
    const res = await app.request("/v1/resorts/alta/forecast");
    expect(res.status).toBe(200);
    const forecast = ForecastResponseSchema.parse(await res.json());
    expect(forecast.bands.base.hourlyHighlights).toBeDefined();
    expect(forecast.bands.mid.hourlyHighlights).toBeDefined();
    expect(forecast.bands.summit.hourlyHighlights).toBeDefined();
  });

  it("GET /v1/dashboard returns sorted view-model, supports ?slugs= & ?limit=, and emits Cache-Control + ETag", async () => {
    const mock = createMockFetcher();
    const app = createApp({ fetchFn: mock.fetchFn });

    const filteredRes = await app.request("/v1/dashboard?slugs=alta,snowbird,chamonix&limit=2");
    expect(filteredRes.status).toBe(200);
    expect(filteredRes.headers.get("Cache-Control")).toBe(
      "public, max-age=300, stale-while-revalidate=900",
    );
    const etag = filteredRes.headers.get("ETag");
    expect(etag).toMatch(/^"[0-9a-f]{32}"$/);

    const filteredBody = DashboardResponseSchema.parse(await filteredRes.json());
    expect(filteredBody.totalResortsTracked).toBe(3);
    expect(filteredBody.leaders).toHaveLength(2);
    expect(filteredBody.leaders[0]?.snow7d.p50Cm).toBeGreaterThanOrEqual(
      filteredBody.leaders[1]?.snow7d.p50Cm ?? 0,
    );
    expect(filteredBody.topResortSlug).toBe(filteredBody.leaders[0]?.slug ?? null);
    expect(filteredBody.summaryHeadline.length).toBeGreaterThan(0);

    const notModifiedRes = await app.request("/v1/dashboard?slugs=alta,snowbird,chamonix&limit=2", {
      headers: { "If-None-Match": etag ?? "" },
    });
    expect(notModifiedRes.status).toBe(304);

    const defaultRes = await app.request("/v1/dashboard");
    expect(defaultRes.status).toBe(200);
    const defaultBody = DashboardResponseSchema.parse(await defaultRes.json());
    expect(defaultBody.totalResortsTracked).toBe(RESORTS_CATALOG.length);
    expect(defaultBody.leaders).toHaveLength(20);

    const badSlugsRes = await app.request("/v1/dashboard?slugs=unknown-resort");
    expect(badSlugsRes.status).toBe(404);
  });

  it("enforces the 15-slug cap and 1000-character slugs limit on /v1/dashboard and /v1/compare", async () => {
    const mock = createMockFetcher();
    const app = createApp({ fetchFn: mock.fetchFn });
    const fifteenSlugs = RESORTS_CATALOG.slice(0, 15).map((resort) => resort.slug);
    const sixteenSlugs = RESORTS_CATALOG.slice(0, 16).map((resort) => resort.slug);
    const fifteenCsv = fifteenSlugs.join(",");
    const sixteenCsv = sixteenSlugs.join(",");

    // 15 slugs is accepted unchanged on both routes.
    const compareFifteenRes = await app.request(`/v1/compare?slugs=${fifteenCsv}`);
    expect(compareFifteenRes.status).toBe(200);
    expect(compareFifteenRes.headers.get("X-Cirque-Slug-Cap")).toBeNull();
    const compareFifteen = z.array(CompareResortItemSchema).parse(await compareFifteenRes.json());
    expect(compareFifteen.map((item) => item.slug)).toEqual(fifteenSlugs);

    const dashFifteenRes = await app.request(`/v1/dashboard?slugs=${fifteenCsv}`);
    expect(dashFifteenRes.status).toBe(200);
    expect(dashFifteenRes.headers.get("X-Cirque-Slug-Cap")).toBeNull();
    const dashFifteen = DashboardResponseSchema.parse(await dashFifteenRes.json());
    expect(dashFifteen.totalResortsTracked).toBe(15);

    // 16+ slugs is capped to the first 15 with the cap header on both routes.
    const compareSixteenRes = await app.request(`/v1/compare?slugs=${sixteenCsv}`);
    expect(compareSixteenRes.status).toBe(200);
    expect(compareSixteenRes.headers.get("X-Cirque-Slug-Cap")).toBe("15");
    const compareSixteen = z.array(CompareResortItemSchema).parse(await compareSixteenRes.json());
    expect(compareSixteen.map((item) => item.slug)).toEqual(fifteenSlugs);

    const dashSixteenRes = await app.request(`/v1/dashboard?slugs=${sixteenCsv}`);
    expect(dashSixteenRes.status).toBe(200);
    expect(dashSixteenRes.headers.get("X-Cirque-Slug-Cap")).toBe("15");
    const dashSixteen = DashboardResponseSchema.parse(await dashSixteenRes.json());
    expect(dashSixteen.totalResortsTracked).toBe(15);

    // Exactly 1000 characters is accepted; 1001 characters fails validation on both routes.
    const maxLengthCsv = "alta,".repeat(200);
    expect(maxLengthCsv).toHaveLength(1000);
    const overLengthCsv = `${maxLengthCsv}a`;
    expect(overLengthCsv).toHaveLength(1001);

    for (const path of ["/v1/dashboard", "/v1/compare"]) {
      const maxRes = await app.request(`${path}?slugs=${maxLengthCsv}`);
      expect(maxRes.status).toBe(200);

      const overRes = await app.request(`${path}?slugs=${overLengthCsv}`);
      expect(overRes.status).toBe(400);
      const overBody = (await overRes.json()) as { error: string; path: string };
      expect(overBody.error).toBe("Invalid request parameters");
      expect(overBody.path).toBe(path);
    }
  });

  it("serves OpenAPI spec, Scalar UI at /openapi, and Server-Timing headers", async () => {
    const app = createApp();

    const uiRes = await app.request("/openapi");
    expect(uiRes.status).toBe(200);
    expect(uiRes.headers.get("content-type")).toContain("text/html");
    const uiHtml = await uiRes.text();
    expect(uiHtml.toLowerCase()).toContain("scalar");

    const specRes = await app.request("/openapi/json");
    expect(specRes.status).toBe(200);
    const spec = (await specRes.json()) as {
      openapi: string;
      info: { title: string; version: string; license?: { name?: string } };
      paths: Record<string, unknown>;
    };
    expect(spec.openapi).toMatch(/^3\./);
    expect(spec.info.title).toBe("Cirque API");
    expect(spec.info.version).toBe(apiPackageJson.version);
    expect(spec.info.license?.name).toBe("GPL-3.0-or-later");
    expect(Object.keys(spec.paths).length).toBeGreaterThan(0);

    const healthRes = await app.request("/v1/health");
    expect(healthRes.status).toBe(200);
    const serverTimingHeader = healthRes.headers.get("server-timing");
    expect(serverTimingHeader).toBeTruthy();
    expect(serverTimingHeader).toContain("dur=");
  });

  it("handles valley temperature inversions and ridge wind-scour physics in elevation bands", async () => {
    // 1. Standard lapse rate when windy / no inversion
    const standardSummitTemp = computeLapseAdjustedTempC(-4.0, 2000, 3000, 60, 0, {
      windKph: 25,
    });
    expect(standardSummitTemp).toBe(-10.8);

    // 2. Upper-air thermal inversion (700mb warmer than surface) inverts lapse rate
    const upperInversion = computeEffectiveLapseRateCPerKm({
      gridTempC: -12.0,
      rhPct: 70,
      precipMm: 0,
      windKph: 8,
      temp700mbC: -5.0,
    });
    expect(upperInversion.isInversion).toBe(true);
    expect(upperInversion.lapseRateCPerKm).toBeGreaterThan(0);

    const invertedSummitTemp = computeLapseAdjustedTempC(-12.0, 2000, 3000, 70, 0, {
      windKph: 8,
      temp700mbC: -5.0,
    });
    expect(invertedSummitTemp).toBeGreaterThan(-12.0);

    // 3. Calm-wind cold pool damps cooling when upper-air is unavailable
    const calmSummitTemp = computeLapseAdjustedTempC(-10.0, 2000, 3000, 70, 0, {
      windKph: 3,
    });
    expect(calmSummitTemp).toBeGreaterThan(
      computeLapseAdjustedTempC(-10.0, 2000, 3000, 70, 0, { windKph: 25 }),
    );

    // 4. Ridge wind-scour attenuation: bounded [0.78, 0.95] only on summit when gusts > 55 kph
    expect(computeRidgeWindScourFactor("mid", 90)).toBe(1.0);
    expect(computeRidgeWindScourFactor("base", 90)).toBe(1.0);
    expect(computeRidgeWindScourFactor("summit", 55)).toBe(1.0);
    const moderateScour = computeRidgeWindScourFactor("summit", 75);
    expect(moderateScour).toBeGreaterThanOrEqual(0.78);
    expect(moderateScour).toBeLessThanOrEqual(0.95);
    expect(computeRidgeWindScourFactor("summit", 130)).toBe(0.78);

    // 5. End-to-end forecast pipeline notes ridge wind-scour when summit gusts > 55 kph
    clearInMemoryCaches();
    const highWindFetch: FetcherLike = async (input) => {
      const urlStr =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (urlStr.startsWith("https://api.open-meteo.com/")) {
        const u = new URL(urlStr);
        const requestedModels = (u.searchParams.get("models") ?? "")
          .split(",")
          .map((m) => m.trim())
          .filter(Boolean);
        const payload = buildMockOpenMeteoResponse({ models: requestedModels });
        for (const modelId of requestedModels) {
          const windSeries = payload.hourly[`wind_speed_10m_${modelId}`] as Array<number | null>;
          const gustSeries = payload.hourly[`wind_gusts_10m_${modelId}`] as Array<number | null>;
          for (let h = 0; h < 24; h++) {
            if (windSeries[h] !== null) windSeries[h] = 48;
            if (gustSeries[h] !== null) gustSeries[h] = 78;
          }
        }
        return new Response(JSON.stringify(payload), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response("Not found", { status: 404 });
    };

    const app = createApp({ fetchFn: highWindFetch });
    const res = await app.request("/v1/resorts/alta/forecast?refresh=true");
    expect(res.status).toBe(200);
    const forecast = ForecastResponseSchema.parse(await res.json());
    expect(forecast.bands.summit.microclimateNote).toContain("Ridge wind-scour");
    expect(forecast.briefing.snowQualityNote).toContain("Ridge wind-scour");
  });

  it("refreshes all SNOTEL-backed resorts in batches and serves GET /v1/accuracy/live-summary", async () => {
    const app = createApp();

    // 1. Unbound D1 returns empty summary gracefully
    const emptyRes = await app.request("/v1/accuracy/live-summary");
    expect(emptyRes.status).toBe(200);
    const emptySummary = LiveVerificationSummarySchema.parse(await emptyRes.json());
    expect(emptySummary).toEqual({
      sampleCount: 0,
      lastVerifiedAt: null,
      source: "empty",
      models: [],
    });

    // 2. Bound D1 with 0 rows returns source: "d1" and empty models
    const { db: mockDb, sqlite } = createMockD1Database();
    const zeroRes = await app.request("/v1/accuracy/live-summary", {}, { DB: mockDb });
    expect(zeroRes.status).toBe(200);
    const zeroSummary = LiveVerificationSummarySchema.parse(await zeroRes.json());
    expect(zeroSummary).toEqual({
      sampleCount: 0,
      lastVerifiedAt: null,
      source: "d1",
      models: [],
    });

    // 3. Batch refresh covers all SNOTEL-backed resorts
    const mock = createMockFetcher();
    const snotelCount = RESORTS_CATALOG.filter((r) =>
      r.stations.some((s) => s.network === "SNOTEL"),
    ).length;
    const snotelRefresh = await refreshSnotelResorts(
      { DB: mockDb },
      { fetchFn: mock.fetchFn, batchSize: 4 },
    );
    expect(snotelRefresh.failed).toEqual([]);
    expect(snotelRefresh.refreshed.length).toBe(snotelCount);

    // 4. Populate verification_scores and verify GET /v1/accuracy/live-summary aggregation
    sqlite
      .query(
        `INSERT INTO forecast_ledger (
          id, resort_slug, issued_at, target_window_start, target_window_end,
          horizon_hours, band_key, cirque_p10_cm, cirque_p50_cm, cirque_p90_cm,
          model_totals_json, edge_model_version
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        "alta:2026-12-09T00:00:00.000Z:24h:mid",
        "alta",
        "2026-12-09T00:00:00.000Z",
        "2026-12-10T00:00:00.000Z",
        "2026-12-10T00:00:00.000Z",
        24,
        "mid",
        25.0,
        32.0,
        38.0,
        JSON.stringify({ ecmwf_ifs: 35.0, noaa_hrrr: 24.0 }),
        DEFAULT_CIRQUE_EDGE_MODEL.version,
      );

    sqlite
      .query(
        `INSERT INTO verification_scores (
          id, ledger_id, resort_slug, observed_snow_cm, observed_swe_mm,
          cirque_error_cm, crps_cm, within_p10_p90, raw_model_errors_json, scored_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        "score:alta:2026-12-09T00:00:00.000Z:24h:mid",
        "alta:2026-12-09T00:00:00.000Z:24h:mid",
        "alta",
        31.0,
        280.0,
        1.0,
        0.72,
        1,
        JSON.stringify({ ecmwf_ifs: 4.0, noaa_hrrr: -7.0 }),
        "2026-12-11T02:00:00.000Z",
      );

    const liveRes = await app.request("/v1/accuracy/live-summary", {}, { DB: mockDb });
    expect(liveRes.status).toBe(200);
    const liveSummary = LiveVerificationSummarySchema.parse(await liveRes.json());
    expect(liveSummary.source).toBe("d1");
    expect(liveSummary.sampleCount).toBe(1);
    expect(liveSummary.lastVerifiedAt).toBe("2026-12-11T02:00:00.000Z");

    const cirqueModel = liveSummary.models.find((m) => m.modelId === "cirque");
    expect(cirqueModel).toBeDefined();
    expect(cirqueModel?.maeCm).toBe(1.0);
    // Twice the stored pinball loss, the same scale as the raw models' CRPS
    expect(cirqueModel?.crpsCm).toBe(1.44);
    expect(cirqueModel?.coverage80pct).toBe(1);
    expect(cirqueModel?.coverageSampleCount).toBe(1);

    expect(cirqueModel?.brier12in).toBeGreaterThanOrEqual(0);
    expect(cirqueModel?.brier12in).toBeLessThanOrEqual(1);

    const ecmwfModel = liveSummary.models.find((m) => m.modelId === "ecmwf_ifs");
    expect(ecmwfModel?.maeCm).toBe(4.0);
    expect(ecmwfModel?.coverage80pct).toBeNull();
    expect(ecmwfModel?.brier12in).toBe(0);

    const hrrrModel = liveSummary.models.find((m) => m.modelId === "noaa_hrrr");
    expect(hrrrModel?.maeCm).toBe(7.0);
    expect(hrrrModel?.brier12in).toBe(1);

    // A station that read zero cannot say whether the forecast landed
    sqlite.run("UPDATE verification_scores SET observed_snow_cm = 0");
    clearLedgerMemoryCaches();
    const flatRes = await app.request("/v1/accuracy/live-summary", {}, { DB: mockDb });
    const zero = LiveVerificationSummarySchema.parse(await flatRes.json()).models[0];
    expect(zero).toMatchObject({ coverage80pct: null, coverageSampleCount: 0 });
  });

  it("caps band.snow7d and model snow7dCm to first 168h instead of 15-day window", async () => {
    const mock = createMockFetcher();
    const app = createApp({ fetchFn: mock.fetchFn });
    const res = await app.request("/v1/resorts/alta/forecast");
    expect(res.status).toBe(200);
    const forecast = ForecastResponseSchema.parse(await res.json());
    const mid = forecast.bands.mid;
    const sum168 = mid.hourly.slice(0, 168).reduce((s, h) => s + h.snowfallCm, 0);
    expect(mid.snow7d.p50Cm).toBeCloseTo(sum168, 0);
    expect(mid.hourlyHighlights?.total7dSnowCm).toBeCloseTo(mid.snow7d.p50Cm, 0);
  });

  it("archives and scores international resorts alongside US SNOTEL and exposes regional/model breakdowns in /v1/accuracy/live-summary", async () => {
    const { db: mockDb, sqlite } = createMockD1Database();
    const bucketStore = new Map<string, string>([
      [
        "models/edge_model_v3.json",
        JSON.stringify({ ...DEFAULT_CIRQUE_EDGE_MODEL, version: "edge-ml-v3" }),
      ],
      [
        "models/edge_model_global_v6.json",
        JSON.stringify({ ...DEFAULT_CIRQUE_EDGE_MODEL, version: "edge-ml-global-v6" }),
      ],
    ]);
    const mockBucket = {
      async get(key: string) {
        const val = bucketStore.get(key);
        return val ? ({ json: async () => JSON.parse(val) } as unknown as R2ObjectBody) : null;
      },
      async put(key: string, value: string) {
        bucketStore.set(key, value);
      },
    } as unknown as R2Bucket;

    const mock = createMockFetcher({ snotelStartMs: LEDGER_SNOTEL_START_MS });
    const featuredRes = await refreshFeaturedResorts(
      { DB: mockDb, FORECAST_BUCKET: mockBucket },
      { fetchFn: mock.fetchFn, batchSize: 4 },
    );
    expect(featuredRes.failed).toEqual([]);

    const intlRes = await refreshModelOnlyResorts(
      { DB: mockDb, FORECAST_BUCKET: mockBucket },
      { fetchFn: mock.fetchFn, batchSize: 4, excludeSlugs: new Set(featuredRes.refreshed) },
    );
    expect(intlRes.failed).toEqual([]);
    // Every resort without a station, including the ten in the US that no group used to cover
    const expectedModelOnly = RESORTS_CATALOG.filter(
      (r) => r.stations.length === 0 && !featuredRes.refreshed.includes(r.slug),
    ).map((r) => r.slug);
    expect(intlRes.refreshed.toSorted()).toEqual(expectedModelOnly.toSorted());
    expect(intlRes.refreshed).toEqual(expect.arrayContaining(["mammoth-mountain", "jay-peak"]));

    // Verify Chamonix, Zermatt, Niseko, Whistler were archived with edge-ml-global-v6
    for (const slug of ["chamonix", "zermatt", "niseko", "whistler-blackcomb"]) {
      const archived = sqlite
        .query("SELECT edge_model_version FROM forecast_ledger WHERE resort_slug = ? LIMIT 1")
        .get(slug) as { edge_model_version: string } | null;
      expect(archived?.edge_model_version).toBe("edge-ml-global-v6");
    }

    // Insert closed 24h windows for US (Alta) and international resorts (Chamonix, Niseko, Whistler)
    const insertLedger = sqlite.query(
      `INSERT INTO forecast_ledger (
        id, resort_slug, issued_at, target_window_start, target_window_end,
        horizon_hours, band_key, cirque_p10_cm, cirque_p50_cm, cirque_p90_cm,
        model_totals_json, edge_model_version
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );

    insertLedger.run(
      "alta:2026-12-09T00:00:00.000Z:24h:mid",
      "alta",
      "2026-12-09T00:00:00.000Z",
      "2026-12-09T00:00:00.000Z",
      "2026-12-10T00:00:00.000Z",
      24,
      "mid",
      8.0,
      12.0,
      16.0,
      JSON.stringify({ ecmwf_ifs: 14.0, noaa_hrrr: 9.0 }),
      "edge-ml-v3",
    );
    insertLedger.run(
      "chamonix:2026-12-09T00:00:00.000Z:24h:mid",
      "chamonix",
      "2026-12-09T00:00:00.000Z",
      "2026-12-09T00:00:00.000Z",
      "2026-12-10T00:00:00.000Z",
      24,
      "mid",
      14.0,
      18.0,
      24.0,
      JSON.stringify({ ecmwf_ifs: 21.0, meteofrance_arome: 17.0 }),
      "edge-ml-global-v5",
    );
    insertLedger.run(
      "niseko:2026-12-09T00:00:00.000Z:24h:mid",
      "niseko",
      "2026-12-09T00:00:00.000Z",
      "2026-12-09T00:00:00.000Z",
      "2026-12-10T00:00:00.000Z",
      24,
      "mid",
      20.0,
      26.0,
      34.0,
      JSON.stringify({ ecmwf_ifs: 30.0, jma_msm: 25.0 }),
      "edge-ml-global-v5",
    );
    insertLedger.run(
      "whistler-blackcomb:2026-12-09T00:00:00.000Z:24h:mid",
      "whistler-blackcomb",
      "2026-12-09T00:00:00.000Z",
      "2026-12-09T00:00:00.000Z",
      "2026-12-10T00:00:00.000Z",
      24,
      "mid",
      10.0,
      15.0,
      20.0,
      JSON.stringify({ ecmwf_ifs: 16.0, msc_gem: 14.0 }),
      "edge-ml-global-v5",
    );

    // Custom fetcher returning SNOTEL for US and exact 24h UTC hourly snowfall for international
    const windowTimes = Array.from({ length: 48 }, (_, h) => {
      const dt = new Date(Date.parse("2026-12-09T00:00:00.000Z") + h * 3600 * 1000);
      return dt.toISOString().slice(0, 16);
    });
    const globalObsFetch: FetcherLike = async (input, init) => {
      const urlStr =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (urlStr.startsWith("https://api.open-meteo.com/")) {
        const u = new URL(urlStr);
        const lat = Number(u.searchParams.get("latitude"));
        // Chamonix ~45.92 -> 18.0 cm (0.75/hr), Niseko ~42.86 -> 24.0 cm (1.0/hr), Whistler ~50.11 -> 12.0 cm (0.5/hr)
        const perHour = lat > 49 ? 0.5 : lat > 44 ? 0.75 : 1.0;
        return new Response(
          JSON.stringify({
            hourly: {
              time: windowTimes,
              snowfall: windowTimes.map(() => perHour),
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return mock.fetchFn(input, init);
    };

    const scoreResult = await scoreClosedLedgerEntries(
      { DB: mockDb },
      { now: new Date("2026-12-11T12:00:00.000Z"), maxBatch: 50, fetchImpl: globalObsFetch },
    );
    expect(scoreResult).toEqual({ scored: 4, skipped: 0 });

    const chamonixScore = sqlite
      .query(
        "SELECT observed_snow_cm, observed_swe_mm, cirque_error_cm, within_p10_p90 FROM verification_scores WHERE resort_slug = 'chamonix'",
      )
      .get() as {
      observed_snow_cm: number;
      observed_swe_mm: number | null;
      cirque_error_cm: number;
      within_p10_p90: number;
    } | null;
    expect(chamonixScore).toEqual({
      observed_snow_cm: 18,
      observed_swe_mm: null,
      cirque_error_cm: 0,
      within_p10_p90: 1,
    });

    const app = createApp();
    const summaryRes = await app.request("/v1/accuracy/live-summary", {}, { DB: mockDb });
    expect(summaryRes.status).toBe(200);
    const summary = LiveVerificationSummarySchema.parse(await summaryRes.json());
    expect(summary.sampleCount).toBe(4);
    expect(summary.regions?.map((r) => r.key).sort()).toEqual(["ca", "eu", "jp", "us"]);
    expect(summary.edgeModels?.map((m) => m.key).sort()).toEqual([
      "edge-ml-global-v5",
      "edge-ml-v3",
    ]);

    const globalEdgeMetric = summary.edgeModels?.find((m) => m.key === "edge-ml-global-v5");
    expect(globalEdgeMetric?.sampleCount).toBe(3);
    expect(globalEdgeMetric?.maeCm).toBe(1.67);

    // Backward compatibility: legacy payloads without regions/edgeModels still parse cleanly
    const legacyParsed = LiveVerificationSummarySchema.parse({
      sampleCount: summary.sampleCount,
      lastVerifiedAt: summary.lastVerifiedAt,
      source: summary.source,
      models: summary.models,
    });
    expect(legacyParsed.regions).toBeUndefined();
    expect(legacyParsed.edgeModels).toBeUndefined();
  });

  it("never stores a failure in R2 and ignores made-up copies stored by older versions (#349)", async () => {
    const r2Store = new Map<string, string>();
    const bucket = {
      async get(key: string) {
        const val = r2Store.get(key);
        return val ? { json: async () => JSON.parse(val) } : null;
      },
      async put(key: string, value: string) {
        r2Store.set(key, value);
      },
    } as unknown as R2Bucket;

    const env: Env = { FORECAST_BUCKET: bucket };
    const failMock = createMockFetcher({ failOpenMeteo: true });
    const appFail = createApp({ fetchFn: failMock.fetchFn });

    const originalNow = Date.now;
    let fakeNow = Date.UTC(2026, 11, 19, 12, 0, 0);
    Date.now = () => fakeNow;
    try {
      const res = await appFail.request("/v1/resorts/alta/forecast", undefined, env);
      expect(res.status).toBe(503);
      expect(res.headers.get("Cache-Control")).toBe("no-store");
      expect(res.headers.get("Retry-After")).toBe(String(FORECAST_FAILURE_TTL_MS / 1000));
      ForecastUnavailableResponseSchema.parse(await res.json());
      expect(r2Store.size).toBe(0);
      expect(await getCachedForecast({}, "alta")).toBeNull();

      // Within 2 minutes the failure is remembered; afterwards the models are asked again
      const callsAfterFirstFailure = failMock.openMeteoCalls();
      expect(callsAfterFirstFailure).toBeGreaterThanOrEqual(1);
      fakeNow += FORECAST_FAILURE_TTL_MS - 1;
      await appFail.request("/v1/resorts/alta/forecast", undefined, env);
      expect(failMock.openMeteoCalls()).toBe(callsAfterFirstFailure);
      fakeNow += 1;
      await appFail.request("/v1/resorts/alta/forecast", undefined, env);
      expect(failMock.openMeteoCalls()).toBe(callsAfterFirstFailure * 2);

      // A made-up copy counts as missing however new it is, with or without an explicit TTL
      const madeUp = buildFallbackForecast(getResortBySlug("solitude")!, {}, new Date(fakeNow));
      for (const envelope of [
        { storedAt: fakeNow - 60_000, data: madeUp },
        { storedAt: fakeNow, expiresAt: fakeNow + 60_000, data: madeUp },
      ]) {
        r2Store.set("forecasts/solitude.json", JSON.stringify(envelope));
        clearInMemoryCaches();
        expect(await getCachedForecast(env, "solitude")).toBeNull();
        const served = await appFail.request("/v1/resorts/solitude/forecast", undefined, env);
        expect(served.status).toBe(503);
      }

      // Legacy R2 envelope without ttlMs/expiresAt still works with the default TTL and marks 'hit'
      const liveForecast = {
        ...madeUp,
        provenance: { ...madeUp.provenance, cacheStatus: "live" as const },
      };
      r2Store.set(
        "forecasts/snowbird.json",
        JSON.stringify({ storedAt: fakeNow - 10 * 60_000, data: liveForecast }),
      );
      const legacyCached = await getCachedForecast(env, "snowbird");
      expect(legacyCached).not.toBeNull();
      expect(legacyCached?.provenance.cacheStatus).toBe("hit");

      // Explicit putCachedForecast for live forecast writes FORECAST_TTL_MS
      await putCachedForecast(env, "brighton", liveForecast);
      const brightonEnv = JSON.parse(r2Store.get("forecasts/brighton.json")!) as {
        ttlMs?: number;
      };
      expect(brightonEnv.ttlMs).toBe(FORECAST_TTL_MS);
    } finally {
      Date.now = originalNow;
    }
  });

  it("bounds multi-resort fan-out concurrency and ignores unauthenticated ?refresh=true on /v1/dashboard and /v1/compare (#349)", async () => {
    clearInMemoryCaches();
    let inFlight = 0;
    let maxInFlight = 0;
    const baseMock = createMockFetcher();

    const trackedFetch: FetcherLike = async (input, init) => {
      inFlight += 1;
      if (inFlight > maxInFlight) maxInFlight = inFlight;
      await Bun.sleep(4);
      try {
        return await baseMock.fetchFn(input, init);
      } finally {
        inFlight -= 1;
      }
    };

    const app = createApp({ fetchFn: trackedFetch });
    const dashRes = await app.request("/v1/dashboard");
    expect(dashRes.status).toBe(200);
    const dashBody = DashboardResponseSchema.parse(await dashRes.json());
    expect(dashBody.totalResortsTracked).toBe(RESORTS_CATALOG.length);
    expect(maxInFlight).toBeLessThanOrEqual(MAX_CONCURRENT_RESORT_FETCHES);
    expect(maxInFlight).toBeGreaterThanOrEqual(2);

    const callsAfterWarm = baseMock.openMeteoCalls();
    expect(callsAfterWarm).toBe(RESORTS_CATALOG.length);

    // Unauthenticated ?refresh=true on bulk routes must NOT bypass cache or amplify upstream fetches
    const dashRefreshRes = await app.request("/v1/dashboard?refresh=true");
    expect(dashRefreshRes.status).toBe(200);
    const compareRefreshRes = await app.request("/v1/compare?slugs=alta,snowbird&refresh=true");
    expect(compareRefreshRes.status).toBe(200);
    expect(baseMock.openMeteoCalls()).toBe(callsAfterWarm);
  });

  it("hardens rate limiter with anonymous fallback, bounded eviction, dynamic Retry-After, and lists /v1/accuracy/live-summary on / (#349)", async () => {
    const mock = createMockFetcher();
    const app = createApp({ fetchFn: mock.fetchFn });

    // Root index includes /v1/accuracy/live-summary
    const rootRes = await app.request("/");
    expect(rootRes.status).toBe(200);
    const rootBody = (await rootRes.json()) as { endpoints: string[] };
    expect(rootBody.endpoints).toContain("/v1/accuracy/live-summary");

    // Requests missing both cf-connecting-ip and x-forwarded-for still share the 'anonymous' rate bucket
    for (let i = 0; i < 60; i++) {
      const ok = await app.request("/v1/resorts/search?q=alta");
      expect(ok.status).toBe(200);
      expect(ok.headers.get("X-RateLimit-Limit")).toBe("60");
    }
    const anonLimited = await app.request("/v1/resorts/search?q=alta");
    expect(anonLimited.status).toBe(429);
    const retryAfter = Number(anonLimited.headers.get("Retry-After"));
    expect(retryAfter).toBeGreaterThanOrEqual(1);
    expect(retryAfter).toBeLessThanOrEqual(60);

    // Bounded capacity eviction & accurate remaining Retry-After math
    const buckets = new Map<string, { count: number; resetAt: number }>();
    const t0 = 1_000_000;
    expect(checkRateLimit(buckets, "ip-1", 2, t0, 3)).toEqual({
      allowed: true,
      remaining: 1,
      retryAfterSeconds: 0,
    });
    expect(checkRateLimit(buckets, "ip-1", 2, t0 + 1000, 3)).toEqual({
      allowed: true,
      remaining: 0,
      retryAfterSeconds: 0,
    });
    // 25s remaining before resetAt (t0 + 60_000)
    expect(checkRateLimit(buckets, "ip-1", 2, t0 + 35_000, 3)).toEqual({
      allowed: false,
      remaining: 0,
      retryAfterSeconds: 25,
    });
    // Sub-second remaining clamps up to 1s
    expect(checkRateLimit(buckets, "ip-1", 2, t0 + 59_600, 3)).toEqual({
      allowed: false,
      remaining: 0,
      retryAfterSeconds: 1,
    });

    // Inserting beyond maxBuckets evicts oldest unexpired entries strictly keeping size <= maxBuckets
    checkRateLimit(buckets, "ip-2", 2, t0 + 2000, 3);
    checkRateLimit(buckets, "ip-3", 2, t0 + 3000, 3);
    expect(buckets.size).toBe(3);
    checkRateLimit(buckets, "ip-4", 2, t0 + 4000, 3);
    expect(buckets.size).toBe(3);
    expect(buckets.has("ip-1")).toBe(false);
    expect(buckets.has("ip-4")).toBe(true);

    // Non-positive maxBuckets clamps safely to 1 without growing unbounded
    const tinyBuckets = new Map<string, { count: number; resetAt: number }>();
    checkRateLimit(tinyBuckets, "a", 2, t0, 0);
    checkRateLimit(tinyBuckets, "b", 2, t0 + 1000, -5);
    expect(tinyBuckets.size).toBe(1);
    expect(tinyBuckets.has("b")).toBe(true);
  });

  it("emits Cache-Control headers on forecast, observations, and alerts routes with no-store on failures (#349)", async () => {
    clearInMemoryCaches();
    const okMock = createMockFetcher();
    const appOk = createApp({ fetchFn: okMock.fetchFn });

    const forecastRes = await appOk.request("/v1/resorts/alta/forecast");
    expect(forecastRes.status).toBe(200);
    expect(forecastRes.headers.get("Cache-Control")).toBe(FORECAST_CACHE_CONTROL);

    const forecast404 = await appOk.request("/v1/resorts/does-not-exist/forecast");
    expect(forecast404.status).toBe(404);
    expect(forecast404.headers.get("Cache-Control")).toBe("no-store");

    const obsRes = await appOk.request("/v1/resorts/alta/observations");
    expect(obsRes.status).toBe(200);
    expect(obsRes.headers.get("Cache-Control")).toBe(OBSERVATIONS_CACHE_CONTROL);

    const alertsRes = await appOk.request("/v1/resorts/alta/alerts");
    expect(alertsRes.status).toBe(200);
    expect(alertsRes.headers.get("Cache-Control")).toBe(ALERTS_CACHE_CONTROL);

    const intlAlertsRes = await appOk.request("/v1/resorts/chamonix/alerts");
    expect(intlAlertsRes.status).toBe(200);
    expect(intlAlertsRes.headers.get("Cache-Control")).toBe(ALERTS_CACHE_CONTROL);

    // Failures emit Cache-Control: no-store
    clearInMemoryCaches();
    const failMock = createMockFetcher({ failOpenMeteo: true, failSnotel: true });
    const failAllFetch: FetcherLike = async (input, init) => {
      if (String(input).includes("api.weather.gov")) {
        return new Response("NWS down", { status: 503 });
      }
      return failMock.fetchFn(input, init);
    };
    const appFail = createApp({ fetchFn: failAllFetch });

    const fallbackForecast = await appFail.request("/v1/resorts/alta/forecast");
    expect(fallbackForecast.status).toBe(503);
    expect(fallbackForecast.headers.get("Cache-Control")).toBe("no-store");

    const fallbackObs = await appFail.request("/v1/resorts/alta/observations");
    expect(fallbackObs.status).toBe(200);
    expect(fallbackObs.headers.get("Cache-Control")).toBe("no-store");

    const fallbackAlerts = await appFail.request("/v1/resorts/alta/alerts");
    expect(fallbackAlerts.status).toBe(200);
    expect(fallbackAlerts.headers.get("Cache-Control")).toBe("no-store");

    const fallbackPoint = await appFail.request(
      "/v1/forecast/point?lat=40.58&lon=-111.64&name=Fallback%20Peak",
    );
    expect(fallbackPoint.status).toBe(503);
    expect(fallbackPoint.headers.get("Cache-Control")).toBe("no-store");
  });

  it("Worker entrypoint exports only the default handler (no non-handler named exports that crash workerd)", async () => {
    const mod = await import("../src/index");
    expect(Object.keys(mod)).toEqual(["default"]);
    expect(typeof mod.default.fetch).toBe("function");
    expect(typeof mod.default.scheduled).toBe("function");
  });
});

describe("D1/R2 storage failure isolation and observability", () => {
  it("logs structured warnings and falls back gracefully when R2 reads or writes fail", async () => {
    clearInMemoryCaches();
    const warnings: Array<{ message: unknown; meta: unknown }> = [];
    const originalWarn = console.warn;
    console.warn = (message?: unknown, meta?: unknown) => {
      warnings.push({ message, meta });
    };

    try {
      const failingBucket = {
        get: async () => {
          throw new Error("R2 read timeout");
        },
        put: async () => {
          throw new Error("R2 write quota exceeded");
        },
      } as unknown as R2Bucket;
      const env: Env = { FORECAST_BUCKET: failingBucket };

      const app = createApp({ fetchFn: createMockFetcher().fetchFn });
      const res = await app.request("/v1/resorts/alta/forecast");
      expect(res.status).toBe(200);
      const forecast = ForecastResponseSchema.parse(await res.json());

      // R2 put failure must not throw and must still populate the in-memory cache.
      await putCachedForecast(env, "alta", forecast);
      const cachedForecast = await getCachedForecast(env, "alta");
      expect(cachedForecast?.resortSlug).toBe("alta");
      expect(cachedForecast?.provenance.cacheStatus).toBe("hit");

      const obs = {
        resortSlug: "alta",
        resortName: "Alta Ski Area",
        updatedAt: new Date().toISOString(),
        stations: [],
      };
      await putCachedObservations(env, "alta", obs);
      const cachedObs = await getCachedObservations(env, "alta");
      expect(cachedObs?.resortSlug).toBe("alta");

      const alerts = {
        resortSlug: "alta",
        resortName: "Alta Ski Area",
        alerts: [],
        updatedAt: new Date().toISOString(),
      };
      await putCachedAlerts(env, "alta", alerts);
      const cachedAlerts = await getCachedAlerts(env, "alta");
      expect(cachedAlerts?.resortSlug).toBe("alta");

      // An L1 miss against a failing R2 bucket must log a structured warning and return null cleanly.
      expect(await getCachedForecast(env, "snowbird")).toBeNull();

      expect(warnings.some((w) => w.message === "[cirque:storage] r2.put failed")).toBe(true);
      expect(warnings.some((w) => w.message === "[cirque:storage] r2.get failed")).toBe(true);
      expect(
        warnings.every((w) => typeof (w.meta as { error?: unknown })?.error === "string"),
      ).toBe(true);
    } finally {
      console.warn = originalWarn;
      clearInMemoryCaches();
    }
  });

  it("logs structured warnings and isolates D1 failures across ledger, scorecard, and run recording", async () => {
    const warnings: Array<{ message: unknown; meta: unknown }> = [];
    const originalWarn = console.warn;
    console.warn = (message?: unknown, meta?: unknown) => {
      warnings.push({ message, meta });
    };

    try {
      const brokenDb = {
        prepare: () => {
          throw new Error("D1_ERROR: no such table");
        },
        batch: async () => {
          throw new Error("D1_ERROR: batch failed");
        },
        exec: async () => {
          throw new Error("D1_ERROR: exec failed");
        },
      } as unknown as D1Database;
      const env: Env = { DB: brokenDb };

      const app = createApp({ fetchFn: createMockFetcher().fetchFn });
      const res = await app.request("/v1/resorts/alta/forecast");
      expect(res.status).toBe(200);
      const forecast = ForecastResponseSchema.parse(await res.json());

      await recordForecastRun(env, forecast);
      await archiveForecastLedger(env, forecast, "cirque-3.0-conus");

      const scorecard = await getLatestScorecard(env);
      expect(scorecard.models.length).toBeGreaterThan(0);

      const ledger = await getVerificationLedger(env, { resort: "alta" });
      expect(ledger).toEqual({
        entries: [],
        scores: [],
        totalArchived: 0,
        source: "empty",
      });

      const liveSummary = await getLiveVerificationSummary(env);
      expect(liveSummary).toEqual({
        sampleCount: 0,
        lastVerifiedAt: null,
        source: "empty",
        models: [],
      });

      expect(parseNumericRecord("{invalid-json")).toEqual({});

      const messages = warnings.map((w) => w.message);
      expect(messages).toContain("[cirque:storage] d1.record_forecast_run failed");
      expect(messages).toContain("[cirque:storage] d1.archive_forecast_ledger failed");
      expect(messages).toContain("[cirque:storage] d1.get_latest_scorecard failed");
      expect(messages).toContain("[cirque:storage] d1.get_verification_ledger failed");
      expect(messages).toContain("[cirque:storage] d1.get_live_verification_summary failed");
      expect(messages).toContain("[cirque:storage] d1.parse_numeric_record failed");
    } finally {
      console.warn = originalWarn;
    }
  });

  it("isolates /v1/forecast/point cache by elevation/timezone/name, clamps negative elevation, and caps memory cache", async () => {
    clearInMemoryCaches();
    const mock = createMockFetcher();
    const app = createApp({ fetchFn: mock.fetchFn });

    const valleyRes = await app.request(
      "/v1/forecast/point?lat=40.5881&lon=-111.6371&elevationM=1800&name=Valley%20Base&timezone=America/Denver",
    );
    expect(valleyRes.status).toBe(200);
    const valley = ForecastResponseSchema.parse(await valleyRes.json());
    expect(valley.resortName).toBe("Valley Base");
    expect(valley.timezone).toBe("America/Denver");
    expect(valley.bands.mid.elevationM).toBe(1800);

    const summitRes = await app.request(
      "/v1/forecast/point?lat=40.5881&lon=-111.6371&elevationM=3400&name=Summit%20Peak&timezone=UTC",
    );
    expect(summitRes.status).toBe(200);
    const summit = ForecastResponseSchema.parse(await summitRes.json());
    expect(summit.resortName).toBe("Summit Peak");
    expect(summit.timezone).toBe("UTC");
    expect(summit.bands.mid.elevationM).toBe(3400);
    expect(summit.provenance.cacheStatus).toBe("live");

    // Negative elevationM clamps mid >= 0 so base <= mid <= summit
    const negRes = await app.request(
      "/v1/forecast/point?lat=36.24&lon=-116.82&elevationM=-100&name=Badwater",
    );
    expect(negRes.status).toBe(200);
    const neg = ForecastResponseSchema.parse(await negRes.json());
    expect(neg.bands.base.elevationM).toBeLessThanOrEqual(neg.bands.mid.elevationM);
    expect(neg.bands.mid.elevationM).toBeLessThanOrEqual(neg.bands.summit.elevationM);

    // Memory forecast cache is capped and evicts oldest entries without throwing
    const baseForecast = ForecastResponseSchema.parse(valley);
    for (let i = 0; i < 270; i++) {
      await putCachedForecast({}, `synthetic-cap-${i}`, {
        ...baseForecast,
        resortSlug: `synthetic-cap-${i}`,
      });
    }
    expect(await getCachedForecast({}, "synthetic-cap-0")).toBeNull();
    expect(await getCachedForecast({}, "synthetic-cap-269")).not.toBeNull();
  });

  it("sets Cache-Control: no-store on /v1/compare and /v1/dashboard when resorts are unavailable, and deduplicates edge weight loads with waitUntil", async () => {
    clearInMemoryCaches();
    const failingFetch: FetcherLike = async () =>
      new Response("upstream down", { status: 503 });
    const app = createApp({ fetchFn: failingFetch });

    const compareRes = await app.request("/v1/compare?slugs=alta,snowbird");
    expect(compareRes.status).toBe(503);
    expect(compareRes.headers.get("Cache-Control")).toBe("no-store");

    clearInMemoryCaches();
    const dashboardRes = await app.request("/v1/dashboard?slugs=alta,snowbird&limit=2");
    expect(dashboardRes.status).toBe(503);
    expect(dashboardRes.headers.get("Cache-Control")).toBe("no-store");

    // Verify fetchCompareForecasts deduplicates R2 edge-model loads per country and forwards waitUntil
    clearInMemoryCaches();
    let r2GetCount = 0;
    const mockBucket = {
      async get(key: string) {
        if (key.startsWith("models/")) {
          r2GetCount += 1;
          return {
            json: async () => DEFAULT_CIRQUE_EDGE_MODEL,
          };
        }
        return null;
      },
      async put() {},
    } as unknown as R2Bucket;

    const waitUntilTasks: Array<Promise<unknown>> = [];
    const mock = createMockFetcher();
    const resorts = [getResortBySlug("alta")!, getResortBySlug("snowbird")!, getResortBySlug("jackson-hole")!];
    const { items, unavailableSlugs } = await fetchCompareForecasts(
      resorts,
      { FORECAST_BUCKET: mockBucket },
      {
        fetchFn: mock.fetchFn,
        waitUntil: (p) => waitUntilTasks.push(p),
      },
    );
    expect(items).toHaveLength(3);
    expect(items.every((item) => !item.stale)).toBe(true);
    expect(unavailableSlugs).toEqual([]);
    expect(waitUntilTasks).toHaveLength(3);
    await Promise.all(waitUntilTasks);
    // 3 US resorts share 1 country load (2 R2 keys: short + multi-horizon), not 3x
    expect(r2GetCount).toBeLessThanOrEqual(2);
  });
});
