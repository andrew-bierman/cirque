import { describe, expect, test } from "bun:test";
import { describeSnowfall } from "../src/lib/chart-text";

/**
 * The table behind a chart is only rendered when somebody opens it. Building the rows
 * before that is wasted work: a seven-day chart has a hundred and sixty-eight rows of
 * formatted numbers, and formatting a number is not free.
 */
function countLocaleCalls<T>(run: () => T): { result: T; calls: number } {
  const original = Number.prototype.toLocaleString;
  let calls = 0;
  Number.prototype.toLocaleString = function (...args: Parameters<typeof original>) {
    calls += 1;
    return original.apply(this, args);
  } as typeof original;
  try {
    return { result: run(), calls };
  } finally {
    Number.prototype.toLocaleString = original;
  }
}

const points = Array.from({ length: 24 }, (_, index) => ({
  label: `H${index}`,
  p10: index / 10,
  p50: index / 5,
  p90: index / 4,
  cumulative: index / 3,
  snowLine: 5000 + index * 10,
}));

const UNITS = { snow: "in", elevation: "ft" };

describe("chart table rows are built only when they are read", () => {
  test("reading the summary does not format a single row", () => {
    const { result, calls } = countLocaleCalls(() => describeSnowfall(points, "24h", UNITS));
    // The summary itself names a few numbers; the rows would add five per point.
    expect(calls).toBeLessThan(10);
    expect(result.summary).toContain("Snowfall over the next 24 hours");
  });

  test("opening the table formats every row exactly once", () => {
    const text = describeSnowfall(points, "24h", UNITS);
    const { result, calls } = countLocaleCalls(() => text.rows);
    expect(result).toHaveLength(points.length);
    // Five numbers per row: expected, low, high, running total, snow line.
    expect(calls).toBe(points.length * 5);
  });

  test("the rows are kept, so a second read formats nothing", () => {
    const text = describeSnowfall(points, "24h", UNITS);
    const first = text.rows;
    const { result, calls } = countLocaleCalls(() => text.rows);
    expect(calls).toBe(0);
    expect(result).toBe(first);
  });

  test("a chart with no hours still answers with an empty table", () => {
    const text = describeSnowfall([], "24h", UNITS);
    expect(text.summary).toBe("No forecast hours to show.");
    expect(text.rows).toEqual([]);
  });
});
