import { describe, expect, test } from "bun:test";
import { RESORTS_CATALOG, type CompareResortItem } from "@cirque/contracts";
import {
  MAX_HEAD_TO_HEAD_RESORTS,
  deriveHeadToHeadSummary,
  filterCompareItems,
  filterUnavailableResorts,
  matchesCompareQuery,
  matchesWindHoldFilter,
  togglePinnedCompareSlug,
} from "../src/lib/compare-utils";

function makeCompareItem(overrides: Partial<CompareResortItem>): CompareResortItem {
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

describe("compare-utils", () => {
  const alta = makeCompareItem({
    slug: "alta",
    name: "Alta Ski Area",
    region: "Utah Wasatch",
    country: "US",
    snow24h: { p10Cm: 12, p50Cm: 25, p90Cm: 38 },
    snow48h: { p10Cm: 25, p50Cm: 42, p90Cm: 60 },
    snow7d: { p10Cm: 50, p50Cm: 80, p90Cm: 115 },
    windHoldRisk: "low",
    powderScore: 9.2,
  });
  const chamonix = makeCompareItem({
    slug: "chamonix",
    name: "Chamonix-Mont-Blanc",
    region: "French Alps",
    country: "FR",
    snow24h: { p10Cm: 6, p50Cm: 12, p90Cm: 20 },
    snow48h: { p10Cm: 12, p50Cm: 22, p90Cm: 34 },
    snow7d: { p10Cm: 60, p50Cm: 100, p90Cm: 140 },
    windHoldRisk: "high",
    powderScore: 7.4,
  });
  const niseko = makeCompareItem({
    slug: "niseko",
    name: "Niseko United",
    region: "Hokkaido",
    country: "JP",
    snow24h: { p10Cm: 8, p50Cm: 18, p90Cm: 28 },
    snow48h: { p10Cm: 18, p50Cm: 31, p90Cm: 45 },
    snow7d: { p10Cm: 40, p50Cm: 65, p90Cm: 92 },
    windHoldRisk: "moderate",
    powderScore: 8.6,
  });

  test("matchesCompareQuery searches name, region, country, and slug case-insensitively", () => {
    expect(matchesCompareQuery(alta, "")).toBe(true);
    expect(matchesCompareQuery(alta, "  wasatch ")).toBe(true);
    expect(matchesCompareQuery(chamonix, "fr")).toBe(true);
    expect(matchesCompareQuery(niseko, "hokkaido")).toBe(true);
    expect(matchesCompareQuery(niseko, "colorado")).toBe(false);
  });

  test("matchesWindHoldFilter filters low and low-moderate wind risk", () => {
    expect(matchesWindHoldFilter("high", "all")).toBe(true);
    expect(matchesWindHoldFilter("high", "low-moderate")).toBe(false);
    expect(matchesWindHoldFilter("moderate", "low-moderate")).toBe(true);
    expect(matchesWindHoldFilter("moderate", "low")).toBe(false);
    expect(matchesWindHoldFilter("low", "low")).toBe(true);
  });

  test("filterCompareItems combines region, 48h threshold, wind hold, and query", () => {
    const all = [alta, chamonix, niseko];
    expect(filterCompareItems(all, "all", "12in", new Set()).map((i) => i.slug)).toEqual([
      "alta",
      "niseko",
    ]);
    expect(
      filterCompareItems(all, "all", "all", new Set(), { windFilter: "low-moderate" }).map(
        (i) => i.slug,
      ),
    ).toEqual(["alta", "niseko"]);
    expect(
      filterCompareItems(all, "all", "all", new Set(), { query: "hokkaido" }).map((i) => i.slug),
    ).toEqual(["niseko"]);
    expect(
      filterCompareItems(all, "all", "12in", new Set(), { windFilter: "low" }).map((i) => i.slug),
    ).toEqual(["alta"]);
  });

  test("togglePinnedCompareSlug pins, unpins, and rotates oldest beyond max capacity", () => {
    let pinned: string[] = [];
    pinned = togglePinnedCompareSlug(pinned, "alta");
    pinned = togglePinnedCompareSlug(pinned, "chamonix");
    pinned = togglePinnedCompareSlug(pinned, "niseko");
    expect(pinned).toEqual(["alta", "chamonix", "niseko"]);
    expect(pinned).toHaveLength(MAX_HEAD_TO_HEAD_RESORTS);

    // Adding a 4th drops the oldest ("alta")
    pinned = togglePinnedCompareSlug(pinned, "snowbird");
    expect(pinned).toEqual(["chamonix", "niseko", "snowbird"]);

    // Toggling an existing slug removes it
    pinned = togglePinnedCompareSlug(pinned, "niseko");
    expect(pinned).toEqual(["chamonix", "snowbird"]);
  });

  test("deriveHeadToHeadSummary computes proportional bars and distinct metric leaders", () => {
    const summary = deriveHeadToHeadSummary([alta, chamonix, niseko]);
    expect(summary.maxSnow24hCm).toBe(25);
    expect(summary.maxSnow48hCm).toBe(42);
    expect(summary.maxSnow7dCm).toBe(100);
    expect(summary.maxPowderScore).toBe(9.2);

    const altaMetrics = summary.metricsBySlug.get("alta")!;
    const chamMetrics = summary.metricsBySlug.get("chamonix")!;
    expect(altaMetrics.leads24h).toBe(true);
    expect(altaMetrics.leads48h).toBe(true);
    expect(altaMetrics.leads7d).toBe(false);
    expect(altaMetrics.leadsScore).toBe(true);
    expect(altaMetrics.snow24hPct).toBe(100);

    expect(chamMetrics.leads7d).toBe(true);
    expect(chamMetrics.snow7dPct).toBe(100);
    expect(chamMetrics.leads24h).toBe(false);
  });

  test("filterCompareItems returns the input array reference unchanged when all filters are inactive", () => {
    const all = [alta, chamonix, niseko];
    expect(filterCompareItems(all, "all", "all", new Set())).toBe(all);
    expect(filterCompareItems(all, "all", "all", new Set(), { query: "   ", windFilter: "all" })).toBe(
      all,
    );
  });

  test("filterUnavailableResorts respects region, saved, query, and suppresses when forecast thresholds are active", () => {
    const sampleResorts = RESORTS_CATALOG.filter((r) =>
      ["alta", "chamonix", "niseko"].includes(r.slug),
    );
    expect(
      filterUnavailableResorts(sampleResorts, "all", "all", "all", new Set(), "").map(
        (r) => r.slug,
      ),
    ).toEqual(sampleResorts.map((r) => r.slug));

    // Active snow or wind thresholds suppress unavailable resorts.
    expect(
      filterUnavailableResorts(sampleResorts, "all", "6in", "all", new Set(), ""),
    ).toEqual([]);
    expect(
      filterUnavailableResorts(sampleResorts, "all", "all", "low", new Set(), ""),
    ).toEqual([]);

    // Saved & query filters narrow unavailable resorts cleanly.
    expect(
      filterUnavailableResorts(
        sampleResorts,
        "saved",
        "all",
        "all",
        new Set(["alta", "niseko"]),
        "niseko",
      ).map((r) => r.slug),
    ).toEqual(["niseko"]);

    // Repeated calls hit cached continent + haystack lookups deterministically.
    expect(
      filterUnavailableResorts(sampleResorts, "europe", "all", "all", new Set(), "cham").map(
        (r) => r.slug,
      ),
    ).toEqual(["chamonix"]);
  });
});
