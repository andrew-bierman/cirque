/// <reference types="@cloudflare/vitest-pool-workers/types" />

import {
  AlertsResponseSchema,
  DashboardResponseSchema,
  ForecastResponseSchema,
  ForecastUnavailableResponseSchema,
  LiveVerificationSummarySchema,
  ObservationsResponseSchema,
  RESORTS_CATALOG,
  TrackRecordResponseSchema,
} from "@cirque/contracts";
import {
  type D1Migration,
  SELF,
  applyD1Migrations,
  env,
} from "cloudflare:test";
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import apiPackageJson from "../package.json";
import forecastAltaFixture from "../../../packages/contracts/fixtures/forecast-alta.json";
import { createApp } from "../src/app";
import { createDb } from "../src/db/client";
import { forecastLedger, verificationScores } from "../src/db/schema";
import { EDGE_SW_CACHE_CONTROL } from "../src/routes/http-cache";
import { buildPointForecastCacheKey } from "../src/routes/point-forecast";
import {
  CIRQUE_CONUS_MODEL_R2_KEY,
  type CirqueEdgeModelWeights,
  DEFAULT_CIRQUE_EDGE_MODEL,
  loadCirqueEdgeModel,
} from "../src/services/edge-ml";
import {
  computePinballCrpsCm,
  scoreClosedLedgerEntries,
} from "../src/services/ledger-scorer";
import {
  CALTRANS_CHAIN_SNAPSHOT,
  CALTRANS_NWS_SNAPSHOT,
} from "../src/services/travel-caltrans";
import { CDOT_NWS_SNAPSHOT } from "../src/services/travel-status";
import {
  FORECAST_TTL_MS,
  VerificationLedgerResponseSchema,
  archiveForecastLedger,
  clearInMemoryCaches,
  getCachedForecast,
  putCachedAlerts,
  putCachedForecast,
  putCachedObservations,
} from "../src/storage/cache";
import type { Env } from "../src/types";

interface WorkerTestEnv extends Env {
  DB: D1Database;
  FORECAST_BUCKET: R2Bucket;
  TEST_MIGRATIONS: D1Migration[];
}

const workerEnv = env as unknown as WorkerTestEnv;

describe("Cirque API — Cloudflare Workers Runtime Integration", () => {
  beforeAll(async () => {
    await applyD1Migrations(workerEnv.DB, workerEnv.TEST_MIGRATIONS);
  });

  it("GET /v1/health reports active D1, R2, and Cache API bindings in workerd", async () => {
    const res = await SELF.fetch("https://cirque-api.local/v1/health");
    expect(res.status).toBe(200);

    const body = (await res.json()) as {
      status: string;
      service: string;
      bindings: { d1: boolean; r2: boolean; cacheApi: boolean };
    };

    expect(body.status).toBe("ok");
    expect(body.service).toBe("cirque-api");
    expect(body.bindings).toEqual({
      d1: true,
      r2: true,
      cacheApi: true,
    });
  });

  it("persists forecast_ledger rows in Miniflare D1 via Drizzle and serves them on GET /v1/accuracy/ledger", async () => {
    const forecast = ForecastResponseSchema.parse(forecastAltaFixture);
    await archiveForecastLedger(workerEnv, forecast, "edge-ml-v3-workers-test");

    const db = createDb(workerEnv.DB);
    const dbRows = await db
      .select()
      .from(forecastLedger)
      .where(eq(forecastLedger.resortSlug, forecast.resortSlug));
    expect(dbRows.length).toBe(2);
    expect(dbRows.map((row) => row.horizonHours).sort((a, b) => a - b)).toEqual(
      [24, 48],
    );

    const res = await SELF.fetch(
      `https://cirque-api.local/v1/accuracy/ledger?resort=${forecast.resortSlug}`,
    );
    expect(res.status).toBe(200);

    const body = VerificationLedgerResponseSchema.parse(await res.json());
    expect(body.source).toBe("d1");
    expect(body.totalArchived).toBeGreaterThanOrEqual(2);
    expect(body.entries.length).toBeGreaterThanOrEqual(2);
    expect(body.entries[0]?.resortSlug).toBe(forecast.resortSlug);
    expect(body.entries[0]?.edgeModelVersion).toBe("edge-ml-v3-workers-test");
  });

  it("loads CirqueEdgeModel weights and forecast cache from real Miniflare R2 and Cache API", async () => {
    const customWeights: CirqueEdgeModelWeights = {
      version: "cirque-2.0-r2-integration",
      sweBiasSlope: 1.07,
      sweSpreadScale: 1.2,
      slrBase: 10.1,
      slrDgzBoost: 6.2,
      slrWindPenalty: 0.08,
      slrLakeEffectBoost: 2.6,
      windwardOrographicGain: 0.21,
    };

    await workerEnv.FORECAST_BUCKET.put(
      CIRQUE_CONUS_MODEL_R2_KEY,
      JSON.stringify(customWeights),
      {
        httpMetadata: { contentType: "application/json" },
      },
    );

    const loaded = await loadCirqueEdgeModel(workerEnv.FORECAST_BUCKET);
    expect(loaded).toEqual(customWeights);
    expect(loaded).not.toEqual(DEFAULT_CIRQUE_EDGE_MODEL);

    const forecast = ForecastResponseSchema.parse(forecastAltaFixture);
    await putCachedForecast(workerEnv, forecast.resortSlug, forecast);
    const cached = await getCachedForecast(workerEnv, forecast.resortSlug);
    expect(cached).not.toBeNull();
    expect(cached?.resortSlug).toBe(forecast.resortSlug);
    expect(cached?.provenance.cacheStatus).toBe("hit");
  });

  it("enforces rate-limit headers and handles CORS preflight OPTIONS /v1/resorts in workerd", async () => {
    const generalRes = await SELF.fetch("https://cirque-api.local/v1/resorts", {
      headers: { "cf-connecting-ip": "198.51.100.10" },
    });
    expect(generalRes.status).toBe(200);
    expect(generalRes.headers.get("X-RateLimit-Limit")).toBe("180");
    expect(generalRes.headers.get("X-RateLimit-Remaining")).toBe("179");

    const dynamicRes = await SELF.fetch(
      "https://cirque-api.local/v1/resorts/search?q=alta",
      {
        headers: { "cf-connecting-ip": "198.51.100.11" },
      },
    );
    expect(dynamicRes.status).toBe(200);
    expect(dynamicRes.headers.get("X-RateLimit-Limit")).toBe("60");
    expect(dynamicRes.headers.get("X-RateLimit-Remaining")).toBe("59");

    const preflightRes = await SELF.fetch(
      "https://cirque-api.local/v1/resorts",
      {
        method: "OPTIONS",
        headers: {
          Origin: "https://cirque.example.com",
          "Access-Control-Request-Method": "GET",
        },
      },
    );
    expect([200, 204]).toContain(preflightRes.status);
    expect(preflightRes.headers.get("Access-Control-Allow-Origin")).toBe("*");
    expect(preflightRes.headers.get("Access-Control-Allow-Methods")).toContain(
      "GET",
    );
  });

  it("scores a closed forecast_ledger row in Miniflare D1 and serves the verification_scores row on GET /v1/accuracy/ledger", async () => {
    const db = createDb(workerEnv.DB);
    const closedLedgerId = "snowbird:2026-12-09T00:00:00.000Z:24h:mid";

    await db
      .insert(forecastLedger)
      .values({
        id: closedLedgerId,
        resortSlug: "snowbird",
        issuedAt: "2026-12-09T00:00:00.000Z",
        targetWindowStart: "2026-12-09T00:00:00.000Z",
        targetWindowEnd: "2026-12-10T00:00:00.000Z",
        horizonHours: 24,
        bandKey: "mid",
        cirqueP10Cm: 8,
        cirqueP50Cm: 12,
        cirqueP90Cm: 16,
        modelTotalsJson: JSON.stringify({ ecmwf_ifs: 14, noaa_hrrr: 9 }),
        edgeModelVersion: DEFAULT_CIRQUE_EDGE_MODEL.version,
      })
      .onConflictDoNothing();

    // AWDB returns timestamps in station standard time (UTC-8 for Utah).
    const stationOffsetMs = 8 * 3600_000;
    const startMs = Date.parse("2026-12-07T00:00:00.000Z");
    const snwdValues = Array.from({ length: 75 }, (_, i) => ({
      date: new Date(startMs + i * 3600_000 - stationOffsetMs)
        .toISOString()
        .slice(0, 16)
        .replace("T", " "),
      value: i < 48 ? 44.0 : i < 72 ? 47.0 : 51.0,
    }));
    const wteqValues = Array.from({ length: 75 }, (_, i) => ({
      date: new Date(startMs + i * 3600_000 - stationOffsetMs)
        .toISOString()
        .slice(0, 16)
        .replace("T", " "),
      value: i < 48 ? 11.0 : 12.2,
    }));

    const mockSnotelFetch = async () =>
      new Response(
        JSON.stringify([
          {
            stationTriplet: "766:UT:SNTL",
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
                values: [{ date: "2026-12-10 04:00", value: 16.0 }],
              },
            ],
          },
        ]),
        { status: 200, headers: { "content-type": "application/json" } },
      );

    const scoreResult = await scoreClosedLedgerEntries(workerEnv, {
      now: new Date("2026-12-11T00:00:00.000Z"),
      fetchImpl: mockSnotelFetch,
    });
    expect(scoreResult).toEqual({ scored: 1, skipped: 0 });

    const res = await SELF.fetch(
      "https://cirque-api.local/v1/accuracy/ledger?resort=snowbird",
    );
    expect(res.status).toBe(200);

    const body = VerificationLedgerResponseSchema.parse(await res.json());
    expect(body.source).toBe("d1");
    expect(body.entries.some((e) => e.id === closedLedgerId)).toBe(true);

    const score = body.scores.find((s) => s.ledgerId === closedLedgerId);
    expect(score).toBeDefined();
    expect(score?.resortSlug).toBe("snowbird");
    expect(score?.observedSnowCm).toBe(10.16);
    expect(score?.observedSweMm).toBe(309.88);
    expect(score?.cirqueErrorCm).toBe(1.84);
    // The ledger stores mean pinball loss (0.573); the API serves CRPS, which is twice that
    expect(computePinballCrpsCm(8, 12, 16, 10.16)).toBe(0.573);
    expect(score?.crpsCm).toBe(1.146);
    expect(score?.withinP10P90).toBe(true);
    expect(score?.rawModelErrors).toEqual({
      ecmwf_ifs: 3.84,
      noaa_hrrr: -1.16,
    });
  });

  it("saves more scores in one run than a single D1 statement can hold", async () => {
    const db = createDb(workerEnv.DB);
    const start = Date.parse("2026-11-20T00:00:00.000Z");
    const at = (hours: number) =>
      new Date(start + hours * 3600_000).toISOString();
    const rows = Array.from({ length: 25 }, (_, i) => ({
      id: `chamonix:${at(i)}:24h:mid`,
      resortSlug: "chamonix",
      issuedAt: at(i),
      targetWindowStart: at(i),
      targetWindowEnd: at(i + 24),
      horizonHours: 24,
      cirqueP10Cm: 8,
      cirqueP50Cm: 12,
      cirqueP90Cm: 16,
      modelTotalsJson: "{}",
      edgeModelVersion: "test",
    }));
    for (const row of rows) await db.insert(forecastLedger).values(row);

    const result = await scoreClosedLedgerEntries(workerEnv, {
      now: new Date(at(60)),
      fetchImpl: async () =>
        Response.json({
          hourly: {
            time: Array.from({ length: 60 }, (_, h) => at(h).slice(0, 16)),
            snowfall: Array.from({ length: 60 }, () => 0.5),
          },
        }),
    });
    expect(result).toEqual({ scored: 25, skipped: 0 });
    const saved = await db
      .select()
      .from(verificationScores)
      .where(eq(verificationScores.resortSlug, "chamonix"));
    expect(saved.map(({ ledgerId }) => ledgerId).sort()).toEqual(
      rows.map(({ id }) => id).sort(),
    );
    expect(saved.every(({ observedSnowCm }) => observedSnowCm === 12)).toBe(
      true,
    );
  });

  it("serves a resort's track record from D1, and says so when D1 cannot be read", async () => {
    const path = "/v1/resorts/jackson-hole/track-record";
    const app = createApp({
      now: () => Date.parse("2027-01-02T18:00:00.000Z"),
    });
    const empty = TrackRecordResponseSchema.parse(
      await (await SELF.fetch(`https://cirque-api.local${path}`)).json(),
    );
    expect(empty).toMatchObject({
      headline: "Not enough checked forecasts yet.",
      score: null,
      days: [],
    });

    const db = createDb(workerEnv.DB);
    const start = Date.parse("2026-12-27T12:00:00.000Z");
    for (let day = 0; day < 6; day++) {
      for (const [horizonHours, bandKey] of [
        [48, "mid"],
        [24, "base"],
        [24, "mid"],
      ] as const) {
        const issuedMs = start + day * 24 * 3600_000;
        const issuedAt = new Date(issuedMs).toISOString();
        const id = `jackson-hole:${issuedAt}:${horizonHours}h:${bandKey}`;
        // Other horizons and elevations hold numbers that would show if they were read
        const isWanted = horizonHours === 24 && bandKey === "mid";
        await db.insert(forecastLedger).values({
          id,
          resortSlug: "jackson-hole",
          issuedAt,
          targetWindowStart: issuedAt,
          targetWindowEnd: new Date(
            issuedMs + horizonHours * 3600_000,
          ).toISOString(),
          horizonHours,
          bandKey,
          cirqueP10Cm: isWanted ? 5 : 90,
          cirqueP50Cm: isWanted ? 10 : 95,
          cirqueP90Cm: isWanted ? 20 : 99,
          modelTotalsJson: "{}",
          edgeModelVersion: "test",
        });
        // The newest day is still waiting for its score, and the oldest was a miss
        if (day === 5) continue;
        await db.insert(verificationScores).values({
          id: `score:${id}`,
          ledgerId: id,
          resortSlug: "jackson-hole",
          observedSnowCm: !isWanted ? 0 : day === 0 ? 40 : 12,
          observedSweMm: 250,
          cirqueErrorCm: 0,
          crpsCm: 0,
          withinP10P90: 1,
          rawModelErrorsJson: "{}",
        });
      }
    }

    const res = await app.request(path, undefined, workerEnv);
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toContain("max-age=300");
    const record = TrackRecordResponseSchema.parse(await res.json());
    expect(record.headline).toBe(
      "4 of 5 snow days landed in the forecast range.",
    );
    expect(record.days.map(({ date }) => date)).toEqual([
      "2026-12-31",
      "2026-12-30",
      "2026-12-29",
      "2026-12-28",
      "2026-12-27",
    ]);
    expect(
      record.days.map(({ p50Cm, observedCm }) => [p50Cm, observedCm]),
    ).toEqual([...Array.from({ length: 4 }, () => [10, 12]), [10, 40]]);

    const muchLater = createApp({
      now: () => Date.parse("2027-03-01T18:00:00.000Z"),
    });
    const old = await muchLater.request(path, undefined, workerEnv);
    expect(TrackRecordResponseSchema.parse(await old.json()).days).toEqual([]);

    const broken = {
      prepare: () => {
        throw new Error("D1 is down");
      },
    } as unknown as D1Database;
    for (const env of [{ DB: broken }, {}]) {
      const down = await app.request(path, undefined, env);
      expect(down.status).toBe(503);
      expect(down.headers.get("Cache-Control")).toBe("no-store");
      expect(await down.json()).toMatchObject({
        error: "track_record_unavailable",
      });
    }
    expect(
      (await app.request("/v1/resorts/nowhere/track-record", undefined, {}))
        .status,
    ).toBe(404);
  });

  it("serves ETag + Cache-Control and returns 304 on If-None-Match in workerd", async () => {
    const resortsRes = await SELF.fetch("https://cirque-api.local/v1/resorts");
    expect(resortsRes.status).toBe(200);
    const resortsEtag = resortsRes.headers.get("ETag");
    expect(resortsEtag).toMatch(/^"[0-9a-f]{32}"$/);
    expect(resortsRes.headers.get("Cache-Control")).toBe(EDGE_SW_CACHE_CONTROL);

    const headRes = await SELF.fetch("https://cirque-api.local/v1/resorts", {
      method: "HEAD",
    });
    expect(headRes.status).toBe(200);
    expect(headRes.headers.get("ETag")).toBe(resortsEtag);
    expect(headRes.headers.get("Cache-Control")).toBe(EDGE_SW_CACHE_CONTROL);

    const resorts304 = await SELF.fetch("https://cirque-api.local/v1/resorts", {
      headers: { "If-None-Match": resortsEtag ?? "" },
    });
    expect(resorts304.status).toBe(304);
    expect(resorts304.headers.get("ETag")).toBe(resortsEtag);
    expect(resorts304.headers.get("Cache-Control")).toBe(EDGE_SW_CACHE_CONTROL);

    const accuracyRes = await SELF.fetch(
      "https://cirque-api.local/v1/accuracy",
    );
    expect(accuracyRes.status).toBe(200);
    const accuracyEtag = accuracyRes.headers.get("ETag");
    expect(accuracyEtag).toMatch(/^"[0-9a-f]{32}"$/);
    expect(accuracyRes.headers.get("Cache-Control")).toBe(
      EDGE_SW_CACHE_CONTROL,
    );

    const accuracy304 = await SELF.fetch(
      "https://cirque-api.local/v1/accuracy",
      {
        headers: { "If-None-Match": `W/${accuracyEtag ?? ""}` },
      },
    );
    expect(accuracy304.status).toBe(304);
    expect(accuracy304.headers.get("ETag")).toBe(accuracyEtag);

    const forecast = ForecastResponseSchema.parse(forecastAltaFixture);
    await putCachedForecast(workerEnv, forecast.resortSlug, forecast);

    const compareRes = await SELF.fetch(
      "https://cirque-api.local/v1/compare?slugs=alta",
    );
    expect(compareRes.status).toBe(200);
    const compareEtag = compareRes.headers.get("ETag");
    expect(compareEtag).toMatch(/^"[0-9a-f]{32}"$/);
    expect(compareRes.headers.get("Cache-Control")).toBe(EDGE_SW_CACHE_CONTROL);

    const compare304 = await SELF.fetch(
      "https://cirque-api.local/v1/compare?slugs=alta",
      {
        headers: { "If-None-Match": compareEtag ?? "" },
      },
    );
    expect(compare304.status).toBe(304);
  });

  it("filters GET /v1/accuracy/ledger?resort=alta cleanly and validates invalid slugs in workerd", async () => {
    const altaRes = await SELF.fetch(
      "https://cirque-api.local/v1/accuracy/ledger?resort=alta",
    );
    expect(altaRes.status).toBe(200);
    const altaBody = VerificationLedgerResponseSchema.parse(
      await altaRes.json(),
    );
    expect(altaBody.source).toBe("d1");
    expect(altaBody.entries.length).toBe(2);
    expect(altaBody.entries.every((e) => e.resortSlug === "alta")).toBe(true);

    const badSlugRes = await SELF.fetch(
      "https://cirque-api.local/v1/accuracy/ledger?resort=bad!slug",
    );
    expect(badSlugRes.status).toBe(400);

    const missingResortRes = await SELF.fetch(
      "https://cirque-api.local/v1/accuracy/ledger?resort=nonexistent-peak",
    );
    expect(missingResortRes.status).toBe(404);
  });

  it("serves OpenAPI spec, Scalar UI at /openapi, and Server-Timing headers in workerd", async () => {
    const uiRes = await SELF.fetch("https://cirque-api.local/openapi");
    expect(uiRes.status).toBe(200);
    expect(uiRes.headers.get("content-type")).toContain("text/html");

    const specRes = await SELF.fetch("https://cirque-api.local/openapi/json");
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

    const healthRes = await SELF.fetch("https://cirque-api.local/v1/health");
    expect(healthRes.status).toBe(200);
    const serverTimingHeader = healthRes.headers.get("server-timing");
    expect(serverTimingHeader).toBeTruthy();
    expect(serverTimingHeader).toContain("dur=");
  });

  it("serves GET /v1/accuracy/live-summary backed by Miniflare D1 verification_scores with ETag headers", async () => {
    const res = await SELF.fetch(
      "https://cirque-api.local/v1/accuracy/live-summary",
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("ETag")).toMatch(/^"[0-9a-f]{32}"$/);
    expect(res.headers.get("Cache-Control")).toBe(EDGE_SW_CACHE_CONTROL);

    const summary = LiveVerificationSummarySchema.parse(await res.json());
    expect(summary.source).toBe("d1");
    expect(summary.sampleCount).toBeGreaterThanOrEqual(1);
    expect(summary.lastVerifiedAt).toBeTruthy();

    const cirque = summary.models.find((m) => m.modelId === "cirque");
    expect(cirque).toBeDefined();
    expect(cirque?.maeCm).toBeGreaterThanOrEqual(0);
    expect(cirque?.crpsCm).toBeGreaterThanOrEqual(0);
    expect(cirque?.coverage80pct).toBeGreaterThanOrEqual(0);
    expect(cirque?.brier12in).toBeGreaterThanOrEqual(0);

    const ecmwf = summary.models.find((m) => m.modelId === "ecmwf_ifs");
    expect(ecmwf).toBeDefined();
    expect(ecmwf?.coverage80pct).toBeNull();
  });

  it("serves GET /v1/travel/corridors, i-70-vail-pass, and donner-pass-i80 in workerd", async () => {
    const listRes = await SELF.fetch(
      "https://cirque-api.local/v1/travel/corridors",
    );
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as {
      corridors: Array<{ id: string }>;
    };
    expect(listBody.corridors.map((c) => c.id)).toContain("i-70-vail-pass");
    expect(listBody.corridors.map((c) => c.id)).toContain("donner-pass-i80");

    const nowIso = new Date().toISOString();
    const expiresIso = new Date(Date.now() + 60 * 60_000).toISOString();
    await workerEnv.FORECAST_BUCKET.put(
      CDOT_NWS_SNAPSHOT,
      JSON.stringify({
        updated: nowIso,
        features: [
          {
            properties: {
              id: "urn:oid:2.49.0.1.840.0.coz034.workerd-test",
              headline: "Winter Storm Warning for Summit County and Vail Pass",
              sent: nowIso,
              expires: expiresIso,
            },
          },
        ],
      }),
      { httpMetadata: { contentType: "application/json" } },
    );

    const vailRes = await SELF.fetch(
      "https://cirque-api.local/v1/travel/corridors/i-70-vail-pass",
    );
    expect(vailRes.status).toBe(200);
    const vailBody = (await vailRes.json()) as {
      road: { status: string; reason?: string };
      alerts: { status: string; items: Array<{ message: string }> };
    };
    expect(vailBody.road.status).toBe("unknown");
    expect(vailBody.road.reason).toBe("no_qualified_keyless_feed");
    expect(vailBody.alerts.status).toBe("reported");
    expect(vailBody.alerts.items[0]?.message).toContain("Vail Pass");

    // Seed a fresh Caltrans snapshot in Miniflare R2 so the integration test never makes live Caltrans network calls.
    const ptNow = new Intl.DateTimeFormat("sv-SE", {
      timeZone: "America/Los_Angeles",
      dateStyle: "short",
      timeStyle: "medium",
      hourCycle: "h23",
    })
      .format(new Date())
      .replace(/[,\u00a0]/g, " ")
      .replace(/ +/g, " ");
    const [recordDate, recordTime] = ptNow.split(" ");
    await workerEnv.FORECAST_BUCKET.put(
      CALTRANS_CHAIN_SNAPSHOT,
      JSON.stringify({
        data: [
          {
            cc: {
              index: "3-PLA-80-69.22-E-190",
              location: {
                district: "3",
                route: "I-80",
                direction: "East",
                milepost: "170.57",
              },
              inService: "true",
              recordTimestamp: { recordDate, recordTime },
              statusData: {
                status: "R-0",
                statusTimestamp: {
                  statusDate: recordDate,
                  statusTime: recordTime,
                },
              },
            },
          },
        ],
      }),
      { httpMetadata: { contentType: "application/json" } },
    );

    await workerEnv.FORECAST_BUCKET.put(
      CALTRANS_NWS_SNAPSHOT,
      JSON.stringify({
        updated: nowIso,
        features: [
          {
            properties: {
              id: "urn:oid:2.49.0.1.840.0.donner.workerd-test",
              headline: "Winter Weather Advisory for Greater Lake Tahoe Area and Donner Summit",
              sent: nowIso,
              expires: expiresIso,
            },
          },
        ],
      }),
      { httpMetadata: { contentType: "application/json" } },
    );

    const donnerRes = await SELF.fetch(
      "https://cirque-api.local/v1/travel/corridors/donner-pass-i80",
    );
    expect(donnerRes.status).toBe(200);
    const donnerBody = (await donnerRes.json()) as {
      traction: {
        status: string;
        checkpoints?: Array<{ fresh: boolean; code: string }>;
      };
      alerts: { status: string; items: Array<{ message: string }> };
    };
    expect(donnerBody.traction.status).toBe("unknown");
    expect(donnerBody.traction.checkpoints?.[0]?.fresh).toBe(true);
    expect(donnerBody.traction.checkpoints?.[0]?.code).toBe("R-0");
    expect(donnerBody.alerts.status).toBe("reported");
    expect(donnerBody.alerts.items[0]?.message).toContain("Donner Summit");
  });

  it("serves /v1/resorts/:slug/forecast, observations, alerts, and 404s in workerd", async () => {
    const forecast = ForecastResponseSchema.parse(forecastAltaFixture);
    await putCachedForecast(workerEnv, "alta", forecast);

    const forecastRes = await SELF.fetch(
      "https://cirque-api.local/v1/resorts/alta/forecast",
    );
    expect(forecastRes.status).toBe(200);
    expect(
      ForecastResponseSchema.parse(await forecastRes.json()).resortSlug,
    ).toBe("alta");

    const missingForecastRes = await SELF.fetch(
      "https://cirque-api.local/v1/resorts/nonexistent-peak/forecast",
    );
    expect(missingForecastRes.status).toBe(404);

    const seededObs = ObservationsResponseSchema.parse({
      resortSlug: "alta",
      resortName: "Alta",
      stations: [],
      updatedAt: new Date().toISOString(),
    });
    await putCachedObservations(workerEnv, "alta", seededObs);

    const obsRes = await SELF.fetch(
      "https://cirque-api.local/v1/resorts/alta/observations",
    );
    expect(obsRes.status).toBe(200);
    expect(
      ObservationsResponseSchema.parse(await obsRes.json()).resortSlug,
    ).toBe("alta");

    const missingObsRes = await SELF.fetch(
      "https://cirque-api.local/v1/resorts/nonexistent-peak/observations",
    );
    expect(missingObsRes.status).toBe(404);

    const seededAlerts = AlertsResponseSchema.parse({
      resortSlug: "alta",
      resortName: "Alta",
      alerts: [],
      updatedAt: new Date().toISOString(),
    });
    await putCachedAlerts(workerEnv, "alta", seededAlerts);

    const alertsRes = await SELF.fetch(
      "https://cirque-api.local/v1/resorts/alta/alerts",
    );
    expect(alertsRes.status).toBe(200);
    expect(AlertsResponseSchema.parse(await alertsRes.json()).resortSlug).toBe(
      "alta",
    );

    // Non-US resort returns empty alerts without external NWS fetch
    const intlAlertsRes = await SELF.fetch(
      "https://cirque-api.local/v1/resorts/whistler-blackcomb/alerts",
    );
    expect(intlAlertsRes.status).toBe(200);
    expect(
      AlertsResponseSchema.parse(await intlAlertsRes.json()).alerts,
    ).toEqual([]);

    const missingAlertsRes = await SELF.fetch(
      "https://cirque-api.local/v1/resorts/nonexistent-peak/alerts",
    );
    expect(missingAlertsRes.status).toBe(404);
  });

  it("serves /v1/dashboard and /v1/compare and enforces 15-slug cap and 400 validation in workerd", async () => {
    const baseForecast = ForecastResponseSchema.parse(forecastAltaFixture);
    const sampleSlugs = RESORTS_CATALOG.slice(0, 17).map((r) => r.slug);
    expect(sampleSlugs.length).toBeGreaterThan(15);

    await Promise.all(
      sampleSlugs.map((slug) =>
        putCachedForecast(workerEnv, slug, {
          ...baseForecast,
          resortSlug: slug,
        }),
      ),
    );

    const dashRes = await SELF.fetch(
      "https://cirque-api.local/v1/dashboard?slugs=alta&limit=5",
    );
    expect(dashRes.status).toBe(200);
    const dashBody = DashboardResponseSchema.parse(await dashRes.json());
    expect(dashBody.totalResortsTracked).toBe(1);
    expect(dashBody.leaders.length).toBe(1);

    const cappedDashRes = await SELF.fetch(
      `https://cirque-api.local/v1/dashboard?slugs=${sampleSlugs.join(",")}`,
    );
    expect(cappedDashRes.status).toBe(200);
    expect(cappedDashRes.headers.get("X-Cirque-Slug-Cap")).toBe("15");
    const cappedDashBody = DashboardResponseSchema.parse(
      await cappedDashRes.json(),
    );
    expect(cappedDashBody.totalResortsTracked).toBe(15);

    const missingDashRes = await SELF.fetch(
      "https://cirque-api.local/v1/dashboard?slugs=nonexistent-peak",
    );
    expect(missingDashRes.status).toBe(404);

    // Oversized slugs triggers Elysia VALIDATION -> 400 JSON (not 500)
    const oversizedSlugsRes = await SELF.fetch(
      `https://cirque-api.local/v1/dashboard?slugs=${"a,".repeat(600)}`,
    );
    expect(oversizedSlugsRes.status).toBe(400);
    const oversizedSlugsBody = (await oversizedSlugsRes.json()) as {
      error: string;
    };
    expect(oversizedSlugsBody.error).toBeTruthy();

    const missingCompareRes = await SELF.fetch(
      "https://cirque-api.local/v1/compare?slugs=nonexistent-peak",
    );
    expect(missingCompareRes.status).toBe(404);
  });

  it("enforces query bounds and 400 validation errors on /v1/forecast/point and /v1/resorts/search in workerd", async () => {
    const baseForecast = ForecastResponseSchema.parse(forecastAltaFixture);
    const pointSlug = "point-40.58--111.64";
    const pointCacheKey = buildPointForecastCacheKey({
      lat: 40.58,
      lon: -111.64,
      elevationM: 2600,
      timezone: "America/Denver",
      name: "Test Point",
    });
    await putCachedForecast(workerEnv, pointCacheKey, {
      ...baseForecast,
      resortSlug: pointSlug,
      resortName: "Test Point",
      timezone: "America/Denver",
    });

    const pointOk = await SELF.fetch(
      "https://cirque-api.local/v1/forecast/point?lat=40.58&lon=-111.64&elevationM=2600&name=Test%20Point&timezone=America/Denver",
    );
    expect(pointOk.status).toBe(200);
    expect(ForecastResponseSchema.parse(await pointOk.json()).resortSlug).toBe(
      pointSlug,
    );

    const missingLat = await SELF.fetch(
      "https://cirque-api.local/v1/forecast/point?lon=-111.64",
    );
    expect(missingLat.status).toBe(400);

    const badElevation = await SELF.fetch(
      "https://cirque-api.local/v1/forecast/point?lat=40.58&lon=-111.64&elevationM=12000",
    );
    expect(badElevation.status).toBe(400);

    const longName = await SELF.fetch(
      `https://cirque-api.local/v1/forecast/point?lat=40.58&lon=-111.64&name=${"x".repeat(101)}`,
    );
    expect(longName.status).toBe(400);

    const badTimezone = await SELF.fetch(
      "https://cirque-api.local/v1/forecast/point?lat=40.58&lon=-111.64&timezone=Mars/Olympus",
    );
    expect(badTimezone.status).toBe(400);

    const emptySearch = await SELF.fetch(
      "https://cirque-api.local/v1/resorts/search?q=",
    );
    expect(emptySearch.status).toBe(200);
    expect(await emptySearch.json()).toEqual([]);

    const shortSearch = await SELF.fetch(
      "https://cirque-api.local/v1/resorts/search?q=a",
    );
    expect(shortSearch.status).toBe(200);
    expect(Array.isArray(await shortSearch.json())).toBe(true);

    // 101 chars triggers handler bound check -> 400
    const longSearch = await SELF.fetch(
      `https://cirque-api.local/v1/resorts/search?q=${"a".repeat(101)}`,
    );
    expect(longSearch.status).toBe(400);

    // >128 chars triggers Elysia TypeBox VALIDATION -> 400 (not 500)
    const schemaOversizedSearch = await SELF.fetch(
      `https://cirque-api.local/v1/resorts/search?q=${"a".repeat(150)}`,
    );
    expect(schemaOversizedSearch.status).toBe(400);
    const schemaErrBody = (await schemaOversizedSearch.json()) as {
      error: string;
    };
    expect(schemaErrBody.error).toBeTruthy();
  });

  it("keeps the stored forecast byte-identical when the models fail after it expires", async () => {
    const generatedAt = new Date(
      Date.now() - (FORECAST_TTL_MS + 60_000),
    ).toISOString();
    const base = ForecastResponseSchema.parse(forecastAltaFixture);
    const slug = "jay-peak";
    const store = (cacheStatus: "live" | "fallback") =>
      workerEnv.FORECAST_BUCKET.put(
        `forecasts/${slug}.json`,
        JSON.stringify({
          storedAt: Date.parse(generatedAt),
          data: {
            ...base,
            resortSlug: slug,
            provenance: { ...base.provenance, generatedAt, cacheStatus },
          },
        }),
      );
    const readStored = async () => {
      const object = await workerEnv.FORECAST_BUCKET.get(
        `forecasts/${slug}.json`,
      );
      return {
        etag: object?.etag,
        uploaded: object?.uploaded,
        body: await object?.text(),
      };
    };
    let modelCalls = 0;
    const app = createApp({
      fetchFn: async () => {
        modelCalls += 1;
        return new Response("down", { status: 503 });
      },
    });
    const request = () =>
      app.request(`/v1/resorts/${slug}/forecast`, undefined, workerEnv);

    await store("live");
    const before = await readStored();
    const res = await request();
    expect(res.status).toBe(200);
    const { provenance } = ForecastResponseSchema.parse(await res.json());
    expect(provenance).toMatchObject({ cacheStatus: "stale", generatedAt });
    expect(await readStored()).toEqual(before);

    // The remembered failure lives in the real Cache API, and a made-up stored copy is not served
    await store("fallback");
    clearInMemoryCaches();
    const madeUp = await request();
    expect(madeUp.status).toBe(503);
    expect(
      ForecastUnavailableResponseSchema.parse(await madeUp.json()).error,
    ).toBe("forecast_unavailable");
    expect(modelCalls).toBe(1);
  });
});
