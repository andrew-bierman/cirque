import { describe, expect, it } from "bun:test";
import {
  type PowderDayCase,
  readGzipJson,
  readServedGlobalWeights,
  readServedWeights,
  runPowderDayCase,
} from "../evals/powder-days/eval";
import { CIRQUE_GLOBAL_MODEL_R2_KEY } from "../src/index";

const run = async (file: string, weights: Awaited<ReturnType<typeof readServedWeights>>) => {
  const cases = await readGzipJson<PowderDayCase[]>(
    new URL(`../evals/powder-days/${file}`, import.meta.url),
  );
  return Promise.all(cases.map((day) => runPowderDayCase(day, weights)));
};

const globalWeights = await readServedGlobalWeights();
const global = await run("global-cases.json.gz", globalWeights);
const us = await run("cases.json.gz", await readServedWeights());
const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);

describe.each([
  ["outside the US", global],
  ["in the US", us],
])("storm days %s", (_, results) => {
  const storms = results.filter((day) => day.hourlyCm >= 15);

  it("has a headline that agrees with its own hourly rows", () => {
    expect(storms.length).toBeGreaterThan(30);
    expect(storms.filter((day) => day.forecastCm < day.hourlyCm * 0.95)).toEqual([]);
  });

  it("has a range that is above zero, neither flat nor boundless", () => {
    const broken = storms.filter(
      ({ p10Cm, forecastCm, p90Cm }) =>
        p10Cm <= 0 || p90Cm - p10Cm < forecastCm * 0.6 || p90Cm > forecastCm * 2.1,
    );
    expect(broken).toEqual([]);
  });
});

describe("storms outside the US", () => {
  it("runs the weights production serves", () => {
    expect(CIRQUE_GLOBAL_MODEL_R2_KEY).toBe(`models/${globalWeights.version}.json`);
  });

  it("forecasts big storms near the measured snow", () => {
    const big = global.filter((day) => day.forecastCm >= 15);
    const ratio = sum(big.map((day) => day.forecastCm)) / sum(big.map((day) => day.observedCm));
    expect(ratio).toBeGreaterThan(0.7);
    expect(ratio).toBeLessThan(1.25);
  });
});
