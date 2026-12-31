import { describe, expect, it } from "bun:test";
import { StormWindowSchema, type HourlyPoint } from "@cirque/contracts";
import {
  bestStormWindow,
  deriveSlr,
  effectiveSlr,
  findStormWindows,
  scoreSnowQuality,
} from "../src/index";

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

/** Consecutive hourly points starting at `startIso`, with per-hour overrides. */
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

describe("findStormWindows", () => {
  it("returns no windows for a dry series", () => {
    expect(findStormWindows(series("2026-12-31T00:00", 24))).toEqual([]);
    expect(bestStormWindow(series("2026-12-31T00:00", 24))).toBeNull();
  });

  it("rejects a burst shorter than the minimum duration", () => {
    const hours = series("2026-12-31T00:00", 6, (h) =>
      h < 2 ? { snowfallCm: 4, slr: 12 } : {},
    );
    expect(findStormWindows(hours)).toEqual([]);
  });

  it("rejects a long but shallow run below the minimum total", () => {
    const hours = series("2026-12-31T00:00", 6, () => ({
      snowfallCm: 0.5,
      slr: 9,
    }));
    expect(findStormWindows(hours)).toEqual([]);
  });

  it("summarizes one window with totals, peak, mean SLR and peak wind", () => {
    const hours = series("2026-12-31T00:00", 8, (h) =>
      h < 6
        ? {
            snowfallCm: [1, 2, 3, 2, 1, 1][h]!,
            slr: [10, 12, 14, 12, 10, 8][h]!,
            windKph: 20 + h,
            windGustKph: 30 + h * 2,
          }
        : {},
    );
    const windows = findStormWindows(hours);
    expect(windows).toHaveLength(1);
    expect(windows[0]).toEqual({
      startTime: "2026-12-31T00:00",
      endTime: "2026-12-31T05:00",
      durationHours: 6,
      dayCount: 1,
      isMultiDay: false,
      totalSnowCm: 10,
      peakHourlySnowCm: 3,
      meanSlr: 11.0,
      peakWindKph: 25,
      peakWindGustKph: 40,
    });
    expect(StormWindowSchema.parse(windows[0])).toEqual(windows[0]);
  });

  it("splits windows on a single dry hour and keeps input order", () => {
    const hours = series("2026-12-31T00:00", 12, (h) =>
      h < 3 || h >= 6 ? { snowfallCm: 2, slr: 11 } : {},
    );
    // h=0,1,2 snow; h=3 dry; h=4,5 snow (too short); h=6..11 snow.
    const windows = findStormWindows(hours);
    expect(windows.map((w) => w.startTime)).toEqual([
      "2026-12-31T00:00",
      "2026-12-31T06:00",
    ]);
    expect(windows[0]!.durationHours).toBe(3);
    expect(windows[1]!.durationHours).toBe(6);
  });

  it("flags a window spanning midnight as multi-day", () => {
    const hours = series("2026-12-31T22:00", 6, () => ({
      snowfallCm: 2,
      slr: 13,
    }));
    const [window] = findStormWindows(hours);
    expect(window!.dayCount).toBe(2);
    expect(window!.isMultiDay).toBe(true);
    expect(window!.durationHours).toBe(6);
    expect(window!.totalSnowCm).toBe(12);
    expect(window!.meanSlr).toBe(13);
  });

  it("bestStormWindow picks the deepest window, earliest on a tie", () => {
    const hours = series("2026-12-31T00:00", 12, (h) =>
      h < 3
        ? { snowfallCm: 2, slr: 10 }
        : h >= 6
          ? { snowfallCm: 3, slr: 10 }
          : {},
    );
    expect(bestStormWindow(hours)?.startTime).toBe("2026-12-31T06:00");
    const tied = series("2026-12-31T00:00", 12, (h) =>
      h < 3 || (h >= 6 && h < 9) ? { snowfallCm: 2, slr: 10 } : {},
    );
    expect(bestStormWindow(tied)?.startTime).toBe("2026-12-31T00:00");
  });

  it("bestStormWindow compares unrounded totals, not the rounded display value", () => {
    // First window totals 10.03 cm, second 10.04 cm: both round to 10.0, so
    // comparing rounded totals would keep the earliest (shallower) window.
    const hours = series("2026-12-31T00:00", 12, (h) =>
      h < 3
        ? { snowfallCm: h === 2 ? 3.35 : 3.34, slr: 10 }
        : h >= 6 && h < 9
          ? { snowfallCm: h === 8 ? 3.34 : 3.35, slr: 10 }
          : {},
    );
    expect(bestStormWindow(hours)?.startTime).toBe("2026-12-31T06:00");
  });

  it("derives SLR from snowfall and liquid precipitation", () => {
    expect(deriveSlr(2, 1)).toBe(20);
    expect(deriveSlr(1, 0.5)).toBe(20);
    expect(deriveSlr(0, 1)).toBe(0);
    expect(deriveSlr(2, 0)).toBe(0);
    expect(deriveSlr(Number.NaN, 1)).toBe(0);
    expect(deriveSlr(2, Number.NaN)).toBe(0);
  });

  it("prefers the snowfall/precip SLR over a stale precomputed slr", () => {
    const hours = series("2026-12-31T00:00", 3, () => ({
      snowfallCm: 2,
      precipMm: 1,
      slr: 99,
    }));
    const [window] = findStormWindows(hours);
    expect(window!.meanSlr).toBe(20);
    expect(effectiveSlr(hours[0]!)).toBe(20);
  });

  it("scores light, cold, calm snow highest and rain-only hours low", () => {
    const powder = hour("2026-12-31T00:00", {
      slr: 15,
      tempC: -8,
      windKph: 10,
    });
    const rain = hour("2026-12-31T01:00", {
      slr: 6,
      tempC: -1,
      windKph: 10,
      precipMm: 1,
    });
    const windy = hour("2026-12-31T02:00", { slr: 15, tempC: -8, windKph: 60 });
    expect(scoreSnowQuality(powder)).toBe(6.6);
    expect(scoreSnowQuality(rain)).toBe(0);
    expect(scoreSnowQuality(windy)).toBeLessThan(scoreSnowQuality(powder));
  });

  it("honours custom thresholds", () => {
    const hours = series("2026-12-31T00:00", 4, () => ({
      snowfallCm: 1,
      slr: 10,
    }));
    expect(findStormWindows(hours)).toEqual([]);
    expect(
      findStormWindows(hours, {
        minDurationHours: 4,
        minTotalSnowCm: 4,
        minSnowfallCmPerHour: 1,
      }),
    ).toHaveLength(1);
    expect(findStormWindows(hours, { minSnowfallCmPerHour: 1.1 })).toEqual([]);
  });

  it("compares the unrounded total against the minimum", () => {
    // 3 x 1.65 cm = 4.95 cm: rounds to 5.0 but is below the 5 cm minimum.
    const justUnder = series("2026-12-31T00:00", 3, () => ({
      snowfallCm: 1.65,
      slr: 10,
    }));
    expect(findStormWindows(justUnder)).toEqual([]);
    const justOver = series("2026-12-31T00:00", 3, () => ({
      snowfallCm: 1.67,
      slr: 10,
    }));
    expect(findStormWindows(justOver)).toHaveLength(1);
  });

  it("treats non-finite snowfall as dry", () => {
    const hours = series("2026-12-31T00:00", 4, () => ({
      snowfallCm: Number.NaN,
      slr: 10,
    }));
    expect(findStormWindows(hours)).toEqual([]);
  });
});
