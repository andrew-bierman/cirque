import { describe, expect, it } from "bun:test";
import { DashboardResponseSchema } from "@cirque/contracts";
import { createApp } from "../src/app";
import { createDb } from "../src/db/client";
import type { FetcherLike } from "../src/pipeline/fetch-types";
import { resolveResortsFromSlugs } from "../src/routes/compare";
import { clearInMemoryCaches, getForecastCacheGeneration } from "../src/storage/cache";

function makeOpenMeteoPayload(snowScale = 1) {
  const totalHours = 168;
  const baseMs = Math.floor(Date.now() / 3_600_000) * 3_600_000;
  const time: string[] = [];
  for (let h = 0; h < totalHours; h += 1) {
    time.push(new Date(baseMs + h * 3_600_000).toISOString().slice(0, 16));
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
      const storm = h >= 4 && h < 20 ? 1.5 * snowScale : 0;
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

describe("dashboard and compare route hot-path optimizations", () => {
  it("resolveResortsFromSlugs deduplicates, trims, and separates known/unknown slugs in one pass", () => {
    expect(resolveResortsFromSlugs(undefined)).toBeNull();
    expect(resolveResortsFromSlugs("   ")).toBeNull();

    const resolved = resolveResortsFromSlugs(" alta , bogus-peak , snowbird , alta , , bogus-peak ");
    expect(resolved).not.toBeNull();
    expect(resolved!.requested).toEqual(["alta", "bogus-peak", "snowbird"]);
    expect(resolved!.matched.map((r) => r.slug)).toEqual(["alta", "snowbird"]);
    expect(resolved!.unknown).toEqual(["bogus-peak"]);
  });

  it("coalesces concurrent /v1/compare requests with different slug orders while preserving caller order", async () => {
    clearInMemoryCaches();
    let openMeteoCalls = 0;
    const payload = makeOpenMeteoPayload(1.2);

    const fetchFn: FetcherLike = async () => {
      openMeteoCalls += 1;
      await new Promise((resolve) => setTimeout(resolve, 25));
      return new Response(JSON.stringify(payload), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    };

    const app = createApp({ fetchFn });
    const [resAB, resBA] = await Promise.all([
      app.request("/v1/compare?slugs=alta,snowbird"),
      app.request("/v1/compare?slugs=snowbird,alta"),
    ]);

    expect(resAB.status).toBe(200);
    expect(resBA.status).toBe(200);
    const itemsAB = (await resAB.json()) as Array<{ slug: string }>;
    const itemsBA = (await resBA.json()) as Array<{ slug: string }>;

    expect(itemsAB.map((i) => i.slug)).toEqual(["alta", "snowbird"]);
    expect(itemsBA.map((i) => i.slug)).toEqual(["snowbird", "alta"]);
    // Both out-of-order concurrent requests coalesced into 2 upstream fetches (1 per resort).
    expect(openMeteoCalls).toBe(2);
  });

  it("assembles schema-valid /v1/dashboard payloads without per-request Zod parsing overhead", async () => {
    clearInMemoryCaches();
    const payload = makeOpenMeteoPayload(1.4);
    const fetchFn: FetcherLike = async () =>
      new Response(JSON.stringify(payload), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });

    const app = createApp({ fetchFn });
    const res = await app.request("/v1/dashboard?slugs=alta,snowbird,not-a-resort&limit=2");
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");

    const parsed = DashboardResponseSchema.parse(await res.json());
    expect(parsed.leaders).toHaveLength(2);
    expect(parsed.totalResortsTracked).toBe(2);
    expect(parsed.unavailableSlugs).toEqual(["not-a-resort"]);
    expect(parsed.topResortSlug).toBe(parsed.leaders[0]?.slug ?? null);
  });

  it("caches createDb(d1) wrappers per D1Database binding via WeakMap", () => {
    const d1A = { prepare: () => ({}) } as unknown as D1Database;
    const d1B = { prepare: () => ({}) } as unknown as D1Database;

    const firstA = createDb(d1A);
    const secondA = createDb(d1A);
    const firstB = createDb(d1B);

    expect(secondA).toBe(firstA);
    expect(firstB).not.toBe(firstA);
  });

  it("serves warm /v1/dashboard and /v1/compare hits with deterministic ETags and invalidates on cache generation bump", async () => {
    clearInMemoryCaches();
    let snowScale = 1.0;
    let upstreamCalls = 0;
    const fetchFn: FetcherLike = async () => {
      upstreamCalls += 1;
      return new Response(JSON.stringify(makeOpenMeteoPayload(snowScale)), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    };

    const app = createApp({ fetchFn });
    const genBefore = getForecastCacheGeneration();

    const firstDash = await app.request("/v1/dashboard?slugs=alta,snowbird&limit=2");
    expect(firstDash.status).toBe(200);
    const firstEtag = firstDash.headers.get("ETag");
    expect(firstEtag).toBeTruthy();
    expect(getForecastCacheGeneration()).toBeGreaterThan(genBefore);
    const callsAfterFirst = upstreamCalls;

    // Warm 304 hit reuses precomputed immutable JSON & ETag without touching upstream.
    const warmDash304 = await app.request("/v1/dashboard?slugs=alta,snowbird&limit=2", {
      headers: { "If-None-Match": firstEtag ?? "" },
    });
    expect(warmDash304.status).toBe(304);
    expect(warmDash304.headers.get("ETag")).toBe(firstEtag);
    expect(upstreamCalls).toBe(callsAfterFirst);

    // Different limit variant on the same warm ranked set builds cleanly without re-fetching.
    const limitOneDash = await app.request("/v1/dashboard?slugs=alta,snowbird&limit=1");
    expect(limitOneDash.status).toBe(200);
    const limitOneBody = DashboardResponseSchema.parse(await limitOneDash.json());
    expect(limitOneBody.leaders).toHaveLength(1);
    expect(upstreamCalls).toBe(callsAfterFirst);

    // Warm /v1/compare preserves distinct caller orderings while reusing immutable L1 cache & 304.
    const cmpAB = await app.request("/v1/compare?slugs=alta,snowbird");
    expect(cmpAB.status).toBe(200);
    const cmpEtag = cmpAB.headers.get("ETag");
    const cmpBA = await app.request("/v1/compare?slugs=snowbird,alta");
    expect(cmpBA.status).toBe(200);
    expect(((await cmpBA.json()) as Array<{ slug: string }>).map((i) => i.slug)).toEqual([
      "snowbird",
      "alta",
    ]);
    const cmp304 = await app.request("/v1/compare?slugs=alta,snowbird", {
      headers: { "If-None-Match": cmpEtag ?? "" },
    });
    expect(cmp304.status).toBe(304);
    expect(upstreamCalls).toBe(callsAfterFirst);

    // Clearing L1 caches bumps forecastCacheGeneration and forces fresh evaluation on next request.
    snowScale = 2.5;
    clearInMemoryCaches();
    const refreshedDash = await app.request("/v1/dashboard?slugs=alta,snowbird&limit=2");
    expect(refreshedDash.status).toBe(200);
    expect(refreshedDash.headers.get("ETag")).not.toBe(firstEtag);
    expect(upstreamCalls).toBeGreaterThan(callsAfterFirst);
  });
});
