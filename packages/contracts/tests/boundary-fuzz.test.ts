import { describe, expect, it } from "bun:test";
import forecastAltaFixture from "../fixtures/forecast-alta.json";
import travelLccFixture from "../fixtures/travel-corridor-lcc.json";
import {
  ForecastResponseSchema,
  SearchLocationResultSchema,
  TravelCorridorResultSchema,
} from "../src";

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

const VALID_SEARCH_LOCATION = {
  slug: "alta",
  name: "Alta Ski Area",
  region: "Wasatch",
  country: "US",
  latitude: 40.5884,
  longitude: -111.6386,
  elevationM: 2945,
  timezone: "America/Denver",
  isCurated: true,
};

describe("@cirque/contracts boundary and fuzz tests", () => {
  it("accepts exact numeric boundary values on ForecastResponseSchema", () => {
    const forecast = cloneJson(forecastAltaFixture);
    const point = forecast.bands.mid.hourly[0]!;
    point.windDirDeg = 0;
    point.precipProbPct = 0;
    point.cloudCoverPct = 0;
    point.precipMm = 0;
    point.snowfallCm = 0;
    forecast.bands.mid.powderScore = 0;
    forecast.bands.mid.daily[0]!.confidencePct = 0;
    forecast.models[0]!.weight = 0;

    expect(ForecastResponseSchema.safeParse(forecast).success).toBe(true);

    point.windDirDeg = 360;
    point.precipProbPct = 100;
    point.cloudCoverPct = 100;
    forecast.bands.mid.powderScore = 10;
    forecast.bands.mid.daily[0]!.confidencePct = 100;
    forecast.models[0]!.weight = 1;

    expect(ForecastResponseSchema.safeParse(forecast).success).toBe(true);
  });

  it("rejects out-of-range and non-finite numeric boundaries on ForecastResponseSchema", () => {
    const mutations: Array<(f: typeof forecastAltaFixture) => void> = [
      (f) => {
        f.bands.mid.hourly[0]!.windDirDeg = -0.01;
      },
      (f) => {
        f.bands.mid.hourly[0]!.windDirDeg = 360.01;
      },
      (f) => {
        f.bands.mid.hourly[0]!.precipProbPct = 100.1;
      },
      (f) => {
        f.bands.mid.hourly[0]!.cloudCoverPct = -1;
      },
      (f) => {
        f.bands.mid.hourly[0]!.precipMm = -0.1;
      },
      (f) => {
        f.bands.mid.hourly[0]!.snowfallCm = -0.1;
      },
      (f) => {
        f.bands.mid.powderScore = 10.1;
      },
      (f) => {
        f.bands.mid.daily[0]!.confidencePct = -1;
      },
      (f) => {
        f.models[0]!.weight = 1.01;
      },
      (f) => {
        f.bands.mid.currentTempC = Number.NaN;
      },
      (f) => {
        f.bands.mid.snow24h.p50Cm = Number.NEGATIVE_INFINITY;
      },
    ];

    for (const mutate of mutations) {
      const candidate = cloneJson(forecastAltaFixture);
      mutate(candidate);
      expect(ForecastResponseSchema.safeParse(candidate).success).toBe(false);
    }
  });

  it("rejects a non-finite number that JSON would serialize as null on ForecastResponseSchema", () => {
    const mutations: Array<(f: typeof forecastAltaFixture) => void> = [
      (f) => {
        f.bands.mid.currentTempC = Number.POSITIVE_INFINITY;
      },
      (f) => {
        f.bands.mid.elevationM = Number.NEGATIVE_INFINITY;
      },
      (f) => {
        f.bands.mid.snow24h.p50Cm = Number.POSITIVE_INFINITY;
      },
      (f) => {
        f.bands.mid.hourly[0]!.tempC = Number.POSITIVE_INFINITY;
      },
      (f) => {
        f.bands.mid.hourly[0]!.apparentTempC = Number.NEGATIVE_INFINITY;
      },
      (f) => {
        f.bands.mid.hourly[0]!.windKph = Number.POSITIVE_INFINITY;
      },
      (f) => {
        f.bands.mid.hourly[0]!.freezingLevelM = Number.POSITIVE_INFINITY;
      },
      (f) => {
        f.bands.mid.hourly[0]!.snowLineM = Number.POSITIVE_INFINITY;
      },
      (f) => {
        f.bands.mid.daily[0]!.tempMaxC = Number.POSITIVE_INFINITY;
      },
      (f) => {
        f.models[0]!.resolutionKm = Number.POSITIVE_INFINITY;
      },
    ];

    // structuredClone, not cloneJson: a JSON round trip would already have turned these into null
    expect(ForecastResponseSchema.safeParse(structuredClone(forecastAltaFixture)).success).toBe(
      true,
    );
    for (const mutate of mutations) {
      const candidate = structuredClone(forecastAltaFixture);
      mutate(candidate);
      expect(ForecastResponseSchema.safeParse(candidate).success).toBe(false);
    }
  });

  it("rejects invalid types, missing fields, and non-integer IDs on TravelCorridorResultSchema", () => {
    const badFloatId = cloneJson(travelLccFixture) as Record<string, unknown>;
    badFloatId.closure = {
      ...travelLccFixture.closure,
      events: [{ id: 1.5, scope: "both_directions", direction: null, updatedAt: null }],
    };
    expect(TravelCorridorResultSchema.safeParse(badFloatId).success).toBe(false);

    const badStatus = cloneJson(travelLccFixture) as Record<string, unknown>;
    badStatus.road = { ...(badStatus.road as object), status: "open_maybe" };
    expect(TravelCorridorResultSchema.safeParse(badStatus).success).toBe(false);

    const missingCorridor = cloneJson(travelLccFixture) as Record<string, unknown>;
    delete missingCorridor.corridor;
    expect(TravelCorridorResultSchema.safeParse(missingCorridor).success).toBe(false);
  });

  it("rejects out-of-range or non-finite coordinates and missing required fields on SearchLocationResultSchema", () => {
    expect(SearchLocationResultSchema.safeParse(VALID_SEARCH_LOCATION).success).toBe(true);

    for (const badField of [
      { latitude: Number.NaN },
      { latitude: -90.1 },
      { latitude: 90.1 },
      { longitude: Number.POSITIVE_INFINITY },
      { longitude: -180.1 },
      { longitude: 180.1 },
      { elevationM: Number.NEGATIVE_INFINITY },
      { isCurated: "true" },
      { name: 123 },
      { name: "" },
      { timezone: "" },
    ]) {
      expect(
        SearchLocationResultSchema.safeParse({ ...VALID_SEARCH_LOCATION, ...badField }).success,
      ).toBe(false);
    }

    const { timezone: _omitted, ...missingTz } = VALID_SEARCH_LOCATION;
    expect(SearchLocationResultSchema.safeParse(missingTz).success).toBe(false);
  });

  it("strips extra fields and prototype-pollution keys without polluting Object.prototype", () => {
    const rawForecast = JSON.parse(
      JSON.stringify({
        ...forecastAltaFixture,
        extraField: "unexpected",
        __proto__: { polluted: true },
        constructor: { prototype: { polluted: true } },
      }),
    );
    const parsedForecast = ForecastResponseSchema.parse(rawForecast);
    expect((parsedForecast as Record<string, unknown>).extraField).toBeUndefined();
    expect(Object.prototype.hasOwnProperty.call(parsedForecast, "constructor")).toBe(false);
    expect(({} as { polluted?: boolean }).polluted).toBeUndefined();

    const rawTravel = JSON.parse(
      JSON.stringify({
        ...travelLccFixture,
        unexpectedNested: { a: 1 },
        __proto__: { pollutedTravel: true },
      }),
    );
    const parsedTravel = TravelCorridorResultSchema.parse(rawTravel);
    expect((parsedTravel as Record<string, unknown>).unexpectedNested).toBeUndefined();
    expect(({} as { pollutedTravel?: boolean }).pollutedTravel).toBeUndefined();

    const rawSearch = JSON.parse(
      JSON.stringify({
        ...VALID_SEARCH_LOCATION,
        extraScore: 99,
        __proto__: { pollutedSearch: true },
      }),
    );
    const parsedSearch = SearchLocationResultSchema.parse(rawSearch);
    expect((parsedSearch as Record<string, unknown>).extraScore).toBeUndefined();
    expect(({} as { pollutedSearch?: boolean }).pollutedSearch).toBeUndefined();
  });

  it("survives deterministic seeded fuzz mutations across all three schemas", () => {
    const rand = mulberry32(4042026);
    const weirdValues: unknown[] = [
      null,
      undefined,
      "",
      "not-a-timestamp",
      -9999,
      -0.001,
      0,
      360.5,
      100000,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      [],
      {},
      true,
    ];

    for (let i = 0; i < 100; i++) {
      const weird = weirdValues[Math.floor(rand() * weirdValues.length)];

      const forecastCandidate = cloneJson(forecastAltaFixture) as Record<string, unknown>;
      const forecastKeys = ["resortSlug", "briefing", "bands", "models", "provenance"];
      forecastCandidate[forecastKeys[Math.floor(rand() * forecastKeys.length)]!] = weird;
      expect(() => ForecastResponseSchema.safeParse(forecastCandidate)).not.toThrow();

      const travelCandidate = cloneJson(travelLccFixture) as Record<string, unknown>;
      const travelKeys = ["corridor", "checkedAt", "road", "traction", "closure", "alerts"];
      travelCandidate[travelKeys[Math.floor(rand() * travelKeys.length)]!] = weird;
      expect(() => TravelCorridorResultSchema.safeParse(travelCandidate)).not.toThrow();

      const searchCandidate = { ...VALID_SEARCH_LOCATION } as Record<string, unknown>;
      const searchKeys = Object.keys(VALID_SEARCH_LOCATION);
      searchCandidate[searchKeys[Math.floor(rand() * searchKeys.length)]!] = weird;
      const searchRes = SearchLocationResultSchema.safeParse(searchCandidate);
      if (weird !== null && typeof weird !== "string" && searchRes.success) {
        expect(Number.isFinite(searchRes.data.latitude)).toBe(true);
        expect(Number.isFinite(searchRes.data.longitude)).toBe(true);
      }
    }
  });
});
