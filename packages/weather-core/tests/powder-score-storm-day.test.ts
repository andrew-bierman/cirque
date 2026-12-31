import { describe, expect, it } from "bun:test";
import { ForecastResponseSchema, getResortBySlug } from "@cirque/contracts";
import {
  type CirqueEdgeModelWeights,
  DEFAULT_CIRQUE_EDGE_MODEL,
  type RawModelSeries,
  assembleForecastResponse,
  explainPowderScore,
  selectModelsForResort,
} from "../src/index";

const alta = getResortBySlug("alta")!;

/** ML stand-in that ignores its inputs and returns a fixed snow median. */
function fixedMedianModel(medianCm: number): CirqueEdgeModelWeights {
  return {
    ...DEFAULT_CIRQUE_EDGE_MODEL,
    version: "powder-score-storm-day-test",
    mlp: {
      inputMean: Array.from({ length: 14 }, () => 0),
      inputStd: Array.from({ length: 14 }, () => 1),
      conformalOffsetCm: 0,
      layers: [
        {
          weight: Array.from({ length: 2 }, () => Array.from({ length: 14 }, () => 0)),
          bias: [0, 0],
        },
        { weight: [[0, 0], [0, 0], [0, 0]], bias: [2, medianCm - 2, 1] },
      ],
    },
  };
}

function altaStorm(options: { precip24hMm: number; tempC: number; medianCm: number }) {
  const hours = 168;
  const at = (value: (hour: number) => number) => Array.from({ length: hours }, (_, h) => value(h));
  const models: RawModelSeries[] = selectModelsForResort(alta).map((spec) => ({
    spec: { ...spec, baseWeight: 0.25 },
    tempC: at(() => options.tempC),
    rhPct: at(() => 95),
    precipMm: at((h) => (h < 24 ? options.precip24hMm / 24 : 0)),
    precipProbPct: at(() => 100),
    cloudCoverPct: at(() => 100),
    visibilityM: at(() => 1000),
    windKph: at(() => 25),
    windGustKph: at(() => 45),
    windDirDeg: at(() => 200),
    freezingLevelM: at(() => alta.bands.mid.elevationM + options.tempC * 160),
  }));
  const weights = fixedMedianModel(options.medianCm);
  return assembleForecastResponse({
    resort: alta,
    env: {},
    times: at((h) => h).map((h) =>
      new Date(Date.UTC(2026, 11, 31) + h * 3_600_000).toISOString().slice(0, 16),
    ),
    models,
    gridElevM: alta.bands.mid.elevationM,
    now: new Date("2026-12-31T00:00:00Z"),
    cacheStatus: "live",
    dataSources: ["test"],
    edgeModels: { shortHorizon: weights, multiHorizon: weights },
  });
}

describe("powder score on a storm day", () => {
  it("does not call a cold storm rain because the snow median is cautious (Alta, 2026-12-31)", () => {
    // Live inputs that day: 31 mm of precipitation at -2.6 C, snow line 890 m below mid mountain,
    // 14.2 cm median. Scored 2.7 as "mixed rain snow".
    const { mid } = altaStorm({ precip24hMm: 31, tempC: -2.6, medianCm: 14.2 }).bands;
    expect(mid.snow24h.p50Cm).toBeCloseTo(14.2, 0);
    expect(mid.snowQuality).not.toBe("mixed_rain_snow");
    expect(mid.daily[0]!.snowQuality).not.toBe("mixed_rain_snow");
    expect(mid.powderScore).toBeGreaterThan(4);
    expect(mid.powderScoreBreakdown!.summary).toContain("moderate snow");
    expect(mid.powderScoreBreakdown!.summary).not.toContain("rain");
  });

  it("scores a two-foot day as a powder day", () => {
    const forecast = altaStorm({ precip24hMm: 60, tempC: -6, medianCm: 61 });
    const { mid } = forecast.bands;
    expect(mid.snow24h.p50Cm).toBeCloseTo(61, 0);
    expect(mid.powderScore).toBeGreaterThanOrEqual(8);
    expect(mid.daily[0]!.powderScore).toBeGreaterThanOrEqual(8);
    expect(ForecastResponseSchema.parse(forecast).bands.mid.powderScoreBreakdown).toEqual(
      mid.powderScoreBreakdown!,
    );
  });

  it("still marks down real rain and says so", () => {
    const { mid } = altaStorm({ precip24hMm: 31, tempC: 1.6, medianCm: 14.2 }).bands;
    expect(mid.snowQuality).toBe("mixed_rain_snow");
    expect(mid.powderScoreBreakdown!.summary).toContain("rain mixing in");
  });
});

describe("explainPowderScore", () => {
  const base = {
    snow24hCm: 30,
    snowOvernightCm: 16,
    slr: 16,
    windKph: 10,
    tempC: -10,
    snowQuality: "blower" as const,
  };

  it("names the biggest reason first and mentions a big upside", () => {
    const windy = explainPowderScore({ ...base, windKph: 90 });
    expect(windy.summary).toBe("Next 24 hours: held back by strong wind.");
    const unsure = explainPowderScore({ ...base, snow24hCm: 4, slr: 8, snow24hP90Cm: 31 });
    expect(unsure.summary).toBe(
      "Next 24 hours: held back by only light snow expected and dense, heavy snow. Forecasts disagree, and much more snow is possible.",
    );
    expect(explainPowderScore(base).summary).toContain("little holding it back");
    expect(explainPowderScore({ ...base, snow24hCm: 0 }).summary).toBe(
      "Little or no new snow expected in the next 24 hours.",
    );
  });
});
