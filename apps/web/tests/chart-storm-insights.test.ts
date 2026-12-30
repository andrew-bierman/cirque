import { describe, expect, it } from "bun:test";
import type { ForecastResponse, HourlyPoint } from "@cirque/contracts";
import {
  buildAtmosphericSeries,
  buildDensitySeries,
  buildElevationBandSeries,
  buildSnowfallSeries,
  describeSnowLineStatus,
} from "../src/lib/chart-metrics";

function makeHour(overrides: Partial<HourlyPoint> & { time: string }): HourlyPoint {
  return {
    tempC: -6,
    apparentTempC: -12,
    precipMm: 1.0,
    snowfallCm: 1.5,
    snowP10Cm: 0.8,
    snowP90Cm: 2.5,
    slr: 14.0,
    windKph: 20,
    windGustKph: 36,
    windDirDeg: 270,
    freezingLevelM: 2100,
    snowLineM: 1950,
    precipProbPct: 70,
    cloudCoverPct: 80,
    visibilityM: 1500,
    snowQuality: "dry_powder",
    ...overrides,
  };
}

describe("Wave 15 chart storm insights", () => {
  it("tracks coldest wind chill, peak gust label, and sub-freezing persistence in buildAtmosphericSeries", () => {
    const empty = buildAtmosphericSeries([], 2900, "America/Denver", "metric");
    expect(empty.stats.coldestLabel).toBeNull();
    expect(empty.stats.peakGustLabel).toBeNull();
    expect(empty.stats.freezingHours).toBe(0);

    const hours = [
      makeHour({ time: "2026-12-29T08:00", tempC: -8, apparentTempC: -21, windGustKph: 45 }),
      makeHour({ time: "2026-12-29T09:00", tempC: 0, apparentTempC: -5, windGustKph: 74 }),
      makeHour({ time: "2026-12-29T10:00", tempC: 3, apparentTempC: 1, windGustKph: 50 }),
    ];

    const res = buildAtmosphericSeries(hours, 2800, "America/Denver", "metric");
    expect(res.stats.minApparentTempC).toBe(-21);
    expect(res.stats.coldestLabel).toBe(res.data[0]?.label);
    expect(res.stats.peakGustKph).toBe(74);
    expect(res.stats.peakGustLabel).toBe(res.data[1]?.label);
    expect(res.stats.freezingHours).toBe(2);
  });

  it("tracks measurable periods and snow-line status relative to selected band elevation", () => {
    const hours = [
      makeHour({ time: "2026-12-29T08:00", snowfallCm: 0, snowLineM: 2200 }),
      makeHour({ time: "2026-12-29T09:00", snowfallCm: 3.2, snowLineM: 2600 }),
      makeHour({ time: "2026-12-29T10:00", snowfallCm: 1.4, snowLineM: 3100 }),
    ];

    const res = buildSnowfallSeries(hours, [], "24h", "America/Denver", "metric");
    expect(res.measurablePeriods).toBe(2);
    expect(res.minSnowLine).toBe(2200);
    expect(res.maxSnowLine).toBe(3100);

    expect(describeSnowLineStatus(null, null, 2800)).toBe("none");
    expect(describeSnowLineStatus(2000, 2600, 2800)).toBe("below");
    expect(describeSnowLineStatus(2200, 3100, 2800)).toBe("crosses");
    expect(describeSnowLineStatus(2900, 3200, 2800)).toBe("above");
  });

  it("computes summit 24h bonus, 7d orographic multiplier, and weighted SLR crystal quality tiers", () => {
    const makeBand = (
      band: "base" | "mid" | "summit",
      elevationM: number,
      snow24h: number,
      snow7d: number,
    ): ForecastResponse["bands"]["base"] => ({
      band,
      elevationM,
      elevationFt: Math.round(elevationM * 3.28084),
      snowOvernightCm: 1,
      snow24h: { p10Cm: snow24h * 0.6, p50Cm: snow24h, p90Cm: snow24h * 1.4 },
      snow48h: { p10Cm: snow24h, p50Cm: snow24h * 1.5, p90Cm: snow24h * 2 },
      snow7d: { p10Cm: snow7d * 0.7, p50Cm: snow7d, p90Cm: snow7d * 1.3 },
      currentTempC: -5,
      currentWindKph: 18,
      avgSlr24h: 13,
      snowQuality: "dry_powder",
      powderScore: 8,
      hourly: [],
      daily: [],
    });

    const bands = {
      base: makeBand("base", 2400, 6, 20),
      mid: makeBand("mid", 2800, 12, 34),
      summit: makeBand("summit", 3300, 18, 46),
    };
    const bandRes = buildElevationBandSeries(bands, "metric");
    expect(bandRes.summit24hBonusCm).toBe(12);
    expect(bandRes.summit7dBonusCm).toBe(26);
    expect(bandRes.orographicRatio7d).toBe(2.3);

    const blower = buildDensitySeries(
      [
        makeHour({ time: "2026-12-29T08:00", precipMm: 1.0, snowfallCm: 2.0, slr: 17.5 }),
        makeHour({ time: "2026-12-29T09:00", precipMm: 4.2, snowfallCm: 6.0, slr: 16.0 }),
      ],
      "America/Denver",
      "metric",
    );
    expect(blower.densityTier).toBe("Blower");
    expect(blower.peakSlr).toBe(17.5);
    expect(blower.peakSlrLabel).toBe(blower.densityData[0]?.label);
    expect(blower.wettestHourMm).toBe(4.2);
    expect(blower.wettestHourLabel).toBe(blower.densityData[1]?.label);

    const dense = buildDensitySeries(
      [makeHour({ time: "2026-12-29T08:00", precipMm: 5.0, snowfallCm: 3.5, slr: 7.2 })],
      "America/Denver",
      "metric",
    );
    expect(dense.densityTier).toBe("Dense");

    const dry = buildDensitySeries(
      [makeHour({ time: "2026-12-29T08:00", precipMm: 0, snowfallCm: 0, slr: 0 })],
      "America/Denver",
      "metric",
    );
    expect(dry.densityTier).toBeNull();
    expect(dry.peakSlr).toBeNull();
    expect(dry.wettestHourLabel).toBeNull();
  });
});
