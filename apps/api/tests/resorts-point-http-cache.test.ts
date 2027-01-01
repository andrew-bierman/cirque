import { afterEach, describe, expect, it, spyOn } from "bun:test";
import type { Resort } from "@cirque/contracts";
import { createApp } from "../src/app";
import type { FetcherLike } from "../src/pipeline/fetch-types";
import { matchesIfNoneMatch } from "../src/routes/http-cache";
import { clearInMemoryCaches } from "../src/storage/cache";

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
    hourly[`temperature_2m_${modelId}`] = time.map((_, h) =>
      modelId === "ncep_hrrr_conus" && h >= 48 ? null : -6,
    );
    hourly[`relative_humidity_2m_${modelId}`] = time.map((_, h) =>
      modelId === "ncep_hrrr_conus" && h >= 48 ? null : 82,
    );
    hourly[`apparent_temperature_${modelId}`] = time.map((_, h) =>
      modelId === "ncep_hrrr_conus" && h >= 48 ? null : -11,
    );
    hourly[`precipitation_${modelId}`] = time.map((_, h) =>
      modelId === "ncep_hrrr_conus" && h >= 48 ? null : h < 24 ? 1.5 : 0.2,
    );
    hourly[`snowfall_${modelId}`] = time.map((_, h) =>
      modelId === "ncep_hrrr_conus" && h >= 48 ? null : h < 24 ? 1.8 : 0.2,
    );
    hourly[`precipitation_probability_${modelId}`] = time.map((_, h) =>
      modelId === "ncep_hrrr_conus" && h >= 48 ? null : 80,
    );
    hourly[`cloud_cover_${modelId}`] = time.map((_, h) =>
      modelId === "ncep_hrrr_conus" && h >= 48 ? null : 85,
    );
    hourly[`visibility_${modelId}`] = time.map((_, h) =>
      modelId === "ncep_hrrr_conus" && h >= 48 ? null : 3000,
    );
    hourly[`wind_speed_10m_${modelId}`] = time.map((_, h) =>
      modelId === "ncep_hrrr_conus" && h >= 48 ? null : 24,
    );
    hourly[`wind_gusts_10m_${modelId}`] = time.map((_, h) =>
      modelId === "ncep_hrrr_conus" && h >= 48 ? null : 40,
    );
    hourly[`wind_direction_10m_${modelId}`] = time.map((_, h) =>
      modelId === "ncep_hrrr_conus" && h >= 48 ? null : 270,
    );
    hourly[`freezing_level_height_${modelId}`] = time.map((_, h) =>
      modelId === "ncep_hrrr_conus" && h >= 48 ? null : 1800,
    );
  }

  return { hourly };
}

function makeOpenMeteoFetch(): FetcherLike {
  const body = JSON.stringify(buildMockOpenMeteoPayload());
  return async () =>
    new Response(body, {
      status: 200,
      headers: { "content-type": "application/json" },
    });
}

describe("HTTP cache ETag matching fast paths", () => {
  it("matches single and multi-value strong/weak ETags without regressions", () => {
    const etag = '"0123456789abcdef0123456789abcdef"';
    expect(matchesIfNoneMatch(etag, etag)).toBe(true);
    expect(matchesIfNoneMatch(`W/${etag}`, etag)).toBe(true);
    expect(matchesIfNoneMatch(`w/${etag}`, `W/${etag}`)).toBe(true);
    expect(matchesIfNoneMatch("*", etag)).toBe(true);
    expect(matchesIfNoneMatch(`"other", , W/${etag} , "another"`, etag)).toBe(true);
    expect(matchesIfNoneMatch(`"other", *`, etag)).toBe(true);
    expect(matchesIfNoneMatch(`"different"`, etag)).toBe(false);
    expect(matchesIfNoneMatch(`"a", "b"`, etag)).toBe(false);
    expect(matchesIfNoneMatch("", etag)).toBe(false);
    expect(matchesIfNoneMatch("   ", etag)).toBe(false);
    expect(matchesIfNoneMatch(null, etag)).toBe(false);
  });
});

describe("pre-cached /v1/resorts continent & featured payloads", () => {
  it("serves continent, featured, and empty responses with zero repeat JSON.stringify", async () => {
    const app = createApp();

    const firstEu = await app.fetch(
      new Request("http://localhost/v1/resorts?continent=europe&featured=true"),
      {},
    );
    expect(firstEu.status).toBe(200);
    const euEtag = firstEu.headers.get("etag");
    expect(euEtag).toBeTruthy();
    const euBody = (await firstEu.json()) as Resort[];
    expect(euBody.length).toBeGreaterThan(0);
    expect(euBody.every((r) => r.featured)).toBe(true);

    const protoRes = await app.fetch(
      new Request("http://localhost/v1/resorts?continent=__proto__"),
      {},
    );
    expect(protoRes.status).toBe(200);
    expect(await protoRes.json()).toEqual([]);
    const emptyEtag = protoRes.headers.get("etag");
    expect(emptyEtag).toBeTruthy();

    const stringifySpy = spyOn(JSON, "stringify");
    try {
      const secondEu = await app.fetch(
        new Request("http://localhost/v1/resorts?continent=europe&featured=true"),
        {},
      );
      expect(secondEu.status).toBe(200);
      expect(secondEu.headers.get("etag")).toBe(euEtag);

      const conditionalEu = await app.fetch(
        new Request("http://localhost/v1/resorts?continent=europe&featured=true", {
          headers: { "if-none-match": `W/${euEtag}` },
        }),
        {},
      );
      expect(conditionalEu.status).toBe(304);

      const unknownContinent = await app.fetch(
        new Request("http://localhost/v1/resorts?continent=antarctica"),
        {},
      );
      expect(unknownContinent.status).toBe(200);
      expect(unknownContinent.headers.get("etag")).toBe(emptyEtag);
      expect(await unknownContinent.json()).toEqual([]);

      expect(stringifySpy).toHaveBeenCalledTimes(0);
    } finally {
      stringifySpy.mockRestore();
    }

    const combined = await app.fetch(
      new Request("http://localhost/v1/resorts?continent=north-america&region=Wasatch"),
      {},
    );
    expect(combined.status).toBe(200);
    const combinedBody = (await combined.json()) as Resort[];
    expect(combinedBody.length).toBeGreaterThan(0);
    expect(combinedBody.every((r) => r.region.toLowerCase().includes("wasatch"))).toBe(true);
  });
});

describe("WeakMap-cached /v1/forecast/point custom metadata variants", () => {
  afterEach(() => {
    clearInMemoryCaches();
  });

  it("reuses pre-serialized JSON and ETag for warm custom-named point forecasts", async () => {
    clearInMemoryCaches();
    const fetchFn = makeOpenMeteoFetch();
    const app = createApp({ fetchFn });
    const url =
      "http://localhost/v1/forecast/point?lat=40.588&lon=-111.638&elevationM=3200&name=Mount%20Superior&region=Wasatch%20Backcountry&timezone=America/Denver";

    // First request warms L1 cache ("live"); second request reads L1 ("hit") and primes the stamped WeakMap variant.
    const first = await app.fetch(new Request(url), {});
    expect(first.status).toBe(200);
    const firstBody = (await first.json()) as { resortName: string; region: string };
    expect(firstBody.resortName).toBe("Mount Superior");
    expect(firstBody.region).toBe("Wasatch Backcountry");

    const second = await app.fetch(new Request(url), {});
    expect(second.status).toBe(200);
    const hitEtag = second.headers.get("etag");
    expect(hitEtag).toBeTruthy();

    const stringifySpy = spyOn(JSON, "stringify");
    try {
      const third = await app.fetch(new Request(url), {});
      expect(third.status).toBe(200);
      expect(third.headers.get("etag")).toBe(hitEtag);

      const notModified = await app.fetch(
        new Request(url, {
          headers: { "if-none-match": hitEtag! },
        }),
        {},
      );
      expect(notModified.status).toBe(304);
      expect(stringifySpy).toHaveBeenCalledTimes(0);
    } finally {
      stringifySpy.mockRestore();
    }

    const renamedUrl =
      "http://localhost/v1/forecast/point?lat=40.588&lon=-111.638&elevationM=3200&name=Cardiff%20Pass&region=Cottonwoods&timezone=America/Denver";
    const renamed = await app.fetch(new Request(renamedUrl), {});
    expect(renamed.status).toBe(200);
    const renamedBody = (await renamed.json()) as { resortName: string; region: string };
    expect(renamedBody.resortName).toBe("Cardiff Pass");
    expect(renamedBody.region).toBe("Cottonwoods");
    expect(renamed.headers.get("etag")).not.toBe(hitEtag);
  });
});
