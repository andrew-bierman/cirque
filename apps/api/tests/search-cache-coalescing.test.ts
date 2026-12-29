import { describe, expect, it } from "bun:test";
import { createApp } from "../src/app";
import type { FetcherLike } from "../src/pipeline/fetch-types";
import { clearSearchGeocodingCache } from "../src/routes/search";

describe("GET /v1/resorts/search caching and coalescing", () => {
  it("coalesces concurrent identical geocoding queries and serves repeat queries from cache", async () => {
    clearSearchGeocodingCache();
    let calls = 0;
    const fetchFn: FetcherLike = async () => {
      calls += 1;
      await new Promise((resolve) => setTimeout(resolve, 25));
      return Response.json({
        results: [
          {
            name: "Silverton",
            admin1: "Colorado",
            country_code: "US",
            latitude: 37.8119,
            longitude: -107.6645,
            elevation: 2837,
            timezone: "America/Denver",
          },
        ],
      });
    };

    const app = createApp({ fetchFn });
    const [r1, r2, r3] = await Promise.all([
      app.request("/v1/resorts/search?q=Silverton"),
      app.request("/v1/resorts/search?q=silverton"),
      app.request("/v1/resorts/search?q=%20SILVERTON%20"),
    ]);

    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);
    expect(r3.status).toBe(200);
    expect(calls).toBe(1);

    const body1 = (await r1.json()) as Array<{ name: string }>;
    const body2 = (await r2.json()) as Array<{ name: string }>;
    expect(body1).toEqual(body2);
    expect(body1.some((loc) => loc.name === "Silverton")).toBe(true);

    // Subsequent sequential query hits warm cache without calling Open-Meteo again.
    const r4 = await app.request("/v1/resorts/search?q=silverton");
    expect(r4.status).toBe(200);
    expect(calls).toBe(1);
    expect(r4.headers.get("etag")).toBeTruthy();
  });

  it("never caches degraded geocoding responses and recovers when upstream succeeds", async () => {
    clearSearchGeocodingCache();
    let attempt = 0;
    const fetchFn: FetcherLike = async () => {
      attempt += 1;
      if (attempt === 1) {
        return new Response("upstream error", { status: 503 });
      }
      return Response.json({
        results: [
          {
            name: "Girdwood",
            admin1: "Alaska",
            country_code: "US",
            latitude: 60.9425,
            longitude: -149.1664,
            elevation: 80,
            timezone: "America/Anchorage",
          },
        ],
      });
    };

    const app = createApp({ fetchFn });
    const failed = await app.request("/v1/resorts/search?q=girdwood");
    expect(failed.status).toBe(200);
    expect(failed.headers.get("cache-control")).toBe("no-store");
    expect(failed.headers.get("etag")).toBeNull();
    expect(await failed.json()).toEqual([]);

    const recovered = await app.request("/v1/resorts/search?q=girdwood");
    expect(recovered.status).toBe(200);
    expect(recovered.headers.get("cache-control")).not.toBe("no-store");
    expect(recovered.headers.get("etag")).toBeTruthy();
    const locations = (await recovered.json()) as Array<{ name: string }>;
    expect(locations.some((loc) => loc.name === "Girdwood")).toBe(true);
    expect(attempt).toBe(2);
  });

  it("serves pre-validated /v1/resorts catalog with continent, region, and featured filters", async () => {
    const app = createApp();
    const allRes = await app.request("/v1/resorts");
    expect(allRes.status).toBe(200);
    const all = (await allRes.json()) as Array<{ slug: string; featured: boolean; country: string }>;
    expect(all.length).toBeGreaterThan(20);

    const euFeaturedRes = await app.request("/v1/resorts?continent=europe&featured=true");
    expect(euFeaturedRes.status).toBe(200);
    const euFeatured = (await euFeaturedRes.json()) as Array<{ featured: boolean }>;
    expect(euFeatured.every((r) => r.featured)).toBe(true);

    const protoRes = await app.request("/v1/resorts?continent=__proto__");
    expect(protoRes.status).toBe(200);
    expect(await protoRes.json()).toEqual([]);
  });
});
