import { describe, expect, it } from "bun:test";
import { getFixtureForecast } from "../src/lib/fixtures";
import {
  buildChartCsvFilename,
  formatResortBriefingText,
  serializeChartTextToCsv,
} from "../src/lib/forecast-export";
import { getStormSlabAdvisory } from "../src/lib/resort-header-utils";
import { summarizeSnowUncertainty } from "../src/lib/uncertainty";
import { getResortBySlug } from "@cirque/contracts";

describe("forecast-export helpers", () => {
  it("serializes ChartText to RFC 4180 CSV with proper quote and comma escaping", () => {
    const csv = serializeChartTextToCsv({
      summary: "Summary text",
      columns: ["Day", "Expected (in)", "Note"],
      rows: [
        ["Mon, Jan 4", '5.5"', "Dry powder"],
        ["Tue, Jan 5", '12"', 'Line 1\n"Storm"'],
      ],
    });

    expect(csv).toBe(
      [
        "Day,Expected (in),Note",
        '"Mon, Jan 4","5.5""",Dry powder',
        '"Tue, Jan 5","12""","Line 1\n""Storm"""',
      ].join("\n"),
    );
  });

  it("builds safe sanitized CSV filenames with fallback for blank titles", () => {
    expect(buildChartCsvFilename("Snowfall forecast")).toBe("cirque-snowfall-forecast.csv");
    expect(buildChartCsvFilename("Snow-to-liquid ratio & water!")).toBe(
      "cirque-snow-to-liquid-ratio-water.csv",
    );
    expect(buildChartCsvFilename("   !!!   ")).toBe("cirque-chart-data.csv");
  });

  it("formats a plain-text resort storm briefing in imperial and metric units", () => {
    const resort = getResortBySlug("alta")!;
    const forecast = getFixtureForecast("alta");
    const bandForecast = forecast.bands.summit;
    const activeBandMeta = resort.bands.summit;
    const slabAdvisory = getStormSlabAdvisory(bandForecast);

    const imperial = formatResortBriefingText({
      forecast,
      bandForecast,
      activeBandMeta,
      snowLineM: 2200,
      powderTier: "Powder Day",
      slabAdvisory: { active: true, snow24hCm: 35, maxWind24hKph: 50 },
      unit: "imperial",
      url: "https://cirque.ski/forecast/alta?band=summit",
    });

    expect(imperial).toContain(`Alta Ski Area (${activeBandMeta.label}`);
    expect(imperial).toContain("ft) — Powder Day");
    expect(imperial).toContain("24h Snow:");
    expect(imperial).toContain("Advisory: Wind-Slab Advisory (14\" / 24h + 31 mph sustained)");
    expect(imperial).toContain("Forecast: https://cirque.ski/forecast/alta?band=summit");

    const metric = formatResortBriefingText({
      forecast,
      bandForecast,
      activeBandMeta,
      snowLineM: 2200,
      powderTier: "Steady",
      slabAdvisory: { ...slabAdvisory, active: false },
      unit: "metric",
    });

    expect(metric).toContain("m) — Steady");
    expect(metric).toContain("cm");
    expect(metric).not.toContain("Advisory: Wind-Slab Advisory");
    expect(metric).not.toContain("Forecast: ");
  });
});

describe("unit-aware summarizeSnowUncertainty", () => {
  it("formats model divergence note in inches for imperial and cm for metric", () => {
    const range = { p10Cm: 18, p50Cm: 28, p90Cm: 42 };
    const models = [
      {
        modelId: "ecmwf",
        displayName: "ECMWF",
        provider: "ECMWF",
        resolutionKm: 9,
        weight: 0.4,
        snow24hCm: 40,
        snow48hCm: 55,
        snow7dCm: 80,
        initializedAt: "2026-12-29T00:00:00Z",
      },
      {
        modelId: "gfs",
        displayName: "GFS",
        provider: "NOAA",
        resolutionKm: 13,
        weight: 0.3,
        snow24hCm: 20,
        snow48hCm: 30,
        snow7dCm: 45,
        initializedAt: "2026-12-29T00:00:00Z",
      },
    ];

    const imperial = summarizeSnowUncertainty(range, 62, models, "imperial");
    const metric = summarizeSnowUncertainty(range, 62, models, "metric");

    expect(imperial.modelDivergenceNote).toBe('ECMWF 16" vs GFS 7.9"');
    expect(metric.modelDivergenceNote).toBe("ECMWF 40 cm vs GFS 20 cm");
    expect(imperial.prob6InPct).toBeGreaterThanOrEqual(80);
    expect(imperial.prob12InPct).toBeGreaterThanOrEqual(20);
  });
});
