import { describe, expect, it } from "bun:test";
import {
  TripScoreSchema,
  WindLoadingIndicatorSchema,
  type HourlyPoint,
} from "@cirque/contracts";
import { assessWindLoading, scoreTrip } from "../src/index";

function hour(time: string, overrides: Partial<HourlyPoint> = {}): HourlyPoint {
  return {
    time,
    tempC: -8,
    apparentTempC: -12,
    precipMm: 0,
    snowfallCm: 0,
    snowP10Cm: 0,
    snowP90Cm: 0,
    slr: 10,
    windKph: 10,
    windGustKph: 20,
    windDirDeg: 200,
    freezingLevelM: 2000,
    snowLineM: 1800,
    precipProbPct: 0,
    cloudCoverPct: 0,
    visibilityM: 10000,
    snowQuality: "dry",
    ...overrides,
  };
}

function series(
  startIso: string,
  count: number,
  overrides: (h: number) => Partial<HourlyPoint> = () => ({}),
): HourlyPoint[] {
  const start = Date.parse(`${startIso}:00Z`);
  return Array.from({ length: count }, (_, h) =>
    hour(
      new Date(start + h * 3_600_000).toISOString().slice(0, 16),
      overrides(h),
    ),
  );
}

describe("assessWindLoading", () => {
  it("returns no indicators for calm or dry hours", () => {
    expect(assessWindLoading(series("2026-12-31T00:00", 6))).toEqual([]);
    const dryWindy = series("2026-12-31T00:00", 4, () => ({
      windKph: 60,
      windGustKph: 80,
    }));
    expect(assessWindLoading(dryWindy)).toEqual([]);
  });

  it("summarizes a loading run with totals, peaks and moderate risk", () => {
    const hours = series("2026-12-31T00:00", 6, (h) =>
      h < 3
        ? { snowfallCm: 2, slr: 12, windKph: 40 + h, windGustKph: 55 + h * 5 }
        : {},
    );
    const indicators = assessWindLoading(hours);
    expect(indicators).toHaveLength(1);
    expect(indicators[0]).toEqual({
      startTime: "2026-12-31T00:00",
      endTime: "2026-12-31T02:00",
      durationHours: 3,
      loadingSnowCm: 6,
      peakWindKph: 42,
      peakWindGustKph: 65,
      meanSlr: 12,
      risk: "moderate",
    });
    expect(WindLoadingIndicatorSchema.parse(indicators[0])).toEqual(
      indicators[0],
    );
  });

  it("flags a long, deep, gusty run as high risk and splits on a calm hour", () => {
    const hours = series("2026-12-31T00:00", 10, (h) =>
      h < 4 || h >= 6
        ? { snowfallCm: 3, slr: 11, windKph: 50, windGustKph: 75 }
        : {},
    );
    const indicators = assessWindLoading(hours);
    expect(indicators).toHaveLength(2);
    expect(indicators[0]!.risk).toBe("high");
    expect(indicators[0]!.loadingSnowCm).toBe(12);
    expect(indicators[1]!.durationHours).toBe(4);
    expect(indicators[1]!.risk).toBe("high");
  });

  it("honours a custom wind threshold and drops short runs", () => {
    const hours = series("2026-12-31T00:00", 3, () => ({
      snowfallCm: 2,
      windKph: 30,
      windGustKph: 40,
    }));
    expect(assessWindLoading(hours)).toEqual([]);
    expect(
      assessWindLoading(hours, { windThresholdKph: 25, minDurationHours: 3 }),
    ).toHaveLength(1);
    expect(
      assessWindLoading(hours, { windThresholdKph: 25, minDurationHours: 4 }),
    ).toEqual([]);
  });
});

describe("scoreTrip", () => {
  it("scores a dry series as zero with no window", () => {
    expect(scoreTrip(series("2026-12-31T00:00", 6))).toEqual({
      score: 0,
      windowStartTime: null,
      windowEndTime: null,
      isMultiDay: false,
      totalSnowCm: 0,
      meanSlr: 0,
      snowQualityScore: 0,
      peakWindGustKph: 0,
      avalancheRisk: "low",
    });
  });

  it("scores a deep, light, calm storm above a shallow windy one", () => {
    const deep = series("2026-12-31T00:00", 6, () => ({
      snowfallCm: 5,
      slr: 15,
      windKph: 10,
      windGustKph: 20,
    }));
    const shallow = series("2026-12-31T00:00", 6, () => ({
      snowfallCm: 1,
      slr: 8,
      windKph: 50,
      windGustKph: 80,
    }));
    const deepScore = scoreTrip(deep);
    const shallowScore = scoreTrip(shallow);
    expect(deepScore.score).toBeGreaterThan(shallowScore.score);
    expect(deepScore.totalSnowCm).toBe(30);
    expect(deepScore.meanSlr).toBe(15);
    expect(deepScore.snowQualityScore).toBe(6.6);
    expect(deepScore.avalancheRisk).toBe("low");
    expect(TripScoreSchema.parse(deepScore)).toEqual(deepScore);
    // 30 cm -> 6.0 snowfall points, SLR 15 -> 2.17, no penalties.
    expect(deepScore.score).toBe(8.2);
    // 6 cm -> 1.44, SLR 8 -> 0.27, gust 80 -> -2.2, high loading -> -1.5.
    expect(shallowScore.score).toBe(0);
  });

  it("scopes avalanche risk to the best window, not the whole series", () => {
    // Calm deep window first, then a separate high-risk loading run hours
    // later. The global-max bug would report "high" for the calm window.
    const hours = series("2026-12-31T00:00", 12, (h) =>
      h < 6
        ? { snowfallCm: 5, slr: 15, windKph: 10, windGustKph: 20 }
        : h >= 8
          ? { snowfallCm: 3, slr: 11, windKph: 50, windGustKph: 75 }
          : {},
    );
    const result = scoreTrip(hours);
    expect(result.windowStartTime).toBe("2026-12-31T00:00");
    expect(result.avalancheRisk).toBe("low");
    expect(result.totalSnowCm).toBe(30);
  });

  it("penalizes wind loading in the avalanche risk", () => {
    const loaded = series("2026-12-31T00:00", 4, () => ({
      snowfallCm: 3,
      slr: 11,
      windKph: 50,
      windGustKph: 75,
    }));
    const result = scoreTrip(loaded);
    expect(result.avalancheRisk).toBe("high");
    expect(result.windowStartTime).toBe("2026-12-31T00:00");
    expect(result.totalSnowCm).toBe(12);
  });
});
