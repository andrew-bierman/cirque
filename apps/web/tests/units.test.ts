import { describe, expect, test } from "bun:test";
import type { SearchLocationResult } from "@cirque/contracts";
import {
  ApiError,
  buildApiUrl,
  createCirqueRpcClient,
  fetchAccuracy,
  fetchAlerts,
  fetchForecast,
  fetchPointForecast,
  requestJson,
  searchLocations,
} from "../src/lib/api";
import { validateCirqueSearch } from "../src/lib/search-params";
import { applyThemeToDocument, loadThemePreference, saveThemePreference } from "../src/lib/theme";
import {
  cToF,
  cmToIn,
  fToC,
  formatElevation,
  formatSnow,
  formatSnowInterval,
  formatSnowRange,
  formatTemp,
  formatWind,
  inToCm,
  kphToMph,
  loadUnitSystem,
  mToFt,
  saveUnitSystem,
} from "../src/lib/units";

describe("unit conversions", () => {
  test("cmToIn and inToCm convert accurately", () => {
    expect(cmToIn(25.4)).toBeCloseTo(10, 5);
    expect(cmToIn(0)).toBe(0);
    expect(inToCm(10)).toBeCloseTo(25.4, 5);
  });

  test("cToF and fToC convert freezing and cold alpine temperatures", () => {
    expect(cToF(0)).toBe(32);
    expect(cToF(-10)).toBe(14);
    expect(cToF(-40)).toBe(-40);
    expect(fToC(32)).toBe(0);
    expect(fToC(14)).toBe(-10);
  });

  test("kphToMph and mToFt convert wind and elevation", () => {
    expect(kphToMph(100)).toBeCloseTo(62.1371, 4);
    expect(kphToMph(0)).toBe(0);
    expect(mToFt(1000)).toBeCloseTo(3280.84, 2);
  });

  test("formatSnowRange formats both imperial and metric cleanly", () => {
    const range = { p10Cm: 25.4, p50Cm: 38.1, p90Cm: 50.8 };
    expect(formatSnow(38.1, "imperial")).toBe('15"');
    expect(formatSnowInterval(range, "imperial")).toBe('10–20"');
    expect(formatSnowRange(range, "imperial")).toBe('15" (10–20")');

    expect(formatSnow(38.1, "metric")).toBe("38 cm");
    expect(formatSnowInterval(range, "metric")).toBe("25–51 cm");
    expect(formatSnowRange(range, "metric")).toBe("38 cm (25–51 cm)");
  });

  test("formatTemp, formatWind, and formatElevation match active unit system", () => {
    expect(formatTemp(-10, "imperial")).toBe("14°F");
    expect(formatTemp(-10, "metric")).toBe("-10°C");
    expect(formatWind(32.1869, "imperial")).toBe("20 mph");
    expect(formatWind(32.1869, "metric")).toBe("32 kph");
    expect(formatElevation(2945, "imperial", 9662)).toBe("9,662 ft");
    expect(formatElevation(2945, "metric", 9662)).toBe("2,945 m");
  });

  test("loadUnitSystem and saveUnitSystem persist in Storage", () => {
    const store = new Map<string, string>();
    const mockStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
      clear: () => store.clear(),
      key: () => null,
      length: 0,
    } as Storage;

    expect(loadUnitSystem(mockStorage)).toBe("imperial");
    saveUnitSystem("metric", mockStorage);
    expect(loadUnitSystem(mockStorage)).toBe("metric");
    saveUnitSystem("imperial", mockStorage);
    expect(loadUnitSystem(mockStorage)).toBe("imperial");
  });
});

describe("api client", () => {
  test("buildApiUrl normalizes base and path slashes", () => {
    expect(buildApiUrl("/v1/resorts", "")).toBe("/v1/resorts");
    expect(buildApiUrl("v1/resorts", "https://api.cirque.ski/")).toBe(
      "https://api.cirque.ski/v1/resorts",
    );
    expect(buildApiUrl("/v1/accuracy", "http://127.0.0.1:8787")).toBe(
      "http://127.0.0.1:8787/v1/accuracy",
    );
  });

  test("requestJson throws ApiError on HTTP 4xx/5xx without swallowing errors", async () => {
    const failingFetch = (async () =>
      new Response(JSON.stringify({ message: "Resort not found" }), {
        status: 404,
        statusText: "Not Found",
        headers: { "Content-Type": "application/json" },
      })) as unknown as typeof fetch;

    await expect(
      requestJson("/v1/resorts/unknown/forecast", {
        baseUrl: "http://127.0.0.1:8787",
        fetchImpl: failingFetch,
        allowFixtureFallback: true,
        fallback: () => ({ ok: true }),
      }),
    ).rejects.toMatchObject({
      name: "ApiError",
      status: 404,
      message: "Resort not found",
      isNetworkError: false,
    });
  });

  test("fetchForecast rethrows network errors in production mode", async () => {
    const offlineFetch = (async () => {
      throw new TypeError("Failed to fetch");
    }) as unknown as typeof fetch;

    await expect(
      fetchForecast("alta", {
        baseUrl: "https://api.cirque.ski",
        fetchImpl: offlineFetch,
        isProd: true,
      }),
    ).rejects.toBeInstanceOf(ApiError);
  });

  test("fetchForecast and fetchAccuracy return offline fixture preview when explicitly unreachable in dev/test", async () => {
    const offlineFetch = (async () => {
      throw new TypeError("Connection refused");
    }) as unknown as typeof fetch;

    const forecastResult = await fetchForecast("alta", {
      baseUrl: "http://127.0.0.1:8787",
      fetchImpl: offlineFetch,
      isProd: false,
      allowFixtureFallback: true,
    });

    expect(forecastResult.fromFallback).toBe(true);
    expect(forecastResult.data.resortSlug).toBe("alta");
    expect(forecastResult.data.bands.mid.hourly.length).toBeGreaterThan(0);

    const accuracyResult = await fetchAccuracy(undefined, {
      baseUrl: "http://127.0.0.1:8787",
      fetchImpl: offlineFetch,
      isProd: false,
      allowFixtureFallback: true,
    });

    expect(accuracyResult.fromFallback).toBe(true);
    expect(accuracyResult.data.powderBenchCompatible).toBe(true);
  });

  test("searchLocations queries /v1/resorts/search and supports offline fixture fallback", async () => {
    let requestedUrl = "";
    const okFetch = (async (input: RequestInfo | URL) => {
      requestedUrl = String(input);
      return new Response(
        JSON.stringify([
          {
            name: "Zermatt",
            region: "Valais",
            country: "CH",
            latitude: 46.0207,
            longitude: 7.7491,
            elevationM: 1620,
            timezone: "Europe/Zurich",
            isCurated: false,
          },
        ]),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as unknown as typeof fetch;

    const liveResults = await searchLocations("Zermatt", {
      baseUrl: "http://127.0.0.1:8787",
      fetchImpl: okFetch,
    });
    expect(requestedUrl).toBe("http://127.0.0.1:8787/v1/resorts/search?q=Zermatt");
    expect(liveResults).toHaveLength(1);
    expect(liveResults[0]?.name).toBe("Zermatt");

    expect(await searchLocations("   ", { fetchImpl: okFetch })).toEqual([]);

    const offlineFetch = (async () => {
      throw new TypeError("Connection refused");
    }) as unknown as typeof fetch;

    const fallbackResults = await searchLocations("Zermatt", {
      baseUrl: "http://127.0.0.1:8787",
      fetchImpl: offlineFetch,
      isProd: false,
      allowFixtureFallback: true,
    });
    expect(fallbackResults.some((item) => item.name.includes("Zermatt"))).toBe(true);
  });

  test("fetchPointForecast sends coordinates and falls back cleanly in dev/test", async () => {
    const loc: SearchLocationResult = {
      name: "Zermatt",
      region: "Valais",
      country: "CH",
      latitude: 46.0207,
      longitude: 7.7491,
      elevationM: 2950,
      timezone: "Europe/Zurich",
      isCurated: false,
    };

    let requestedUrl = "";
    const okFetch = (async (input: RequestInfo | URL) => {
      requestedUrl = String(input);
      const fallback = await fetchPointForecast(loc, {
        fetchImpl: (async () => {
          throw new TypeError("offline");
        }) as unknown as typeof fetch,
        isProd: false,
        allowFixtureFallback: true,
      });
      return new Response(JSON.stringify(fallback), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as unknown as typeof fetch;

    const liveForecast = await fetchPointForecast(loc, {
      baseUrl: "http://127.0.0.1:8787",
      fetchImpl: okFetch,
    });

    expect(requestedUrl).toContain("http://127.0.0.1:8787/v1/forecast/point?");
    expect(requestedUrl).toContain("lat=46.0207");
    expect(requestedUrl).toContain("lon=7.7491");
    expect(requestedUrl).toContain("elevationM=2950");
    expect(liveForecast.resortName).toBe("Zermatt");
    expect(liveForecast.bands.mid.elevationM).toBe(2950);
  });

  test("fetchAlerts calls /v1/resorts/:slug/alerts and returns fallback alerts when offline", async () => {
    let requestedUrl = "";
    const okFetch = (async (input: RequestInfo | URL) => {
      requestedUrl = String(input);
      return new Response(
        JSON.stringify({
          resortSlug: "alta",
          resortName: "Alta Ski Area",
          alerts: [],
          updatedAt: "2026-12-10T05:00:00Z",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as unknown as typeof fetch;

    const liveAlerts = await fetchAlerts("alta", {
      baseUrl: "http://127.0.0.1:8787",
      fetchImpl: okFetch,
    });
    expect(requestedUrl).toBe("http://127.0.0.1:8787/v1/resorts/alta/alerts");
    expect(liveAlerts.alerts).toEqual([]);

    const offlineFetch = (async () => {
      throw new TypeError("Connection refused");
    }) as unknown as typeof fetch;

    const fallbackAlerts = await fetchAlerts("alta", {
      baseUrl: "http://127.0.0.1:8787",
      fetchImpl: offlineFetch,
      isProd: false,
      allowFixtureFallback: true,
    });
    expect(fallbackAlerts.resortSlug).toBe("alta");
    expect(fallbackAlerts.alerts.length).toBeGreaterThan(0);

    const intlAlerts = await fetchAlerts("niseko", {
      baseUrl: "http://127.0.0.1:8787",
      fetchImpl: offlineFetch,
      isProd: false,
      allowFixtureFallback: true,
    });
    expect(intlAlerts.alerts).toEqual([]);
  });

  test("createCirqueRpcClient creates an Eden Treaty client bound to baseUrl", async () => {
    let requestedUrl = "";
    const okFetch = (async (input: RequestInfo | URL) => {
      requestedUrl = input instanceof Request ? input.url : String(input);
      return new Response(JSON.stringify({ status: "ok" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as unknown as typeof fetch;

    const rpc = createCirqueRpcClient("http://127.0.0.1:8787/", { fetchImpl: okFetch });
    const res = await rpc.v1.health.get();
    expect(requestedUrl).toBe("http://127.0.0.1:8787/v1/health");
    expect(res.status).toBe(200);
    expect(res.error).toBeNull();

    const relativeRpc = createCirqueRpcClient("", { fetchImpl: okFetch });
    expect(relativeRpc.v1.resorts["~path"]).toBe("/v1/resorts");
  });
});

describe("router search validation", () => {
  test("validateCirqueSearch preserves valid resort, tab, and band params", () => {
    expect(
      validateCirqueSearch({
        resort: "mt-superior",
        tab: "compare",
        band: "summit",
      }),
    ).toEqual({
      resort: "mt-superior",
      tab: "compare",
      band: "summit",
    });
  });

  test("validateCirqueSearch drops invalid or empty search params", () => {
    expect(
      validateCirqueSearch({
        resort: "   ",
        tab: "unknown",
        band: "ridge",
      }),
    ).toEqual({});
  });
});

describe("theme preference", () => {
  test("loadThemePreference and saveThemePreference persist in Storage", () => {
    const store = new Map<string, string>();
    const mockStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
      clear: () => store.clear(),
      key: () => null,
      length: 0,
    } as Storage;

    expect(loadThemePreference(mockStorage)).toBe("light");
    saveThemePreference("dark", mockStorage);
    expect(loadThemePreference(mockStorage)).toBe("dark");
    saveThemePreference("light", mockStorage);
    expect(loadThemePreference(mockStorage)).toBe("light");
  });

  test("applyThemeToDocument toggles .dark and .light classes and data-theme", () => {
    const classes = new Set<string>();
    const fakeRoot = {
      classList: {
        add: (cls: string) => classes.add(cls),
        remove: (cls: string) => classes.delete(cls),
      },
      dataset: {} as DOMStringMap,
    } as unknown as HTMLElement;

    applyThemeToDocument("dark", fakeRoot);
    expect(classes.has("dark")).toBe(true);
    expect(classes.has("light")).toBe(false);
    expect(fakeRoot.dataset.theme).toBe("dark");

    applyThemeToDocument("light", fakeRoot);
    expect(classes.has("dark")).toBe(false);
    expect(classes.has("light")).toBe(true);
    expect(fakeRoot.dataset.theme).toBe("light");
  });
});
