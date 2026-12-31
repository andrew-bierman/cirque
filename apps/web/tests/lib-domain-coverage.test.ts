import { describe, expect, test } from "bun:test";
import type { CompareResortItem } from "@cirque/contracts";
import {
  deriveHeadToHeadSummary,
  filterCompareItems,
  getPowderThresholdLabel,
  POWDER_THRESHOLD_OPTIONS,
  togglePinnedCompareSlug,
} from "../src/lib/compare-utils";
import {
  countActiveStormResorts,
  filterDashboardResorts,
} from "../src/lib/dashboard-utils";

function makeCompareItem(
  overrides: Partial<CompareResortItem>,
): CompareResortItem {
  return {
    slug: "alta",
    name: "Alta Ski Area",
    region: "Utah Wasatch",
    country: "US",
    midElevationM: 2945,
    snow24h: { p10Cm: 10, p50Cm: 20, p90Cm: 32 },
    snow48h: { p10Cm: 22, p50Cm: 36, p90Cm: 54 },
    snow7d: { p10Cm: 45, p50Cm: 75, p90Cm: 110 },
    snowQuality: "dry_powder",
    avgSlr24h: 14,
    currentTempC: -7,
    windHoldRisk: "low",
    powderScore: 9.1,
    confidencePct: 86,
    generatedAt: "2026-12-20T12:00:00Z",
    stale: false,
    ...overrides,
  };
}

describe("dashboard storm filtering with non-finite snowfall", () => {
  test("stormsOnly excludes NaN 48h snowfall, matching countActiveStormResorts", () => {
    const items = [
      makeCompareItem({
        slug: "nan-resort",
        snow48h: { p10Cm: 0, p50Cm: Number.NaN, p90Cm: 0 },
      }),
      makeCompareItem({
        slug: "storm",
        snow48h: { p10Cm: 10, p50Cm: 15, p90Cm: 20 },
      }),
      makeCompareItem({
        slug: "dry",
        snow48h: { p10Cm: 0, p50Cm: 14.9, p90Cm: 20 },
      }),
    ];
    const filtered = filterDashboardResorts(items, {
      query: "",
      continent: "all",
      stormsOnly: true,
    });
    expect(filtered.map((item) => item.slug)).toEqual(["storm"]);
    expect(filtered.length).toBe(countActiveStormResorts(items));
  });

  test("stormsOnly includes a resort at exactly the 15 cm threshold", () => {
    const items = [
      makeCompareItem({
        slug: "edge",
        snow48h: { p10Cm: 10, p50Cm: 15, p90Cm: 20 },
      }),
    ];
    expect(
      filterDashboardResorts(items, {
        query: "",
        continent: "all",
        stormsOnly: true,
      }),
    ).toHaveLength(1);
  });
});

describe("compare filtering with non-finite snowfall", () => {
  test("powder thresholds exclude NaN 48h snowfall but 'all' keeps it", () => {
    const items = [
      makeCompareItem({
        slug: "nan-resort",
        snow48h: { p10Cm: 0, p50Cm: Number.NaN, p90Cm: 0 },
      }),
      makeCompareItem({
        slug: "storm",
        snow48h: { p10Cm: 10, p50Cm: 20, p90Cm: 30 },
      }),
    ];
    expect(
      filterCompareItems(items, "all", "6in", new Set()).map(
        (item) => item.slug,
      ),
    ).toEqual(["storm"]);
    expect(
      filterCompareItems(items, "all", "all", new Set()).map(
        (item) => item.slug,
      ),
    ).toEqual(["nan-resort", "storm"]);
  });

  test("powder threshold labels switch between imperial and metric", () => {
    const sixInch = POWDER_THRESHOLD_OPTIONS.find(
      (option) => option.key === "6in",
    )!;
    expect(getPowderThresholdLabel(sixInch, "imperial")).toBe('6"+');
    expect(getPowderThresholdLabel(sixInch, "metric")).toBe("15cm+");
  });
});

describe("head-to-head summary with non-finite values", () => {
  test("NaN snowfall yields a zero-width bar and no leadership, finite leader stays at 100", () => {
    const summary = deriveHeadToHeadSummary([
      makeCompareItem({
        slug: "nan-resort",
        snow24h: { p10Cm: 0, p50Cm: Number.NaN, p90Cm: 0 },
        snow48h: { p10Cm: 0, p50Cm: Number.NaN, p90Cm: 0 },
        snow7d: { p10Cm: 0, p50Cm: Number.NaN, p90Cm: 0 },
        powderScore: Number.NaN,
      }),
      makeCompareItem({
        slug: "leader",
        snow24h: { p10Cm: 10, p50Cm: 20, p90Cm: 30 },
        snow48h: { p10Cm: 10, p50Cm: 40, p90Cm: 60 },
        snow7d: { p10Cm: 20, p50Cm: 80, p90Cm: 120 },
        powderScore: 9.5,
      }),
      makeCompareItem({
        slug: "low",
        snow24h: { p10Cm: 2, p50Cm: 5, p90Cm: 8 },
        snow48h: { p10Cm: 2, p50Cm: 10, p90Cm: 15 },
        snow7d: { p10Cm: 5, p50Cm: 20, p90Cm: 30 },
        powderScore: 4.0,
      }),
    ]);
    const nanBar = summary.metricsBySlug.get("nan-resort")!;
    expect(nanBar).toMatchObject({
      snow24hPct: 0,
      snow48hPct: 0,
      snow7dPct: 0,
      leads24h: false,
      leads48h: false,
      leads7d: false,
      leadsScore: false,
    });
    const leaderBar = summary.metricsBySlug.get("leader")!;
    expect(leaderBar).toMatchObject({
      snow24hPct: 100,
      snow48hPct: 100,
      snow7dPct: 100,
      leads24h: true,
      leads48h: true,
      leads7d: true,
      leadsScore: true,
    });
  });

  test("a single resort never leads itself when all values tie", () => {
    const summary = deriveHeadToHeadSummary([
      makeCompareItem({ slug: "solo" }),
    ]);
    expect(summary.metricsBySlug.get("solo")).toMatchObject({
      snow24hPct: 100,
      leads24h: false,
      leads48h: false,
      leads7d: false,
      leadsScore: false,
    });
  });
});

describe("togglePinnedCompareSlug with a custom cap", () => {
  test("rotates the oldest slug once the custom cap is reached", () => {
    expect(togglePinnedCompareSlug(["a", "b"], "c", 2)).toEqual(["b", "c"]);
    expect(togglePinnedCompareSlug(["a", "b"], "a", 2)).toEqual(["b"]);
    expect(togglePinnedCompareSlug([], "a", 2)).toEqual(["a"]);
  });
});
