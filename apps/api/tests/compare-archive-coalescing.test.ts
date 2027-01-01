import { describe, expect, it } from "bun:test";
import { createApp } from "../src/app";
import type { FetcherLike } from "../src/pipeline/fetch-types";
import { clearInMemoryCaches } from "../src/storage/cache";
import { listR2HistoricalArchive } from "../src/storage/ledger";
import type { Env } from "../src/types";

function makeOpenMeteoPayload() {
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
      const storm = h >= 4 && h < 20 ? 1.5 : 0;
      temp.push(-7 + mIdx * 0.2);
      rh.push(85);
      apparent.push(-13);
      precip.push(storm);
      snowfall.push(storm * 1.3);
      prob.push(storm > 0 ? 88 : 15);
      cloud.push(storm > 0 ? 92 : 25);
      vis.push(storm > 0 ? 900 : 18000);
      wind.push(18);
      gust.push(28);
      dir.push(290);
      fzl.push(1800);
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
  return { elevation: 2700, hourly };
}

describe("Compare fan-out and R2 historical archive coalescing", () => {
  it("answers concurrent identical /v1/compare requests without sharing in-flight work", async () => {
    clearInMemoryCaches();
    let openMeteoCalls = 0;
    const payload = makeOpenMeteoPayload();

    const fetchFn: FetcherLike = async () => {
      openMeteoCalls += 1;
      await new Promise((resolve) => setTimeout(resolve, 25));
      return new Response(JSON.stringify(payload), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    };

    const app = createApp({ fetchFn });
    const [res1, res2, res3] = await Promise.all([
      app.request("/v1/compare?slugs=snowbird,alta"),
      app.request("/v1/compare?slugs=snowbird,alta"),
      app.request("/v1/compare?slugs=snowbird,alta"),
    ]);

    expect(res1.status).toBe(200);
    expect(res2.status).toBe(200);
    expect(res3.status).toBe(200);

    const items1 = (await res1.json()) as Array<{ slug: string }>;
    const items2 = (await res2.json()) as Array<{ slug: string }>;
    expect(items1.map((i) => i.slug)).toEqual(["snowbird", "alta"]);
    expect(items2.map((i) => i.slug)).toEqual(["snowbird", "alta"]);
    // Each request reads its own 2 resorts: Workers cannot share I/O between requests.
    expect(openMeteoCalls).toBe(6);
  });

  it("coalesces concurrent identical listR2HistoricalArchive calls per R2 bucket", async () => {
    let listCalls = 0;
    const bucket = {
      async list(opts: { prefix: string; limit: number }) {
        listCalls += 1;
        await new Promise((resolve) => setTimeout(resolve, 20));
        return {
          objects: [
            {
              key: `${opts.prefix}alta/2026-12-29T12-00-00Z.json`,
              size: 1234,
              uploaded: new Date("2026-12-29T12:00:00.000Z"),
            },
          ],
          truncated: false,
        };
      },
    } as unknown as R2Bucket;

    const env: Env = { FORECAST_BUCKET: bucket };
    const [a, b, c] = await Promise.all([
      listR2HistoricalArchive(env, { kind: "forecasts", date: "2026-12-29", limit: 20 }),
      listR2HistoricalArchive(env, { kind: "forecasts", date: "2026-12-29", limit: 20 }),
      listR2HistoricalArchive(env, { kind: "forecasts", date: "2026-12-29", limit: 20 }),
    ]);

    expect(listCalls).toBe(1);
    expect(a.entries).toHaveLength(1);
    expect(b).toEqual(a);
    expect(c).toEqual(a);
  });
});
