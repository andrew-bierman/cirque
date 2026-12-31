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

  it("reaches the physics total in a big storm and keeps the range's proportions", () => {
    expect(liftStormSnowRange(ml, 28)).toEqual({ p10Cm: 10, p50Cm: 28, p90Cm: 56 });
  });

  it("leaves small snowfalls and higher trained forecasts alone", () => {
    const small = { p10Cm: 1, p50Cm: 3, p90Cm: 8 };
    expect(liftStormSnowRange(small, 5)).toEqual(small);
    expect(liftStormSnowRange(ml, 10)).toEqual(ml);
  });
});
