import { describe, expect, test } from "bun:test";
import {
  type CalibrationObservationRecord,
  fitOnlineCalibrationProfile,
} from "../src/calibration";
import { type SnotelTimestampedValue, findNearestSeriesValue } from "../src/snotel";

describe("snotel & calibration hot-path invariants", () => {
  test("findNearestSeriesValue binary search preserves first-match tie-breaking and boundary checks", () => {
    const series: SnotelTimestampedValue[] = [
      { timestampMs: 1000, value: 10 },
      { timestampMs: 1000, value: 11 },
      { timestampMs: 2000, value: 20 },
      { timestampMs: 5000, value: 50 },
    ];

    // Equidistant between 1000 and 2000 -> earlier timestamp wins, and duplicate timestamp picks first entry
    expect(findNearestSeriesValue(series, 1500, 600)).toEqual({ timestampMs: 1000, value: 10 });
    // Strictly closer to 2000 -> 2000 wins
    expect(findNearestSeriesValue(series, 1501, 600)).toEqual({ timestampMs: 2000, value: 20 });
    // Exact match at first duplicate -> picks first entry
    expect(findNearestSeriesValue(series, 1000, 0)).toEqual({ timestampMs: 1000, value: 10 });
    // Outside maxOffsetMs -> null
    expect(findNearestSeriesValue(series, 3500, 1000)).toBeNull();
    // Negative maxOffsetMs or NaN -> null
    expect(findNearestSeriesValue(series, 2000, -1)).toBeNull();
    expect(findNearestSeriesValue(series, Number.NaN, 1000)).toBeNull();
  });

  test("streaming fitOnlineCalibrationProfile computes bias, spread, and model skill across horizons", () => {
    const asOfMs = Date.parse("2026-12-29T12:00:00Z");
    const records: CalibrationObservationRecord[] = [];
    for (let i = 1; i <= 14; i++) {
      const targetWindowEnd = new Date(asOfMs - i * 24 * 3600_000).toISOString();
      records.push({
        resortSlug: "alta",
        horizonHours: 24,
        targetWindowEnd,
        observedSnowCm: 20,
        cirqueP10Cm: 10,
        cirqueP50Cm: 15,
        cirqueP90Cm: 22,
        withinP10P90: i % 2 === 0,
        rawModelErrors: { noaa_nbm: -1.5, noaa_gfs: -8.0 },
        truthSource: "station",
      });
      records.push({
        resortSlug: "alta",
        horizonHours: 48,
        targetWindowEnd,
        observedSnowCm: 25,
        cirqueP10Cm: 18,
        cirqueP50Cm: 24,
        cirqueP90Cm: 30,
        withinP10P90: true,
        rawModelErrors: { noaa_nbm: -2.0, noaa_gfs: -10.0 },
        truthSource: "station",
      });
    }

    const profile = fitOnlineCalibrationProfile(records, {
      asOf: asOfMs,
      resortSlug: "alta",
    });

    expect(profile.horizons.short.active).toBe(true);
    expect(profile.horizons.short.biasMultiplier).toBeGreaterThan(1.0);
    expect(profile.horizons.short.spreadScale).toBeGreaterThan(1.0);
    expect(profile.horizons.short.modelSkillMultipliers.noaa_nbm).toBeGreaterThan(
      profile.horizons.short.modelSkillMultipliers.noaa_gfs!,
    );
    expect(profile.horizons.extended.active).toBe(true);
    expect(profile.horizons.extended.modelSkillMultipliers.noaa_nbm).toBeGreaterThan(1.0);
  });
});
