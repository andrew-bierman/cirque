import { describe, expect, it } from "bun:test";
import type { HourlyPoint } from "@cirque/contracts";
import {
  calibrateSnowRange,
  classifySnowQuality,
  computeApparentTempC,
  computeBandWindKph,
  computeLearnedSlr,
  computeOrographicPrecipMm,
  computePowderScore,
  computeSnowFraction,
  computeSnowLineM,
  computeSummerMetrics,
  computeWetBulbTempC,
  finiteOr,
  roundTo,
} from "../src/physics";

const NaNv = Number.NaN;
const bad = [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY];

describe("physics helpers never leak non-finite values", () => {
  it("finiteOr substitutes only non-finite / non-number values", () => {
    expect(finiteOr(3, 9)).toBe(3);
    expect(finiteOr(0, 9)).toBe(0);
    expect(finiteOr(NaNv, 9)).toBe(9);
    expect(finiteOr(undefined, 9)).toBe(9);
    expect(finiteOr(null, 9)).toBe(9);
    expect(finiteOr(Number.POSITIVE_INFINITY, 9)).toBe(9);
  });

  it("roundTo keeps a finite value finite", () => {
    // Scaling by the rounding factor overflows first; rounding could only make it non-finite
    expect(roundTo(1e308, 1)).toBe(1e308);
    expect(roundTo(-1e308, 2)).toBe(-1e308);
    expect(roundTo(1.2345, 2)).toBe(1.23);
    expect(roundTo(25, 0)).toBe(25);
    expect(roundTo(Number.POSITIVE_INFINITY, 1)).toBe(Number.POSITIVE_INFINITY);
    expect(roundTo(NaNv, 1)).toBeNaN();
  });

  it("apparent temperature falls back for missing wind / humidity", () => {
    expect(Number.isFinite(computeApparentTempC(-5, NaNv, 50))).toBe(true);
    expect(Number.isFinite(computeApparentTempC(20, 10, NaNv))).toBe(true);
    expect(computeApparentTempC(-5, NaNv, 50)).toBe(computeApparentTempC(-5, 0, 50));
    // Finite behavior is unchanged
    expect(computeApparentTempC(-10, 20, 50)).toBeCloseTo(-17.9, 0);
  });

  it("wet-bulb tolerates missing humidity but stays NaN for missing temperature", () => {
    expect(Number.isFinite(computeWetBulbTempC(-5, NaNv))).toBe(true);
    expect(computeWetBulbTempC(NaNv, 50)).toBeNaN();
  });

  it("band wind ignores non-finite inputs", () => {
    for (const v of bad) {
      expect(computeBandWindKph(v, 2000, 3000)).toBe(0);
      expect(Number.isFinite(computeBandWindKph(20, 2000, v))).toBe(true);
      expect(Number.isFinite(computeBandWindKph(20, 2000, 3000, v, 10))).toBe(true);
    }
    expect(computeBandWindKph(20, 2000, 3000, NaNv, 10)).toBe(computeBandWindKph(20, 2000, 3000));
  });

  it("orographic precip returns 0 for non-finite precip and neutral factor for bad elevation", () => {
    for (const v of bad) {
      expect(computeOrographicPrecipMm(v, 2000, 3000)).toBe(0);
      expect(computeOrographicPrecipMm(2, 2000, v)).toBe(2);
    }
  });

  it("snow line and snow fraction stay finite", () => {
    expect(Number.isFinite(computeSnowLineM(2500, -3, NaNv, 3000))).toBe(true);
    expect(Number.isFinite(computeSnowLineM(NaNv, -3, 80, 3000))).toBe(true);
    expect(computeSnowLineM(2500, NaNv, 80, 3000)).toBe(2500);
    expect(computeSnowLineM(NaNv, NaNv, 80, 3000)).toBe(0);
    expect(computeSnowFraction(NaNv)).toBe(0);
  });

  it("learned SLR is finite or zero with bad inputs", () => {
    const base = { tempC: -8, windKph: 10, rhPct: 85, elevationM: 3000, precipMm: 2, snowFraction: 1 };
    for (const key of ["windKph", "rhPct", "elevationM", "precipMm"] as const) {
      expect(Number.isFinite(computeLearnedSlr({ ...base, [key]: NaNv }))).toBe(true);
    }
    expect(computeLearnedSlr({ ...base, snowFraction: NaNv })).toBe(0);
    expect(computeLearnedSlr({ ...base, tempC: NaNv })).toBe(0);
    expect(computeLearnedSlr(base)).toBeGreaterThan(4);
  });

  it("powder score is finite and bounded", () => {
    const base = {
      snow24hCm: 20,
      snowOvernightCm: 8,
      slr: 14,
      windKph: 10,
      tempC: -8,
      snowQuality: "dry_powder" as const,
    };
    const good = computePowderScore(base);
    expect(good).toBeGreaterThan(5);
    for (const key of ["snow24hCm", "snowOvernightCm", "slr", "windKph"] as const) {
      const s = computePowderScore({ ...base, [key]: NaNv });
      expect(Number.isFinite(s)).toBe(true);
      expect(s).toBeGreaterThanOrEqual(0);
      expect(s).toBeLessThanOrEqual(10);
    }
    expect(computePowderScore({ ...base, snow24hCm: NaNv })).toBe(0);
  });

  it("snow range collapses to zeros for non-finite medians and ignores bad spread/horizon", () => {
    for (const v of bad) {
      expect(calibrateSnowRange(v, 1, 24)).toEqual({ p10Cm: 0, p50Cm: 0, p90Cm: 0 });
    }
    const r = calibrateSnowRange(5, NaNv, NaNv);
    expect(r.p10Cm).toBeLessThan(5);
    expect(r.p90Cm).toBeGreaterThan(5);
    expect(Number.isFinite(r.p10Cm) && Number.isFinite(r.p90Cm)).toBe(true);
    expect(calibrateSnowRange(5, -3, 24).p10Cm).toBeLessThanOrEqual(5);
  });

  it("snow quality classification is still deterministic for finite input", () => {
    expect(
      classifySnowQuality({ tempC: -10, windKph: 5, slr: 15, snowCm: 5, precipMm: 3, snowFraction: 1 }),
    ).toBe("blower");
  });

  it("summer metrics ignore non-finite hourly samples", () => {
    const pt = (hour: number, over: Partial<HourlyPoint> = {}): HourlyPoint =>
      ({
        time: `2026-07-01T${String(hour).padStart(2, "0")}:00`,
        tempC: 12,
        precipMm: 0,
        snowfallCm: 0,
        windGustKph: 15,
        precipProbPct: 10,
        cloudCoverPct: 20,
        ...over,
      }) as HourlyPoint;
    const clean = computeSummerMetrics([pt(10), pt(13), pt(15)]);
    const dirty = computeSummerMetrics([
      pt(10, { precipMm: NaNv, tempC: NaNv }),
      pt(13, { windGustKph: Number.POSITIVE_INFINITY, snowfallCm: NaNv }),
      pt(15, { precipProbPct: NaNv, cloudCoverPct: NaNv }),
    ]);
    expect(Number.isFinite(dirty.trailScore)).toBe(true);
    expect(Number.isFinite(dirty.precip24hMm)).toBe(true);
    expect(Number.isFinite(dirty.peakGust24hKph)).toBe(true);
    expect(dirty.precip24hMm).toBe(0);
    expect(dirty.trailScore).toBeGreaterThan(0);
    expect(clean.trailScore).toBe(10);
  });
});
