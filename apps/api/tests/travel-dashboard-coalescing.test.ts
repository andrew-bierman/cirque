import { describe, expect, it } from "bun:test";
import { DashboardResponseSchema } from "@cirque/contracts";
import { createApp } from "../src/app";
import type { FetcherLike } from "../src/pipeline/fetch-types";
import { isValidTimezone } from "../src/routes/point-forecast";
import { CALTRANS_CHAIN_SNAPSHOT } from "../src/services/travel-caltrans";
import {
  clearTravelR2Cache,
  parseNwsZoneAlerts,
  putTravelR2Text,
  readTravelR2Snapshot,
} from "../src/services/travel-nws";
import { clearInMemoryCaches } from "../src/storage/cache";
import type { Env } from "../src/types";

function makeOpenMeteoHourlyPayload() {
  const totalHours = 168;
  const baseMs = Math.floor(Date.now() / 3_600_000) * 3_600_000;
  const time: string[] = [];
  for (let h = 0; h < totalHours; h += 1) {
    time.push(new Date(baseMs + h * 3600_000).toISOString().slice(0, 16));
  }

  const models = [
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

    for (let h = 0; h < totalHours; h += 1) {
      const stormPeak = h >= 4 && h < 20 ? 1.8 : h >= 30 && h < 42 ? 1.1 : 0;
      temp.push(-8 + mIdx * 0.3);
      rh.push(86);
      apparent.push(-14);
      precip.push(stormPeak * (1 + mIdx * 0.05));
      snowfall.push(stormPeak * 1.4);
      prob.push(stormPeak > 0 ? 90 : 20);
      cloud.push(stormPeak > 0 ? 95 : 30);
      vis.push(stormPeak > 0 ? 800 : 18000);
      wind.push(20 + mIdx);
      gust.push(32 + mIdx);
      dir.push(295);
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

  return { elevation: 2680, hourly };
}

describe("Dashboard, travel R2, and point-forecast hot-path coalescing", () => {
  it("answers concurrent /v1/dashboard requests without sharing in-flight work", async () => {
    clearInMemoryCaches();
    let openMeteoCalls = 0;
    const payload = makeOpenMeteoHourlyPayload();

    const fetchFn: FetcherLike = async () => {
      openMeteoCalls += 1;
      await new Promise((resolve) => setTimeout(resolve, 25));
      return new Response(JSON.stringify(payload), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    };

    const app = createApp({ fetchFn });
    const [resA, resB] = await Promise.all([
      app.request("/v1/dashboard?slugs=alta,snowbird&limit=1"),
      app.request("/v1/dashboard?slugs=snowbird,alta&limit=2"),
    ]);

    expect(resA.status).toBe(200);
    expect(resB.status).toBe(200);
    const bodyA = DashboardResponseSchema.parse(await resA.json());
    const bodyB = DashboardResponseSchema.parse(await resB.json());

    expect(bodyA.leaders).toHaveLength(1);
    expect(bodyB.leaders).toHaveLength(2);
    expect(bodyA.totalResortsTracked).toBe(2);
    expect(bodyB.totalResortsTracked).toBe(2);
    // Each request reads its own two resorts: Workers cannot share I/O between requests.
    expect(openMeteoCalls).toBe(4);
  });

  it("coalesces concurrent R2 reads in readTravelR2Snapshot and reuses parsed JSON on matching ETag", async () => {
    clearTravelR2Cache();
    let getCalls = 0;
    let jsonCalls = 0;
    let cancelledBodies = 0;
    let activeEtag = '"travel-v1"';
    let activePayload: Record<string, unknown> = { data: [{ cc: { index: "1" } }] };

    const bucket = {
      async get(key: string) {
        if (key !== CALTRANS_CHAIN_SNAPSHOT) return null;
        getCalls += 1;
        await new Promise((resolve) => setTimeout(resolve, 20));
        const body = new ReadableStream<Uint8Array>({
          cancel() {
            cancelledBodies += 1;
          },
        });
        return {
          size: 512,
          etag: activeEtag,
          uploaded: new Date("2026-12-29T18:00:00.000Z"),
          body,
          async json() {
            jsonCalls += 1;
            return activePayload;
          },
        };
      },
      async put() {},
    } as unknown as R2Bucket;

    const env: Env = { FORECAST_BUCKET: bucket };

    // Concurrent reads coalesce into a single R2 get + JSON parse.
    const [s1, s2, s3] = await Promise.all([
      readTravelR2Snapshot(env, CALTRANS_CHAIN_SNAPSHOT),
      readTravelR2Snapshot(env, CALTRANS_CHAIN_SNAPSHOT),
      readTravelR2Snapshot(env, CALTRANS_CHAIN_SNAPSHOT),
    ]);
    expect(getCalls).toBe(1);
    expect(jsonCalls).toBe(1);
    expect(s1.payload).toEqual(activePayload);
    expect(s2.payload).toBe(s1.payload);
    expect(s3.payload).toBe(s1.payload);

    // Subsequent read with identical ETag skips obj.json() and cancels unused stream body.
    const s4 = await readTravelR2Snapshot(env, CALTRANS_CHAIN_SNAPSHOT);
    expect(getCalls).toBe(2);
    expect(jsonCalls).toBe(1);
    expect(cancelledBodies).toBe(1);
    expect(s4.payload).toBe(s1.payload);

    // Writing via putTravelR2Text invalidates cached ETag immediately.
    await putTravelR2Text(env, CALTRANS_CHAIN_SNAPSHOT, JSON.stringify({ data: [] }));
    activeEtag = '"travel-v2"';
    activePayload = { data: [] };
    const s5 = await readTravelR2Snapshot(env, CALTRANS_CHAIN_SNAPSHOT);
    expect(jsonCalls).toBe(2);
    expect(s5.payload).toEqual({ data: [] });
  });

  it("uses conditional R2 onlyIf etagDoesNotMatch to skip body transfer on 304 and sorts NWS alerts descending", async () => {
    clearTravelR2Cache();
    let conditionalCalls = 0;
    let bodyReads = 0;
    const etag = '"nws-v1"';
    const snapshot = {
      features: [
        {
          properties: {
            id: "old",
            sent: "2026-12-29T10:00:00Z",
            expires: "2026-12-30T10:00:00Z",
            headline: "Older Advisory",
          },
        },
        {
          properties: {
            id: "new",
            sent: "2026-12-29T12:00:00Z",
            expires: "2026-12-30T12:00:00Z",
            headline: "Newer Warning",
          },
        },
      ],
    };

    const bucket = {
      async get(key: string, options?: { onlyIf?: { etagDoesNotMatch?: string } }) {
        if (key !== "travel/cdot/nws-coz034-alerts.json") return null;
        if (options?.onlyIf?.etagDoesNotMatch === etag) {
          conditionalCalls += 1;
          // Cloudflare R2 returns a bodyless R2Object (no json()/body) when etagDoesNotMatch is false.
          return {
            size: 256,
            etag,
            uploaded: "2026-12-29T18:05:00.000Z",
          };
        }
        return {
          size: 256,
          etag,
          uploaded: "2026-12-29T18:00:00.000Z",
          async json() {
            bodyReads += 1;
            return snapshot;
          },
        };
      },
    } as unknown as R2Bucket;

    const env: Env = { FORECAST_BUCKET: bucket };
    const first = await readTravelR2Snapshot(env, "travel/cdot/nws-coz034-alerts.json");
    expect(bodyReads).toBe(1);
    expect(conditionalCalls).toBe(0);
    expect(first.uploadedMs).toBe(Date.parse("2026-12-29T18:00:00.000Z"));

    const second = await readTravelR2Snapshot(env, "travel/cdot/nws-coz034-alerts.json");
    expect(bodyReads).toBe(1);
    expect(conditionalCalls).toBe(1);
    expect(second.payload).toBe(first.payload);
    expect(second.uploadedMs).toBe(Date.parse("2026-12-29T18:05:00.000Z"));

    const parsed = parseNwsZoneAlerts(second.payload, Date.parse("2026-12-29T18:00:00.000Z"));
    expect(parsed.items.map((item) => item.message)).toEqual([
      "Newer Warning",
      "Older Advisory",
    ]);
    expect(parsed.latestUpdatedAt).toBe("2026-12-29T12:00:00.000Z");
  });

  it("validates and memoizes valid and invalid IANA timezones in point-forecast", () => {
    expect(isValidTimezone("auto")).toBe(true);
    expect(isValidTimezone("America/Denver")).toBe(true);
    expect(isValidTimezone("America/Boise")).toBe(true);
    expect(isValidTimezone("America/Boise")).toBe(true);
    expect(isValidTimezone("Not/A_Timezone")).toBe(false);
    expect(isValidTimezone("Not/A_Timezone")).toBe(false);
    expect(isValidTimezone("")).toBe(false);
    expect(isValidTimezone("a".repeat(101))).toBe(false);
  });
});
