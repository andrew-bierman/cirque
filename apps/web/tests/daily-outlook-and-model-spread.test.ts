import { describe, expect, test } from "bun:test";
import type { DailySummary, ModelBreakdown } from "@cirque/contracts";
import {
  classifyDailyWindSeverity,
  summarizeDailyOutlook,
} from "../src/lib/daily-outlook";
import {
  classifyConsensusTightness,
  sortModelBreakdown,
  summarizeModelSpread,
} from "../src/lib/model-spread";

function makeDay(date: string, dayName: string, overrides: Partial<DailySummary> = {}): DailySummary {
  return {
    date,
    dayName,
    snow: { p10Cm: 0, p50Cm: 0, p90Cm: 0 },
    overnightSnowCm: 0,
    daytimeSnowCm: 0,
    precipMm: 0,
    tempMinC: -8,
    tempMaxC: -2,
    windMaxKph: 20,
    gustMaxKph: 32,
    avgSlr: 12,
    snowLineMinM: 1800,
    snowLineMaxM: 2100,
    snowQuality: "dry_powder",
    confidencePct: 82,
    powderScore: 5.5,
    summary: "Light flurries",
    ...overrides,
  };
}

function makeModel(
  modelId: string,
  displayName: string,
  overrides: Partial<ModelBreakdown> = {},
): ModelBreakdown {
  return {
    modelId,
    displayName,
    provider: "NOAA",
    resolutionKm: 3,
    weight: 0.25,
    snow24hCm: 15,
    snow48hCm: 25,
    snow7dCm: 45,
    initializedAt: "2026-12-20T12:00:00Z",
    ...overrides,
  };
}

describe("daily-outlook", () => {
  test("classifyDailyWindSeverity distinguishes normal, elevated, and severe gusts", () => {
    expect(classifyDailyWindSeverity(40)).toBe("normal");
    expect(classifyDailyWindSeverity(55)).toBe("elevated");
    expect(classifyDailyWindSeverity(82)).toBe("severe");
  });

  test("summarizeDailyOutlook identifies peak storm day, overnight total, and windy days", () => {
    const days = [
      makeDay("2026-12-20", "Sun", {
        snow: { p10Cm: 4, p50Cm: 8.5, p90Cm: 14 },
        overnightSnowCm: 5.5,
        daytimeSnowCm: 3.0,
        gustMaxKph: 42,
      }),
      makeDay("2026-12-21", "Mon", {
        snow: { p10Cm: 12, p50Cm: 22.0, p90Cm: 34 },
        overnightSnowCm: 14.0,
        daytimeSnowCm: 8.0,
        gustMaxKph: 68,
        tempMinC: -13,
      }),
      makeDay("2026-12-22", "Tue", {
        snow: { p10Cm: 0, p50Cm: 1.5, p90Cm: 3 },
        overnightSnowCm: 1.5,
        gustMaxKph: 84,
        tempMaxC: 1,
      }),
    ];

    const summary = summarizeDailyOutlook(days);
    expect(summary.totalSnowCm).toBe(32);
    expect(summary.totalOvernightSnowCm).toBe(21);
    expect(summary.stormDayCount).toBe(2);
    expect(summary.peakDayDate).toBe("2026-12-21");
    expect(summary.peakDayName).toBe("Mon");
    expect(summary.peakDaySnowCm).toBe(22);
    expect(summary.maxGustKph).toBe(84);
    expect(summary.maxGustDayDate).toBe("2026-12-22");
    expect(summary.maxGustDayName).toBe("Tue");
    expect(summary.windyDayCount).toBe(2);
    expect(summary.minTempC).toBe(-13);
    expect(summary.maxTempC).toBe(1);
    expect(summary.maxSnowP90Cm).toBe(34);
  });
});

describe("model-spread", () => {
  const models = [
    makeModel("cirque-ensemble", "Cirque Ensemble", { weight: 1, snow24hCm: 18, snow48hCm: 32, snow7dCm: 60 }),
    makeModel("hrrr", "NOAA HRRR", { weight: 0.35, snow24hCm: 24, snow48hCm: 38, snow7dCm: 55 }),
    makeModel("ecmwf", "ECMWF IFS", { provider: "ECMWF", weight: 0.4, snow24hCm: 19, snow48hCm: 34, snow7dCm: 72 }),
    makeModel("gfs", "NOAA GFS", { weight: 0.25, snow24hCm: 11, snow48hCm: 20, snow7dCm: 48 }),
  ];

  test("classifyConsensusTightness classifies tight, moderate, and wide relative spreads", () => {
    expect(classifyConsensusTightness(2.5, 20)).toBe("tight");
    expect(classifyConsensusTightness(10, 22)).toBe("moderate");
    expect(classifyConsensusTightness(18, 24)).toBe("wide");
  });

  test("summarizeModelSpread identifies bullish and conservative NWP outliers per horizon", () => {
    const s24 = summarizeModelSpread(models, "24h");
    expect(s24.minCm).toBe(11);
    expect(s24.maxCm).toBe(24);
    expect(s24.spreadCm).toBe(13);
    expect(s24.tightness).toBe("moderate");
    expect(s24.bullishModelId).toBe("hrrr");
    expect(s24.conservativeModelId).toBe("gfs");
    expect(s24.bullishModel).toEqual({
      displayName: "NOAA HRRR",
      shortName: "HRRR",
      valueCm: 24,
      deltaCm: 6,
    });
    expect(s24.conservativeModel).toEqual({
      displayName: "NOAA GFS",
      shortName: "GFS",
      valueCm: 11,
      deltaCm: -7,
    });

    const s7d = summarizeModelSpread(models, "7d");
    expect(s7d.bullishModelId).toBe("ecmwf");
    expect(s7d.conservativeModelId).toBe("gfs");
    expect(s7d.bullishModel?.shortName).toBe("ECMWF IFS");
    expect(s7d.conservativeModel?.shortName).toBe("GFS");
  });

  test("sortModelBreakdown anchors Cirque ensemble first while sorting NWP models", () => {
    const bySnow = sortModelBreakdown(models, "7d", "snow-desc").map((m) => m.modelId);
    expect(bySnow).toEqual(["cirque-ensemble", "ecmwf", "hrrr", "gfs"]);

    const byWeight = sortModelBreakdown(models, "24h", "weight-desc").map((m) => m.modelId);
    expect(byWeight).toEqual(["cirque-ensemble", "ecmwf", "hrrr", "gfs"]);
  });
});
