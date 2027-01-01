import { describe, expect, test } from "bun:test";
import { usesTrainedSnowLayer } from "../src/forecast";
import { widenSnowRangeToMeasuredScatter } from "../src/physics";

describe("snow range is as wide as measured snowfall scatters", () => {
  test("a small total keeps a zero low end and gains a high end", () => {
    const r = widenSnowRangeToMeasuredScatter({ p10Cm: 1.6, p50Cm: 2, p90Cm: 2.5 });
    expect(r).toEqual({ p10Cm: 0, p50Cm: 2, p90Cm: 5.4 });
  });

  test("a storm total keeps a low end above zero", () => {
    const r = widenSnowRangeToMeasuredScatter({ p10Cm: 20, p50Cm: 25, p90Cm: 31 });
    expect(r).toEqual({ p10Cm: 7.5, p50Cm: 25, p90Cm: 37 });
  });

  test("the low share grows from 4 cm to 16 cm", () => {
    expect(
      widenSnowRangeToMeasuredScatter({ p10Cm: 9, p50Cm: 10, p90Cm: 11 }).p10Cm,
    ).toBe(1.5);
  });

  test("a range that is already wider is left alone", () => {
    const wide = { p10Cm: 0, p50Cm: 10, p90Cm: 40 };
    expect(widenSnowRangeToMeasuredScatter(wide)).toEqual(wide);
  });

  test("no snow stays no snow", () => {
    const none = { p10Cm: 0, p50Cm: 0, p90Cm: 0 };
    expect(widenSnowRangeToMeasuredScatter(none)).toEqual(none);
  });

  test("the middle never moves and the ends stay ordered", () => {
    for (let m = 0.1; m < 120; m += 0.7) {
      const r = widenSnowRangeToMeasuredScatter({ p10Cm: m, p50Cm: m, p90Cm: m });
      expect(r.p50Cm).toBe(m);
      expect(r.p10Cm).toBeLessThanOrEqual(m);
      expect(r.p90Cm).toBeGreaterThan(m);
    }
  });

  test("non-finite ends are replaced, not passed through", () => {
    const r = widenSnowRangeToMeasuredScatter({ p10Cm: NaN, p50Cm: 9, p90Cm: NaN });
    expect(r).toEqual({ p10Cm: 1.1, p50Cm: 9, p90Cm: 16.2 });
  });
});

describe("trained snowfall layer", () => {
  test("is off for US resorts and on elsewhere", () => {
    expect(usesTrainedSnowLayer("US")).toBe(false);
    expect(usesTrainedSnowLayer(" us ")).toBe(false);
    expect(usesTrainedSnowLayer("CH")).toBe(true);
    expect(usesTrainedSnowLayer("")).toBe(true);
  });
});
