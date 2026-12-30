import { describe, expect, test } from "bun:test";
import { runWalkForwardCalibrationBacktest } from "../src/backtest";
import type { CalibrationObservationRecord } from "../src/calibration";

describe("runWalkForwardCalibrationBacktest sliding-window optimization", () => {
  test("preserves strict causality, pooled fallback, and maxAgeDays expiration across multi-resort runs", () => {
    const startMs = Date.parse("2026-11-01T00:00:00Z");
    const records: CalibrationObservationRecord[] = [];
    const resorts = ["alta", "snowbird", "brighton", "solitude"];

    for (let day = 0; day < 40; day++) {
      const issuedMs = startMs + day * 24 * 3600_000;
      const issuedAt = new Date(issuedMs).toISOString();
      for (const resortSlug of resorts) {
        for (const horizonHours of [24, 48]) {
          const targetWindowEnd = new Date(issuedMs + horizonHours * 3600_000).toISOString();
          records.push({
            resortSlug,
            horizonHours,
            issuedAt,
            targetWindowEnd,
            observedSnowCm: 18 + (day % 6),
            cirqueP10Cm: 8,
            cirqueP50Cm: 12,
            cirqueP90Cm: 17,
            withinP10P90: false,
            rawModelErrors: { noaa_nbm: -2.0, noaa_gfs: -9.5 },
            truthSource: "station",
          });
        }
      }
    }

    const result = runWalkForwardCalibrationBacktest(records, {
      maxAgeDays: 20,
      allowPooledFallback: true,
    });

    expect(result.evaluatedCount).toBe(records.length);
    expect(result.calibratedWindowCount).toBeGreaterThan(0);
    expect(result.comparison).not.toBeNull();
    expect(result.comparison!.deltaCrpsCm).toBeLessThan(0);
    expect(result.ensembleWeighting).not.toBeNull();
    expect(result.ensembleWeighting!.deltaMaeCm).toBeLessThan(0);
  });

  test("handles corrupted issuedAt > targetWindowEnd without leaking future rows", () => {
    const records: CalibrationObservationRecord[] = [
      {
        resortSlug: "alta",
        horizonHours: 24,
        issuedAt: "2026-12-05T00:00:00Z",
        targetWindowEnd: "2026-12-02T00:00:00Z",
        observedSnowCm: 20,
        cirqueP10Cm: 10,
        cirqueP50Cm: 15,
        cirqueP90Cm: 22,
        withinP10P90: true,
        rawModelErrors: { noaa_nbm: -1, noaa_gfs: -4 },
        truthSource: "station",
      },
      {
        resortSlug: "alta",
        horizonHours: 24,
        issuedAt: "2026-12-03T00:00:00Z",
        targetWindowEnd: "2026-12-04T00:00:00Z",
        observedSnowCm: 18,
        cirqueP10Cm: 10,
        cirqueP50Cm: 15,
        cirqueP90Cm: 22,
        withinP10P90: true,
        rawModelErrors: { noaa_nbm: -1, noaa_gfs: -4 },
        truthSource: "station",
      },
    ];

    const result = runWalkForwardCalibrationBacktest(records);
    expect(result.evaluatedCount).toBe(2);
    expect(result.baseline.integrityIssues.length).toBeGreaterThan(0);
  });
});
