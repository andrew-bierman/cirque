import { describe, expect, it } from "bun:test";
import {
  buildHistoricalStormBarsMap,
  buildHorizonMaeScrubPoints,
  buildHorizonMaeSeries,
  buildResortNameBySlug,
  describeHorizonMae,
  findUncheckedUnavailableNames,
} from "../src/lib/accuracy-chart-metrics";

const SAMPLE_HORIZONS = [
  { horizonHours: 24, cirqueMaeCm: 5.08, nwsMaeCm: 7.62, rawNwpMaeCm: 10.16, improvementPct: 50 },
  { horizonHours: 48, cirqueMaeCm: 8.89, nwsMaeCm: 11.43, rawNwpMaeCm: 15.24, improvementPct: 41.7 },
  { horizonHours: 72, cirqueMaeCm: 12.7, nwsMaeCm: 16.51, rawNwpMaeCm: 20.32, improvementPct: 37.5 },
];

describe("accuracy chart metrics and dashboard alert indexing helpers", () => {
  it("converts horizon MAE benchmarks in a single pass for metric and imperial units", () => {
    const metric = buildHorizonMaeSeries(SAMPLE_HORIZONS, "metric");
    expect(metric).toHaveLength(3);
    expect(metric[0]).toEqual({
      horizon: "24h",
      horizonHours: 24,
      cirque: 5.08,
      nws: 7.62,
      rawNwp: 10.16,
      rawCirqueCm: 5.08,
      rawNwsCm: 7.62,
      rawNwpCm: 10.16,
      improvementPct: 50,
    });

    const imperial = buildHorizonMaeSeries(SAMPLE_HORIZONS, "imperial");
    expect(imperial[0]?.cirque).toBe(2);
    expect(imperial[0]?.nws).toBe(3);
    expect(imperial[0]?.rawNwp).toBe(4);
  });

  it("builds accessible horizon table rows, summary, and scrub points", () => {
    const series = buildHorizonMaeSeries(SAMPLE_HORIZONS, "imperial");
    const text = describeHorizonMae(series, "imperial");
    expect(text.columns).toEqual([
      "Horizon",
      "Cirque ML (in)",
      "NWS NBM (in)",
      "Raw NWP (in)",
      "Gain vs Raw",
    ]);
    expect(text.rows).toHaveLength(3);
    expect(text.rows[0]?.[0]).toBe("24h");
    expect(text.summary).toContain("24h to 72h");
    expect(text.summary).toContain("+50.0%");

    const points = buildHorizonMaeScrubPoints(series, "metric");
    expect(points.map((p) => p.label)).toEqual(["24h", "48h", "72h"]);
    expect(points[0]?.readout).toContain("24h:");

    expect(describeHorizonMae([], "metric").rows).toEqual([]);
  });

  it("precomputes historical storm comparison bar entries by storm id", () => {
    const barsMap = buildHistoricalStormBarsMap([
      {
        id: "storm-1",
        rawGfsCm: 50,
        rawEcmwfCm: 75,
        rawHrrrCm: 100,
        cirqueMlCm: 95,
        actualSnotelCm: 98,
      },
    ]);
    const entries = barsMap.get("storm-1");
    expect(entries).toBeDefined();
    expect(entries?.find((e) => e.key === "hrrr")?.pct).toBe(100);
    expect(entries?.find((e) => e.key === "gfs")?.pct).toBe(50);
  });

  it("indexes resort names by slug and computes unchecked unavailable resorts in O(R + U)", () => {
    const resorts = [
      { slug: "alta", name: "Alta Ski Area" },
      { slug: "snowbird", name: "Snowbird" },
      { slug: "jackson-hole", name: "Jackson Hole" },
    ];
    const index = buildResortNameBySlug(resorts);
    expect(index.get("alta")).toBe("Alta Ski Area");
    expect(index.get("missing")).toBeUndefined();

    // Only enabled matching rules flag unavailable resorts.
    expect(
      findUncheckedUnavailableNames(resorts, [
        { isEnabled: false, resortSlug: null },
        { isEnabled: true, resortSlug: "snowbird" },
      ]),
    ).toEqual(["Snowbird"]);

    // Any-resort enabled rule flags all unavailable resorts in a single pass.
    expect(
      findUncheckedUnavailableNames(resorts, [{ isEnabled: true, resortSlug: null }]),
    ).toEqual(["Alta Ski Area", "Snowbird", "Jackson Hole"]);

    expect(findUncheckedUnavailableNames([], [{ isEnabled: true, resortSlug: null }])).toEqual([]);
  });
});
