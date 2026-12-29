import { describe, expect, it } from "bun:test";
import { getResortBySlug } from "@cirque/contracts";
import {
  computeEffectiveLapseRateCPerKm,
  computeLapseAdjustedTempC,
  evaluateCirqueEdgeModel,
  fetchResortObservations,
  generateResortForecast,
} from "../src/index";
import type { CirqueEdgeModelWeights } from "../src/edge-ml";

const alta = getResortBySlug("alta")!;

describe("SNOTEL time handling", () => {
  it("asks AWDB for the whole current day and reads timestamps as station standard time", async () => {
    let requested = new URL("http://unset");
    const station = alta.stations.find((s) => s.network === "SNOTEL")!;
    const { observations } = await fetchResortObservations(alta, {
      now: new Date("2026-12-20T18:00:00Z"),
      fetchFn: async (input) => {
        requested = new URL(String(input));
        return new Response(
          JSON.stringify([
            {
              stationTriplet: station.stationId,
              data: [
                {
                  stationElement: { elementCode: "SNWD", storedUnitCode: "in" },
                  values: [{ date: "2026-12-20 09:00", value: 40 }],
                },
              ],
            },
          ]),
        );
      },
    });
    expect(requested.searchParams.get("endDate")).toBe("2026-12-21");
    const observed = observations.stations.find((s) => s.stationId === station.stationId);
    expect(observed?.observedAt).toBe("2026-12-20T17:00:00.000Z");
  });
});

describe('point forecasts requested with timezone "auto"', () => {
  async function timezoneFor(upstream: string | undefined): Promise<string> {
    const times = Array.from({ length: 48 }, (_, h) =>
      new Date(Date.parse("2026-12-20T00:00:00Z") + h * 3600_000).toISOString().slice(0, 16),
    );
    const forecast = await generateResortForecast(
      { ...alta, timezone: "auto" },
      {},
      {
        now: new Date("2026-12-20T00:00:00Z"),
        fetchFn: async () =>
          new Response(
            JSON.stringify({
              ...(upstream ? { timezone: upstream } : {}),
              hourly: {
                time: times,
                temperature_2m: times.map(() => -5),
                precipitation: times.map(() => 0),
              },
            }),
          ),
      },
    );
    expect(forecast.provenance.cacheStatus).toBe("live");
    return forecast.timezone;
  }

  it("reports the zone Open-Meteo resolved", async () => {
    expect(await timezoneFor("America/Denver")).toBe("America/Denver");
    expect(await timezoneFor(undefined)).toBe("UTC");
  });
});

describe("upper-air inversion lapse rate ignores underground pressure levels", () => {
  it("does not trigger a false inversion from 850 hPa at high-elevation grids", () => {
    // At 2600 m, 850 hPa (~1460 m) is 1140 m below the terrain and normally ~7 C warmer.
    const res = computeEffectiveLapseRateCPerKm({
      gridTempC: -5,
      rhPct: 60,
      precipMm: 0,
      windKph: 25,
      temp850mbC: 2.5,
      temp700mbC: -8.0,
      gridElevM: 2600,
    });
    expect(res.isInversion).toBe(false);
    expect(res.lapseRateCPerKm).toBe(-6.8);

    const summitTemp = computeLapseAdjustedTempC(-5, 2600, 3300, 60, 0, {
      windKph: 25,
      temp850mbC: 2.5,
      temp700mbC: -8.0,
    });
    expect(summitTemp).toBeLessThan(-5);
  });

  it("still detects genuine inversions when an upper-air level is above the grid", () => {
    // 700 hPa (~3010 m) is above 2600 m, and 850 hPa (~1460 m) is above 900 m.
    const highInversion = computeEffectiveLapseRateCPerKm({
      gridTempC: -8,
      rhPct: 60,
      precipMm: 0,
      windKph: 25,
      temp850mbC: 0,
      temp700mbC: -4,
      gridElevM: 2600,
    });
    expect(highInversion.isInversion).toBe(true);
    expect(highInversion.lapseRateCPerKm).toBeGreaterThan(-6.8);

    const lowInversion = computeEffectiveLapseRateCPerKm({
      gridTempC: -5,
      rhPct: 60,
      precipMm: 0,
      windKph: 25,
      temp850mbC: -1,
      temp700mbC: -10,
      gridElevM: 900,
    });
    expect(lowInversion.isInversion).toBe(true);
  });
});

describe("Cirque Edge ML uses real 700 hPa temperature when provided", () => {
  it("propagates explicit temp700mbC to the MLP feature vector", () => {
    const weights: CirqueEdgeModelWeights = {
      version: "test-700mb",
      sweBiasSlope: 1,
      sweSpreadScale: 1,
      slrBase: 10,
      slrDgzBoost: 5,
      slrWindPenalty: 0.08,
      slrLakeEffectBoost: 2,
      windwardOrographicGain: 0.15,
      mlp: {
        inputMean: new Array(14).fill(0),
        inputStd: new Array(14).fill(1),
        conformalOffsetCm: 0,
        layers: [
          {
            // Isolate feature index 5 (temp_700mb_c) with distinct per-unit signs so LayerNorm preserves it
            weight: Array.from({ length: 4 }, (_, r) =>
              Array.from({ length: 14 }, (__, c) => (c === 5 ? (r < 2 ? 1.5 : -0.5) : 0.01)),
            ),
            bias: [0, 1, 2, 3],
          },
          {
            weight: [
              [0.5, 0.5, 0.5, 0.5],
              [0.4, 0.4, 0.4, 0.4],
              [0.3, 0.3, 0.3, 0.3],
            ],
            bias: [0, 0, 0],
          },
        ],
      },
    };

    const cold700 = evaluateCirqueEdgeModel(
      { precipMm: 20, tempC: -4, elevationM: 2900, temp700mbC: -18 },
      weights,
    );
    const warm700 = evaluateCirqueEdgeModel(
      { precipMm: 20, tempC: -4, elevationM: 2900, temp700mbC: -2 },
      weights,
    );
    expect(cold700.snowP50Cm).not.toBe(warm700.snowP50Cm);
  });
});
