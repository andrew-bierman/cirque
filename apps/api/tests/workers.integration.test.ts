/// <reference types="@cloudflare/vitest-pool-workers/types" />

import { ForecastResponseSchema } from "@cirque/contracts";
import { type D1Migration, SELF, applyD1Migrations, env } from "cloudflare:test";
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import forecastAltaFixture from "../../../packages/contracts/fixtures/forecast-alta.json";
import { createDb } from "../src/db/client";
import { forecastLedger } from "../src/db/schema";
import {
  DEFAULT_EDGE_MODEL_V3,
  EDGE_MODEL_V3_R2_KEY,
  type EdgeModelV3Weights,
  loadEdgeModelV3,
} from "../src/services/edge-ml";
import {
  VerificationLedgerResponseSchema,
  archiveForecastLedger,
  getCachedForecast,
  putCachedForecast,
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
    expect(dbRows.map((row) => row.horizonHours).sort((a, b) => a - b)).toEqual([24, 48]);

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

  it("loads EdgeModelV3 weights and forecast cache from real Miniflare R2 and Cache API", async () => {
    const customWeights: EdgeModelV3Weights = {
      version: "edge-ml-v3-r2-integration",
      sweBiasSlope: 1.07,
      sweSpreadScale: 1.2,
      slrBase: 10.1,
      slrDgzBoost: 6.2,
      slrWindPenalty: 0.08,
      slrLakeEffectBoost: 2.6,
      windwardOrographicGain: 0.21,
    };

    await workerEnv.FORECAST_BUCKET.put(EDGE_MODEL_V3_R2_KEY, JSON.stringify(customWeights), {
      httpMetadata: { contentType: "application/json" },
    });

    const loaded = await loadEdgeModelV3(workerEnv.FORECAST_BUCKET);
    expect(loaded).toEqual(customWeights);
    expect(loaded).not.toEqual(DEFAULT_EDGE_MODEL_V3);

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

    const dynamicRes = await SELF.fetch("https://cirque-api.local/v1/resorts/search?q=alta", {
      headers: { "cf-connecting-ip": "198.51.100.11" },
    });
    expect(dynamicRes.status).toBe(200);
    expect(dynamicRes.headers.get("X-RateLimit-Limit")).toBe("60");
    expect(dynamicRes.headers.get("X-RateLimit-Remaining")).toBe("59");

    const preflightRes = await SELF.fetch("https://cirque-api.local/v1/resorts", {
      method: "OPTIONS",
      headers: {
        Origin: "https://cirque.example.com",
        "Access-Control-Request-Method": "GET",
      },
    });
    expect([200, 204]).toContain(preflightRes.status);
    expect(preflightRes.headers.get("Access-Control-Allow-Origin")).toBe("*");
    expect(preflightRes.headers.get("Access-Control-Allow-Methods")).toContain("GET");
  });
});
