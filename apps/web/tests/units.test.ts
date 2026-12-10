import { describe, expect, test } from "bun:test";
import { ApiError, buildApiUrl, fetchAccuracy, fetchForecast, requestJson } from "../src/lib/api";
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
});
