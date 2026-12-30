import { describe, expect, test } from "bun:test";
import {
  DASHBOARD_STORM_THRESHOLD_CM,
  countActiveStormResorts,
  filterDashboardResorts,
  hasActiveDashboardFilters,
} from "../src/lib/dashboard-utils";
import { getFixtureCompare } from "../src/lib/fixtures";
import {
  buildStormComparisonBars,
  extractStormTypes,
  filterHistoricalStorms,
} from "../src/lib/storm-replay-utils";

describe("dashboard-utils filtering", () => {
  const items = getFixtureCompare();

  test("hasActiveDashboardFilters detects query, continent, and storm toggle state", () => {
    expect(hasActiveDashboardFilters({ query: "   ", continent: "all", stormsOnly: false })).toBe(
      false,
    );
    expect(hasActiveDashboardFilters({ query: "alta", continent: "all", stormsOnly: false })).toBe(
      true,
    );
    expect(hasActiveDashboardFilters({ query: "", continent: "japan", stormsOnly: false })).toBe(
      true,
    );
    expect(hasActiveDashboardFilters({ query: "", continent: "all", stormsOnly: true })).toBe(true);
  });

  test("filterDashboardResorts filters by query, continent, and active storm threshold", () => {
    const allCopy = filterDashboardResorts(items, {
      query: "",
      continent: "all",
      stormsOnly: false,
    });
    expect(allCopy).toHaveLength(items.length);

    const japanOnly = filterDashboardResorts(items, {
      query: "",
      continent: "japan",
      stormsOnly: false,
    });
    expect(japanOnly.length).toBeGreaterThan(0);
    expect(japanOnly.every((item) => item.country === "JP")).toBe(true);

    const queryMatch = filterDashboardResorts(items, {
      query: "alta",
      continent: "all",
      stormsOnly: false,
    });
    expect(queryMatch.some((item) => item.slug === "alta")).toBe(true);

    const stormsOnly = filterDashboardResorts(items, {
      query: "",
      continent: "all",
      stormsOnly: true,
    });
    expect(stormsOnly.length).toBe(countActiveStormResorts(items));
    expect(stormsOnly.every((item) => item.snow48h.p50Cm >= DASHBOARD_STORM_THRESHOLD_CM)).toBe(
      true,
    );
  });
});

describe("storm-replay-utils", () => {
  test("buildStormComparisonBars computes proportional widths and signed deltas", () => {
    const bars = buildStormComparisonBars({
      rawGfsCm: 76,
      rawEcmwfCm: 91,
      rawHrrrCm: 127,
      cirqueMlCm: 111,
      actualSnotelCm: 114,
    });

    expect(bars.map((entry) => entry.key)).toEqual(["actual", "cirque", "hrrr", "ecmwf", "gfs"]);
    expect(bars.find((entry) => entry.key === "hrrr")?.pct).toBe(100);
    expect(bars.find((entry) => entry.key === "cirque")?.deltaCm).toBe(-3);
    expect(bars.find((entry) => entry.key === "gfs")?.deltaCm).toBe(-38);
    expect(bars.find((entry) => entry.key === "actual")?.deltaCm).toBe(0);
  });

  test("extractStormTypes preserves unique order and filterHistoricalStorms filters cleanly", () => {
    const sample = [
      { id: "a", stormType: "Atmospheric River" },
      { id: "b", stormType: "Cold Frontal Passage" },
      { id: "c", stormType: "Atmospheric River" },
    ];
    expect(extractStormTypes(sample)).toEqual(["Atmospheric River", "Cold Frontal Passage"]);
    expect(filterHistoricalStorms(sample, null).map((s) => s.id)).toEqual(["a", "b", "c"]);
    expect(filterHistoricalStorms(sample, "Atmospheric River").map((s) => s.id)).toEqual([
      "a",
      "c",
    ]);
  });
});
