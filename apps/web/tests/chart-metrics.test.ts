import { describe, expect, it } from "bun:test";
import type { DailySummary, ForecastResponse, HourlyPoint } from "@cirque/contracts";
import {
  buildAtmosphericSeries,
  buildDensitySeries,
  buildElevationBandSeries,
  buildSnowfallSeries,
  roundMetric,
} from "../src/lib/chart-metrics";

function makeHour(overrides: Partial<HourlyPoint> & { time: string }): HourlyPoint {
  return {
    tempC: -5,
    apparentTempC: -11,
    precipMm: 1.5,
    snowfallCm: 2.0,
    snowP10Cm: 1.0,
    snowP90Cm: 3.5,
    slr: 13.5,
    windKph: 22,
    windGustKph: 38,
    windDirDeg: 280,
    freezingLevelM: 2200,
    snowLineM: 2050,
    precipProbPct: 75,
    cloudCoverPct: 85,
    visibilityM: 1200,
    snowQuality: "dry_powder",
    ...overrides,
  };
}

describe("chart-metrics single-pass series builders", () => {
  it("computes single-pass atmospheric stats, domains, wind-hold hours, and snow-line crossings", () => {
    const empty = buildAtmosphericSeries([], 2900, "America/Denver", "metric");
    expect(empty.data).toEqual([]);
    expect(empty.tempDomain).toEqual([-4, 4]);
    expect(empty.windDomain).toEqual([0, 62]);
    expect(empty.stats.windHoldHours).toBe(0);
    expect(empty.stats.snowLineCrossesBand).toBe(false);

    const hours = [
      makeHour({
        time: "2026-12-29T08:00",
        tempC: -10,
        apparentTempC: -18,
        windKph: 35,
        windGustKph: 62,
        freezingLevelM: 2400,
        snowLineM: 2200,
      }),
      makeHour({
        time: "2026-12-29T09:00",
        tempC: 2,
        apparentTempC: -3,
        windKph: 42,
        windGustKph: 70,
        freezingLevelM: 3200,
        snowLineM: 3050,
      }),
    ];

    const metric = buildAtmosphericSeries(hours, 2800, "America/Denver", "metric");
    expect(metric.data).toHaveLength(2);
    expect(metric.stats.minTempC).toBe(-10);
    expect(metric.stats.maxTempC).toBe(2);
    expect(metric.stats.peakGustKph).toBe(70);
    expect(metric.stats.windHoldHours).toBe(2);
    expect(metric.stats.snowLineCrossesBand).toBe(true);
    expect(metric.tempDomain).toEqual([-22, 6]);
    expect(metric.windDomain).toEqual([0, 75]);

    const imperial = buildAtmosphericSeries(hours, 2800, "America/Denver", "imperial");
    expect(imperial.tempDomain[0]).toBeLessThanOrEqual(Math.floor(-0.4 - 4));
    expect(imperial.tempDomain[1]).toBeGreaterThanOrEqual(Math.ceil(35.6 + 4));
    expect(imperial.windDomain[1]).toBeGreaterThanOrEqual(41);
  });

  it("computes snowfall series cumulative total and peak period across hourly and daily modes", () => {
    const hours = [
      makeHour({ time: "2026-12-29T08:00", snowfallCm: 1.0, snowP10Cm: 0.5, snowP90Cm: 2.0 }),
      makeHour({ time: "2026-12-29T09:00", snowfallCm: 4.5, snowP10Cm: 2.5, snowP90Cm: 7.0 }),
      makeHour({ time: "2026-12-29T10:00", snowfallCm: 2.0, snowP10Cm: 1.0, snowP90Cm: 3.0 }),
    ];

    const hourlyMetric = buildSnowfallSeries(hours, [], "24h", "America/Denver", "metric");
    expect(hourlyMetric.data).toHaveLength(3);
    expect(hourlyMetric.totalCumulative).toBe(7.5);
    expect(hourlyMetric.peakPoint?.p50).toBe(4.5);
    expect(hourlyMetric.data[1]?.spread).toBe(4.5);

    const daily: DailySummary[] = [
      {
        date: "2026-12-29",
        dayName: "Tue",
        snow: { p10Cm: 5, p50Cm: 10, p90Cm: 16 },
        overnightSnowCm: 4,
        daytimeSnowCm: 6,
        precipMm: 9,
        tempMinC: -10,
        tempMaxC: -4,
        windMaxKph: 30,
        gustMaxKph: 48,
        avgSlr: 12,
        snowLineMinM: 2000,
        snowLineMaxM: 2400,
        snowQuality: "dry_powder",
        confidencePct: 82,
        powderScore: 7.8,
        summary: "Powder day",
      },
      {
        date: "2026-12-30",
        dayName: "Wed",
        snow: { p10Cm: 12, p50Cm: 25.4, p90Cm: 38 },
        overnightSnowCm: 15,
        daytimeSnowCm: 10.4,
        precipMm: 20,
        tempMinC: -12,
        tempMaxC: -6,
        windMaxKph: 35,
        gustMaxKph: 55,
        avgSlr: 14,
        snowLineMinM: 1800,
        snowLineMaxM: 2000,
        snowQuality: "blower",
        confidencePct: 78,
        powderScore: 9.4,
        summary: "Deep storm",
      },
    ];

    const dailyImperial = buildSnowfallSeries([], daily, "daily", "America/Denver", "imperial");
    expect(dailyImperial.data).toHaveLength(2);
    expect(dailyImperial.peakPoint?.label).toBe("Wed");
    expect(dailyImperial.peakPoint?.p50).toBe(10);
    expect(dailyImperial.totalCumulative).toBe(roundMetric(35.4 / 2.54, 2));
  });

  it("computes elevation band gradient and density SLR domain in single passes", () => {
    const makeBand = (
      band: "base" | "mid" | "summit",
      elevationM: number,
      snow7d: number,
    ): ForecastResponse["bands"]["base"] => ({
      band,
      elevationM,
      elevationFt: Math.round(elevationM * 3.28084),
      snowOvernightCm: 2,
      snow24h: { p10Cm: 2, p50Cm: 5, p90Cm: 8 },
      snow48h: { p10Cm: 4, p50Cm: 10, p90Cm: 15 },
      snow7d: { p10Cm: snow7d * 0.7, p50Cm: snow7d, p90Cm: snow7d * 1.3 },
      currentTempC: -5,
      currentWindKph: 20,
      avgSlr24h: 12,
      snowQuality: "dry_powder",
      powderScore: 7,
      hourly: [],
      daily: [],
    });

    const bands = {
      base: makeBand("base", 2500, 20),
      mid: makeBand("mid", 2900, 32),
      summit: makeBand("summit", 3350, 44),
    };
    const { bandData, summit7dBonusCm } = buildElevationBandSeries(bands, "metric");
    expect(bandData.map((b) => b.bandKey)).toEqual(["base", "mid", "summit"]);
    expect(summit7dBonusCm).toBe(24);

    const density = buildDensitySeries(
      [
        makeHour({ time: "2026-12-29T08:00", precipMm: 2.5, slr: 0 }),
        makeHour({ time: "2026-12-29T09:00", precipMm: 3.5, slr: 21.4 }),
      ],
      "America/Denver",
      "metric",
    );
    expect(density.totalSweMm).toBe(6);
    expect(density.densityData[0]?.slr).toBeNull();
    expect(density.densityData[1]?.slr).toBe(21.4);
    expect(density.slrDomainMax).toBe(24);
  });
});
