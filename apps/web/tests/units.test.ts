import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, test } from "bun:test";
import type { SearchLocationResult } from "@cirque/contracts";
import { createStore } from "jotai";
import {
  ApiError,
  DEFAULT_PRODUCTION_API_URL,
  buildApiUrl,
  createCirqueRpcClient,
  fetchAccuracy,
  fetchAlerts,
  fetchForecast,
  fetchPointForecast,
  fetchResorts,
  getEnvApiBaseUrl,
  requestJson,
  searchLocations,
} from "../src/lib/api";
import { loadFavorites } from "../src/lib/preferences";
import { getContinentForResort } from "../src/lib/regions";
import {
  pointLocationFromForecastSearch,
  validateCirqueSearch,
  validateForecastSearch,
  validateResortContextSearch,
} from "../src/lib/search-params";
import {
  LEGACY_USER_STATE_KEYS,
  type SavedMountain,
  USER_STATE_STORAGE_KEY,
  createSavedPointId,
  createUserStateStorage,
  getSavedMountainId,
  isMountainSaved,
  savedMountainsAtom,
  selectedResortAtom,
  themeAtom,
  toggleSavedMountainAtom,
  toggleSavedMountainList,
  unitAtom,
  userStateAtom,
} from "../src/lib/store";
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
    expect(formatElevation(-0.1, "metric")).toBe("0 m");
    expect(formatElevation(-0.1, "imperial")).toBe("0 ft");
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
    expect(forecastResult.data.provenance.cacheStatus).toBe("fallback");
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

    const sample = await fetchPointForecast(loc, {
      baseUrl: "http://127.0.0.1:8787",
      fetchImpl: (async () => {
        throw new TypeError("offline");
      }) as unknown as typeof fetch,
      isProd: false,
      allowFixtureFallback: true,
    });
    expect(sample.provenance.cacheStatus).toBe("fallback");

    const liveForecast = await fetchPointForecast(loc, {
      baseUrl: "http://127.0.0.1:8787",
      fetchImpl: okFetch,
    });

    expect(requestedUrl).toContain("http://127.0.0.1:8787/v1/forecast/point?");
    expect(requestedUrl).toContain("lat=46.0207");
    expect(requestedUrl).toContain("lon=7.7491");
    expect(requestedUrl).toContain("elevationM=2950");
    expect(requestedUrl).not.toContain("region=");
    expect(requestedUrl).not.toContain("country=");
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

  test("getEnvApiBaseUrl defaults to https://api.cirque.ski in production and preserves relative /v1 in local dev", () => {
    expect(DEFAULT_PRODUCTION_API_URL).toBe("https://api.cirque.ski");
    expect(
      getEnvApiBaseUrl({
        envApiUrl: "",
        processEnvApiUrl: "",
        isProd: true,
      }),
    ).toBe("https://api.cirque.ski");

    expect(
      getEnvApiBaseUrl({
        envApiUrl: "",
        processEnvApiUrl: "https://edge-api.cirque.ski/",
        isProd: true,
      }),
    ).toBe("https://edge-api.cirque.ski");

    expect(
      getEnvApiBaseUrl({
        envApiUrl: "https://staging-api.cirque.ski/",
        processEnvApiUrl: "https://edge-api.cirque.ski/",
        isProd: true,
      }),
    ).toBe("https://staging-api.cirque.ski");

    expect(
      getEnvApiBaseUrl({
        envApiUrl: "",
        processEnvApiUrl: "https://api.cirque.ski",
        isProd: false,
      }),
    ).toBe("");

    expect(
      getEnvApiBaseUrl({
        envApiUrl: "http://127.0.0.1:8787/",
        isProd: false,
      }),
    ).toBe("http://127.0.0.1:8787");
  });

  test("production requests resolve to https://api.cirque.ski instead of same-origin /v1/*", async () => {
    const requestedUrls: string[] = [];
    const prodFetch = (async (input: RequestInfo | URL) => {
      requestedUrls.push(String(input));
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as unknown as typeof fetch;

    await fetchResorts({ fetchImpl: prodFetch, isProd: true });
    expect(requestedUrls).toEqual(["https://api.cirque.ski/v1/resorts"]);
  });

  test("production build env and Wrangler worker config pin VITE_API_URL to https://api.cirque.ski", () => {
    const webRoot = path.resolve(import.meta.dir, "..");
    const envProd = readFileSync(path.join(webRoot, ".env.production"), "utf8");
    expect(envProd).toContain("VITE_API_URL=https://api.cirque.ski");

    const wrangler = JSON.parse(readFileSync(path.join(webRoot, "wrangler.jsonc"), "utf8")) as {
      vars?: Record<string, string>;
    };
    expect(wrangler.vars?.VITE_API_URL).toBe("https://api.cirque.ski");
  });

  test("requestJson never surfaces raw TanStack Start 406 'Only HTML requests are supported here' text", async () => {
    const htmlOnlyFetch = (async () =>
      new Response(JSON.stringify({ error: "Only HTML requests are supported here" }), {
        status: 406,
        statusText: "Not Acceptable",
        headers: { "Content-Type": "application/json" },
      })) as unknown as typeof fetch;

    await expect(
      requestJson("/v1/compare", {
        baseUrl: "https://cirque.ski",
        fetchImpl: htmlOnlyFetch,
      }),
    ).rejects.toMatchObject({
      name: "ApiError",
      status: 406,
      message: "Cirque weather API is unreachable from this host.",
    });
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

  test("validateForecastSearch preserves band and valid point coordinates", () => {
    expect(
      validateForecastSearch({
        band: "summit",
        lat: "46.0207",
        lon: "7.7491",
        elevationM: "2950.4",
        name: "Zermatt",
        region: "Valais",
        country: "CH",
        timezone: "Europe/Zurich",
      }),
    ).toEqual({
      band: "summit",
      lat: 46.0207,
      lon: 7.7491,
      elevationM: 2950,
      name: "Zermatt",
      region: "Valais",
      country: "CH",
      timezone: "Europe/Zurich",
    });

    expect(
      validateForecastSearch({
        band: "ridge",
        lat: "999",
        lon: "7.7491",
        name: "Invalid",
      }),
    ).toEqual({});

    const point = pointLocationFromForecastSearch({
      lat: 46.0207,
      lon: 7.7491,
      elevationM: 2950,
      name: "Zermatt",
      region: "Valais",
      country: "CH",
      timezone: "Europe/Zurich",
    });
    expect(point).toEqual({
      name: "Zermatt",
      region: "Valais",
      country: "CH",
      latitude: 46.0207,
      longitude: 7.7491,
      elevationM: 2950,
      timezone: "Europe/Zurich",
      isCurated: false,
    });
  });

  test("validateResortContextSearch extracts optional resort slug", () => {
    expect(validateResortContextSearch({ resort: "mt-superior" })).toEqual({
      resort: "mt-superior",
    });
    expect(validateResortContextSearch({ resort: "   " })).toEqual({});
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

describe("regions classification", () => {
  test("getContinentForResort classifies resorts globally without Wasatch special-casing", () => {
    expect(getContinentForResort({ country: "US", latitude: 40.5885 })).toBe("north-america");
    expect(getContinentForResort({ country: "CA", latitude: 50.1163 })).toBe("north-america");
    expect(getContinentForResort({ country: "FR", latitude: 45.9237 })).toBe("europe");
    expect(getContinentForResort({ country: "CH", latitude: 46.0207 })).toBe("europe");
    expect(getContinentForResort({ country: "JP", latitude: 42.8634 })).toBe("japan");
    expect(getContinentForResort({ country: "NZ", latitude: -45.0537 })).toBe("southern-hemisphere");
    expect(getContinentForResort({ country: "CL", latitude: -32.8364 })).toBe("southern-hemisphere");
  });
});

describe("Jotai local store & saved mountains", () => {
  test("defaults have zero hardcoded Wasatch favorites", () => {
    const jotaiStore = createStore();
    expect(jotaiStore.get(savedMountainsAtom)).toEqual([]);
    expect(jotaiStore.get(unitAtom)).toBe("imperial");
    expect(jotaiStore.get(themeAtom)).toBe("light");
    expect(jotaiStore.get(selectedResortAtom)).toBe("alta");
    expect(loadFavorites()).toEqual([]);
  });

  test("toggleSavedMountainList and isMountainSaved support curated resorts and custom points", () => {
    const chamonix: SavedMountain = {
      kind: "curated",
      slug: "chamonix",
      name: "Chamonix-Mont-Blanc",
      region: "French Alps",
      country: "FR",
    };
    const pointLoc = {
      name: "Aiguille du Midi",
      latitude: 45.879,
      longitude: 6.887,
      elevationM: 3842,
      region: "Haute-Savoie",
      country: "FR",
    };
    const customPoint: SavedMountain = {
      kind: "point",
      id: createSavedPointId(pointLoc),
      ...pointLoc,
    };

    expect(getSavedMountainId(chamonix)).toBe("curated:chamonix");
    expect(getSavedMountainId(customPoint)).toBe("point:45.8790,6.8870");

    let list: SavedMountain[] = [];
    expect(isMountainSaved(list, chamonix)).toBe(false);
    expect(isMountainSaved(list, customPoint)).toBe(false);

    list = toggleSavedMountainList(list, chamonix);
    list = toggleSavedMountainList(list, customPoint);
    expect(list).toHaveLength(2);
    expect(isMountainSaved(list, chamonix)).toBe(true);
    expect(isMountainSaved(list, customPoint)).toBe(true);

    list = toggleSavedMountainList(list, chamonix);
    expect(list).toHaveLength(1);
    expect(isMountainSaved(list, chamonix)).toBe(false);
    expect(isMountainSaved(list, customPoint)).toBe(true);

    const jotaiStore = createStore();
    jotaiStore.set(toggleSavedMountainAtom, customPoint);
    expect(jotaiStore.get(savedMountainsAtom)).toHaveLength(1);
    expect(jotaiStore.get(savedMountainsAtom)[0]).toMatchObject(customPoint);
    expect(typeof jotaiStore.get(savedMountainsAtom)[0]?.savedAt).toBe("string");
    jotaiStore.set(toggleSavedMountainAtom, customPoint);
    expect(jotaiStore.get(savedMountainsAtom)).toEqual([]);
  });

  test("createUserStateStorage migrates legacy keys into versioned cirque.user-state and updates timestamps", () => {
    const map = new Map<string, string>([
      [LEGACY_USER_STATE_KEYS.unit, "metric"],
      [LEGACY_USER_STATE_KEYS.theme, "dark"],
      [LEGACY_USER_STATE_KEYS.selectedResort, "chamonix"],
      [
        LEGACY_USER_STATE_KEYS.savedMountains,
        JSON.stringify([
          {
            kind: "curated",
            slug: "chamonix",
            name: "Chamonix-Mont-Blanc",
            region: "French Alps",
            country: "FR",
          },
        ]),
      ],
    ]);
    const fakeStorage = {
      getItem: (key: string) => map.get(key) ?? null,
      setItem: (key: string, value: string) => {
        map.set(key, value);
      },
      removeItem: (key: string) => {
        map.delete(key);
      },
    };

    const adapter = createUserStateStorage(() => fakeStorage, "alta");
    const fallbackState = {
      schemaVersion: 1 as const,
      updatedAt: "2026-12-10T00:00:00Z",
      preferences: { unit: "imperial" as const, theme: "light" as const, selectedResortSlug: "alta" },
      savedMountains: [],
    };

    const migrated = adapter.getItem(USER_STATE_STORAGE_KEY, fallbackState);
    expect(migrated.schemaVersion).toBe(1);
    expect(migrated.preferences).toEqual({
      unit: "metric",
      theme: "dark",
      selectedResortSlug: "chamonix",
    });
    expect(migrated.savedMountains).toHaveLength(1);
    expect(map.has(USER_STATE_STORAGE_KEY)).toBe(true);

    const jotaiStore = createStore();
    const beforeUpdatedAt = jotaiStore.get(userStateAtom).updatedAt;
    jotaiStore.set(unitAtom, "metric");
    expect(jotaiStore.get(unitAtom)).toBe("metric");
    expect(jotaiStore.get(userStateAtom).schemaVersion).toBe(1);
    expect(jotaiStore.get(userStateAtom).updatedAt >= beforeUpdatedAt).toBe(true);
  });
});
