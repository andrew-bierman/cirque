import { beforeEach, describe, expect, it } from "bun:test";
import { getResortBySlug } from "@cirque/contracts";
import { createApp } from "../src/app";
import type { FetcherLike } from "../src/pipeline/fetch-types";
import { getOrFetchForecast } from "../src/pipeline/service";
import { clearInMemoryCaches } from "../src/storage/cache";
import type { Env } from "../src/types";

function buildMockOpenMeteoPayload(hours = 168) {
  const baseTime = Math.floor(Date.now() / 3_600_000) * 3_600_000;
  const time = Array.from({ length: hours }, (_, h) =>
    new Date(baseTime + h * 3600 * 1000).toISOString().slice(0, 16),
  );
  const models = [
    "ecmwf_ifs025",
    "ncep_hrrr_conus",
    "ncep_nbm_conus",
    "gfs_global",
    "gem_seamless",
    "icon_seamless",
  ];
  const hourly: Record<string, unknown> = { time };

  for (const modelId of models) {
    hourly[`temperature_2m_${modelId}`] = time.map((_, h) => (modelId === "ncep_hrrr_conus" && h >= 48 ? null : -6));
    hourly[`relative_humidity_2m_${modelId}`] = time.map((_, h) => (modelId === "ncep_hrrr_conus" && h >= 48 ? null : 82));
    hourly[`apparent_temperature_${modelId}`] = time.map((_, h) => (modelId === "ncep_hrrr_conus" && h >= 48 ? null : -11));
    hourly[`precipitation_${modelId}`] = time.map((_, h) => (modelId === "ncep_hrrr_conus" && h >= 48 ? null : h < 24 ? 1.5 : 0.2));
    hourly[`snowfall_${modelId}`] = time.map((_, h) => (modelId === "ncep_hrrr_conus" && h >= 48 ? null : h < 24 ? 1.8 : 0.2));
    hourly[`precipitation_probability_${modelId}`] = time.map((_, h) => (modelId === "ncep_hrrr_conus" && h >= 48 ? null : 80));
    hourly[`cloud_cover_${modelId}`] = time.map((_, h) => (modelId === "ncep_hrrr_conus" && h >= 48 ? null : 85));
    hourly[`visibility_${modelId}`] = time.map((_, h) => (modelId === "ncep_hrrr_conus" && h >= 48 ? null : 3000));
    hourly[`wind_speed_10m_${modelId}`] = time.map((_, h) => (modelId === "ncep_hrrr_conus" && h >= 48 ? null : 24));
    hourly[`wind_gusts_10m_${modelId}`] = time.map((_, h) => (modelId === "ncep_hrrr_conus" && h >= 48 ? null : 40));
    hourly[`wind_direction_10m_${modelId}`] = time.map((_, h) => (modelId === "ncep_hrrr_conus" && h >= 48 ? null : 270));
    hourly[`freezing_level_height_${modelId}`] = time.map((_, h) => (modelId === "ncep_hrrr_conus" && h >= 48 ? null : 1800));
  }

  return { hourly };
}

describe("forecast coalescing and conditional ETag", () => {
  beforeEach(() => {
    clearInMemoryCaches();
  });

  it("coalesces concurrent cache misses for the same resort", async () => {
    const alta = getResortBySlug("alta");
    expect(alta).toBeDefined();

    let upstreamCalls = 0;
    const fetchFn: FetcherLike = async () => {
      upstreamCalls += 1;
      await new Promise((resolve) => setTimeout(resolve, 25));
      return new Response(JSON.stringify(buildMockOpenMeteoPayload()), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    };

    const env: Env = {};
    const [a, b, c] = await Promise.all([
      getOrFetchForecast(alta!, env, { fetchFn }),
      getOrFetchForecast(alta!, env, { fetchFn }),
      getOrFetchForecast(alta!, env, { fetchFn }),
    ]);

    expect(a.resortSlug).toBe("alta");
    expect(b.provenance.generatedAt).toBe(a.provenance.generatedAt);
    expect(c.provenance.generatedAt).toBe(a.provenance.generatedAt);
    // 1 multi-elevation upstream call for all 3 bands, not 3x duplicate fan-outs
    expect(upstreamCalls).toBe(1);
  });

  it("returns ETag and 304 Not Modified on /v1/resorts/:slug/forecast and /v1/forecast/point", async () => {
    const fetchFn: FetcherLike = async () =>
      new Response(JSON.stringify(buildMockOpenMeteoPayload()), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });

    const app = createApp({ fetchFn });

    // First request warms the cache ("live"); second request reads from cache ("hit").
    const first = await app.fetch(new Request("http://localhost/v1/resorts/alta/forecast"), {});
    expect(first.status).toBe(200);
    const second = await app.fetch(new Request("http://localhost/v1/resorts/alta/forecast"), {});
    expect(second.status).toBe(200);
    const etag = second.headers.get("etag");
    expect(etag).toBeTruthy();

    const notModified = await app.fetch(
      new Request("http://localhost/v1/resorts/alta/forecast", {
        headers: { "if-none-match": etag! },
      }),
      {},
    );
    expect(notModified.status).toBe(304);

    const pointFirst = await app.fetch(
      new Request("http://localhost/v1/forecast/point?lat=40.5884&lon=-111.6386&elevationM=2900"),
      {},
    );
    expect(pointFirst.status).toBe(200);
    const pointSecond = await app.fetch(
      new Request("http://localhost/v1/forecast/point?lat=40.5884&lon=-111.6386&elevationM=2900"),
      {},
    );
    expect(pointSecond.status).toBe(200);
    const pointEtag = pointSecond.headers.get("etag");
    expect(pointEtag).toBeTruthy();

    const pointNotModified = await app.fetch(
      new Request("http://localhost/v1/forecast/point?lat=40.5884&lon=-111.6386&elevationM=2900", {
        headers: { "if-none-match": pointEtag! },
      }),
      {},
    );
    expect(pointNotModified.status).toBe(304);
  });
});
