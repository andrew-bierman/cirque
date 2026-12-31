import { describe, expect, it } from "bun:test";
import {
  type PowderDayCase,
  checkPowderDays,
  readGzipJson,
  readServedWeights,
  runPowderDayCase,
  summarizePowderDays,
} from "../evals/powder-days/eval";
import { CIRQUE_CONUS_MODEL_R2_KEY, liftStormSnowRange } from "../src/index";

const cases = await readGzipJson<PowderDayCase[]>(
  new URL("../evals/powder-days/cases.json.gz", import.meta.url),
);
const weights = await readServedWeights();
const results = await Promise.all(cases.map((day) => runPowderDayCase(day, weights)));

describe("backtest against hand-measured powder days", () => {
  it("runs the weights production serves", () => {
    expect(CIRQUE_CONUS_MODEL_R2_KEY).toBe(`models/${weights.version}.json`);
  });

  it("forecasts and scores real storms close to what fell", () => {
    const report = summarizePowderDays(results);
    expect(report.observedBig.days).toBeGreaterThan(100);
    expect(new Set(results.map((result) => result.resort)).size).toBeGreaterThanOrEqual(6);
    expect(checkPowderDays(report)).toEqual([]);
  });

  it("does not invent snow on dry days", () => {
    const { dry } = summarizePowderDays(results);
    expect(dry.days).toBeGreaterThan(50);
    expect(dry.forecastCm).toBeLessThan(1);
    expect(dry.maxScore).toBeLessThan(4);
  });
});

describe("liftStormSnowRange", () => {
  const ml = { p10Cm: 5, p50Cm: 14, p90Cm: 28 };
  const physics = (p50Cm: number) => ({ p10Cm: p50Cm * 0.7, p50Cm, p90Cm: p50Cm * 1.4 });

  it("reaches the physics total in a big storm, within the range limits", () => {
    expect(liftStormSnowRange(ml, physics(28))).toEqual({ p10Cm: 14, p50Cm: 28, p90Cm: 50.4 });
  });

  it("leaves small snowfalls alone and never lowers the middle", () => {
    const small = { p10Cm: 1, p50Cm: 3, p90Cm: 8 };
    expect(liftStormSnowRange(small, physics(5))).toEqual(small);
    expect(liftStormSnowRange(ml, physics(10)).p50Cm).toBe(14);
  });

  // Production ranges from 2026-12-31: Mammoth base read 0 to 143 cm, Jackson Hole summit 13.2 to 14.
  it("repairs a trained range that starts at zero or has no width", () => {
    const zeroLow = liftStormSnowRange({ p10Cm: 0, p50Cm: 15, p90Cm: 36 }, physics(60));
    expect(zeroLow).toEqual({ p10Cm: 30, p50Cm: 60, p90Cm: 108 });
    const flat = liftStormSnowRange({ p10Cm: 13.2, p50Cm: 13.8, p90Cm: 14 }, physics(20));
    expect(flat.p10Cm).toBe(10);
    expect(flat.p90Cm).toBe(36);
  });
});
