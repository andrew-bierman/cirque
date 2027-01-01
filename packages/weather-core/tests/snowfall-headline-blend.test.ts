import { describe, expect, it } from "bun:test";
import { getResortBySlug } from "@cirque/contracts";
import {
  type CirqueEdgeModelWeights,
  DEFAULT_CIRQUE_EDGE_MODEL,
  SNOWFALL_PHYSICS_BLEND_END_MM,
  SNOWFALL_PHYSICS_BLEND_START_MM,
  type RawModelSeries,
  assembleForecastResponse,
  evaluateCirqueEdgeModel,
  roundTo,
  selectModelsForResort,
  snowfallMlBlendWeight,
} from "../src/index";

const alta = getResortBySlug("alta")!;

/**
 * MLP that ignores every feature and always returns a snowy median (~25 cm), like a model
 * trained only on storm days when applied to a dry or trace-precipitation window.
 */
const ALWAYS_STORM_WEIGHTS: CirqueEdgeModelWeights = {
  ...DEFAULT_CIRQUE_EDGE_MODEL,
  version: "snowfall-headline-blend-test",
  mlp: {
    inputMean: Array.from({ length: 14 }, () => 0),
    inputStd: Array.from({ length: 14 }, () => 1),
    conformalOffsetCm: 0,
    layers: [
      {
        weight: Array.from({ length: 2 }, () => Array.from({ length: 14 }, () => 0)),
        bias: [0, 0],
      },
      {
        weight: [
          [0, 0],
          [0, 0],
          [0, 0],
        ],
        bias: [2, 23, 1],
      },
    ],
  },
};

/** Forecast with `totalMm` of precipitation in the first 24h, then dry, using storm-only ML. */
function forecastFirst24h(totalMm: number) {
  const hours = 168;
  const rateMm = totalMm / 24;
  const at = (value: (hour: number) => number) =>
    Array.from({ length: hours }, (_, h) => value(h));
  const models: RawModelSeries[] = selectModelsForResort(alta).map((spec) => ({
    spec: { ...spec, baseWeight: 0.25 },
    tempC: at(() => -10),
    rhPct: at(() => 85),
    precipMm: at((h) => (h < 24 ? rateMm : 0)),
    precipProbPct: at(() => 80),
    cloudCoverPct: at(() => 90),
    visibilityM: at(() => 3000),
    windKph: at(() => 15),
    windGustKph: at(() => 25),
    windDirDeg: at(() => 300),
    freezingLevelM: at(() => 1200),
  }));
  const edgeModels = {
    shortHorizon: ALWAYS_STORM_WEIGHTS,
    multiHorizon: ALWAYS_STORM_WEIGHTS,
  };
  return assembleForecastResponse({
    // The trained layer is off for US resorts, so the blend is exercised as a non-US resort.
    resort: { ...alta, country: "CH" },
    env: {},
    times: Array.from({ length: hours }, (_, h) =>
      new Date(Date.UTC(2027, 0, 5) + h * 3_600_000).toISOString().slice(0, 16),
    ),
    models,
    // At grid elevation the mid band's orographic factor is exactly 1, so window
    // precipitation equals totalMm (apart from the contract's 0.01 mm hourly rounding).
    gridElevM: alta.bands.mid.elevationM,
    now: new Date("2027-01-05T00:00:00Z"),
    cacheStatus: "live",
    dataSources: ["test"],
    edgeModels,
  });
}

function hourly24Totals(forecast: ReturnType<typeof forecastFirst24h>) {
  const slice = forecast.bands.mid.hourly.slice(0, 24);
  return {
    precipMm: slice.reduce((sum, point) => sum + point.precipMm, 0),
    physicsP50Cm: roundTo(
      slice.reduce((sum, point) => sum + point.snowfallCm, 0),
      1,
    ),
  };
}

const ML_ONLY_P50_CM = (() => {
  const out = evaluateCirqueEdgeModel(
    { precipMm: 12, tempC: -10, rhPct: 85, snowFraction: 1 },
    ALWAYS_STORM_WEIGHTS,
  );
  return roundTo(out.snowP50Cm, 1);
})();

describe("snowfall headline precipitation blend (#544)", () => {
  it("uses the hourly physics total on dry and trace-precipitation days", () => {
    const dry = forecastFirst24h(0);
    expect(dry.bands.mid.snow24h).toEqual({ p10Cm: 0, p50Cm: 0, p90Cm: 0 });
    expect(dry.bands.mid.snowOvernightCm).toBe(0);
    expect(dry.briefing.headline).toStartWith("Dry alpine conditions");
    expect(ML_ONLY_P50_CM).toBeGreaterThan(20);

    const trace = forecastFirst24h(0.72);
    const { precipMm, physicsP50Cm } = hourly24Totals(trace);
    expect(precipMm).toBeGreaterThan(0);
    expect(precipMm).toBeLessThanOrEqual(SNOWFALL_PHYSICS_BLEND_START_MM);
    expect(physicsP50Cm).toBeGreaterThan(0);
    expect(trace.bands.mid.snow24h.p50Cm).toBe(physicsP50Cm);
    expect(trace.bands.mid.snow24h.p50Cm).toBeLessThan(ML_ONLY_P50_CM);

    // Daily day-one headline is also dry/light rather than the model's storm-day median.
    const [day0] = trace.bands.mid.daily;
    expect(day0!.snow.p50Cm).toBe(physicsP50Cm);
  });

  it("blends smoothly from physics to ML across the 2-10 mm transition band", () => {
    expect(snowfallMlBlendWeight(0)).toBe(0);
    expect(snowfallMlBlendWeight(SNOWFALL_PHYSICS_BLEND_START_MM)).toBe(0);
    expect(snowfallMlBlendWeight(6)).toBe(0.5);
    expect(snowfallMlBlendWeight(SNOWFALL_PHYSICS_BLEND_END_MM)).toBe(1);
    expect(snowfallMlBlendWeight(25)).toBe(1);
    expect(snowfallMlBlendWeight(Number.NaN)).toBe(0);

    const blended = [4, 6, 8].map((totalMm) => {
      const forecast = forecastFirst24h(totalMm);
      const { precipMm, physicsP50Cm } = hourly24Totals(forecast);
      const weight = snowfallMlBlendWeight(precipMm);
      const expectedP50Cm = roundTo(
        physicsP50Cm + (ML_ONLY_P50_CM - physicsP50Cm) * weight,
        1,
      );
      expect(weight).toBeGreaterThan(0);
      expect(weight).toBeLessThan(1);
      expect(forecast.bands.mid.snow24h.p50Cm).toBe(expectedP50Cm);
      expect(forecast.bands.mid.snow24h.p50Cm).toBeGreaterThan(physicsP50Cm);
      expect(forecast.bands.mid.snow24h.p50Cm).toBeLessThan(ML_ONLY_P50_CM);
      return forecast.bands.mid.snow24h.p50Cm;
    });
    expect(blended[0]).toBeLessThan(blended[1]!);
    expect(blended[1]).toBeLessThan(blended[2]!);
  });

  it("keeps the ML median unchanged on snowy windows at or above 10 mm", () => {
    const snowy = forecastFirst24h(12);
    const { precipMm, physicsP50Cm } = hourly24Totals(snowy);
    expect(precipMm).toBeGreaterThanOrEqual(SNOWFALL_PHYSICS_BLEND_END_MM);
    expect(snowy.bands.mid.snow24h.p50Cm).toBe(ML_ONLY_P50_CM);
    expect(snowy.bands.mid.snow24h.p50Cm).not.toBe(physicsP50Cm);
    expect(snowy.bands.mid.daily[0]!.snow.p50Cm).toBe(ML_ONLY_P50_CM);
  });
});
