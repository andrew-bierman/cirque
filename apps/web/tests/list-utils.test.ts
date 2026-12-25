import { describe, expect, test } from "bun:test";
import type { CompareResortItem } from "@cirque/contracts";
import { filterCompareItems } from "../src/lib/compare-utils";
import { mergeDashboardResorts, sortDashboardResorts } from "../src/lib/dashboard-utils";
import { getFixtureCompare } from "../src/lib/fixtures";
import { getAriaSort } from "../src/lib/table-sort";

const BASE_ITEM = getFixtureCompare()[0] as CompareResortItem;

function item(
  slug: string,
  values: { s24?: number; s48?: number; s7d?: number; score?: number; country?: string },
): CompareResortItem {
  const range = (p50Cm: number) => ({ p10Cm: 0, p50Cm, p90Cm: p50Cm * 2 });
  return {
    ...BASE_ITEM,
    slug,
    name: slug,
    country: values.country ?? "US",
    snow24h: range(values.s24 ?? 0),
    snow48h: range(values.s48 ?? 0),
    snow7d: range(values.s7d ?? 0),
    powderScore: values.score ?? 0,
  };
}

const slugs = (items: CompareResortItem[]) => items.map((i) => i.slug);

describe("sortDashboardResorts", () => {
  // Each window ranks the resorts differently so a wrong sort key is detectable.
  const a = item("a", { s24: 30, s48: 10, s7d: 20, score: 5 });
  const b = item("b", { s24: 10, s48: 30, s7d: 5, score: 9 });
  const c = item("c", { s24: 20, s48: 20, s7d: 90, score: 7 });
  const items = [a, b, c];

  test("sorts descending by the requested window", () => {
    expect(slugs(sortDashboardResorts(items, "snow24h"))).toEqual(["a", "c", "b"]);
    expect(slugs(sortDashboardResorts(items, "snow48h"))).toEqual(["b", "c", "a"]);
    expect(slugs(sortDashboardResorts(items, "snow7d"))).toEqual(["c", "a", "b"]);
    expect(slugs(sortDashboardResorts(items, "powderScore"))).toEqual(["b", "c", "a"]);
  });

  test("snow windows break ties by powder score", () => {
    const low = item("low", { s24: 15, s48: 15, s7d: 15, score: 4 });
    const high = item("high", { s24: 15, s48: 15, s7d: 15, score: 8 });
    for (const key of ["snow24h", "snow48h", "snow7d"] as const) {
      expect(slugs(sortDashboardResorts([low, high], key))).toEqual(["high", "low"]);
    }
  });

  test("powder score breaks ties by 48h snow", () => {
    const dry = item("dry", { s48: 5, score: 8 });
    const deep = item("deep", { s48: 40, score: 8 });
    expect(slugs(sortDashboardResorts([dry, deep], "powderScore"))).toEqual(["deep", "dry"]);
  });

  test("fully tied items keep their input order", () => {
    const first = item("first", { s48: 10, score: 5 });
    const second = item("second", { s48: 10, score: 5 });
    expect(slugs(sortDashboardResorts([first, second], "snow48h"))).toEqual(["first", "second"]);
    expect(slugs(sortDashboardResorts([second, first], "snow48h"))).toEqual(["second", "first"]);
  });

  test("an unrecognised sort key falls back to the 48h ranking", () => {
    expect(slugs(sortDashboardResorts(items, "bogus" as never))).toEqual(["b", "c", "a"]);
  });

  test("returns a new array and leaves the input untouched", () => {
    const input = [a, b, c];
    const sorted = sortDashboardResorts(input, "snow7d");
    expect(sorted).not.toBe(input);
    expect(input).toEqual([a, b, c]);
    expect(sortDashboardResorts([], "snow24h")).toEqual([]);
  });
});

describe("mergeDashboardResorts", () => {
  test("compare items override leaders with the same slug but keep the leader's position", () => {
    const leaderA = item("a", { s48: 1 });
    const leaderB = item("b", { s48: 2 });
    const freshA = item("a", { s48: 99 });
    const extra = item("z", { s48: 3 });

    const merged = mergeDashboardResorts([leaderA, leaderB], [extra, freshA]);
    expect(slugs(merged)).toEqual(["a", "b", "z"]);
    expect(merged[0]).toBe(freshA);
    expect(merged[1]).toBe(leaderB);
  });

  test("de-duplicates within a single list (last wins) and does not mutate its inputs", () => {
    const first = item("a", { s48: 1 });
    const second = item("a", { s48: 2 });
    const leaders = [first, second];
    const compare: CompareResortItem[] = [];

    const merged = mergeDashboardResorts(leaders, compare);
    expect(merged).toEqual([second]);
    expect(leaders).toEqual([first, second]);
    expect(compare).toEqual([]);
  });

  test("handles empty inputs", () => {
    const only = item("a", {});
    expect(mergeDashboardResorts([], [])).toEqual([]);
    expect(mergeDashboardResorts([only], [])).toEqual([only]);
    expect(mergeDashboardResorts([], [only])).toEqual([only]);
  });
});

describe("filterCompareItems", () => {
  const noneSaved = new Set<string>();

  test("powder thresholds are inclusive at exactly 15 cm and 30 cm", () => {
    const items = [
      item("just-under-6", { s48: 14.9 }),
      item("exactly-6", { s48: 15 }),
      item("just-under-12", { s48: 29.9 }),
      item("exactly-12", { s48: 30 }),
    ];
    expect(slugs(filterCompareItems(items, "all", "6in", noneSaved))).toEqual([
      "exactly-6",
      "just-under-12",
      "exactly-12",
    ]);
    expect(slugs(filterCompareItems(items, "all", "12in", noneSaved))).toEqual(["exactly-12"]);
    expect(slugs(filterCompareItems(items, "all", "all", noneSaved))).toHaveLength(4);
  });

  test("an unknown threshold key applies no snow filter", () => {
    const items = [item("dry", { s48: 0 })];
    expect(filterCompareItems(items, "all", "24in" as never, noneSaved)).toEqual(items);
  });

  test("the saved filter with an empty saved set returns nothing", () => {
    const items = [item("alta", { s48: 40 }), item("chamonix", { s48: 40, country: "FR" })];
    expect(filterCompareItems(items, "saved", "all", noneSaved)).toEqual([]);
    expect(slugs(filterCompareItems(items, "saved", "all", new Set(["chamonix"])))).toEqual([
      "chamonix",
    ]);
    // Saved slugs that are not in the list are simply ignored.
    expect(filterCompareItems(items, "saved", "all", new Set(["zermatt"]))).toEqual([]);
  });

  test("region filters classify by country", () => {
    const items = [
      item("alta", { country: "US" }),
      item("chamonix", { country: "FR" }),
      item("niseko", { country: "JP" }),
      item("portillo", { country: "CL" }),
    ];
    expect(slugs(filterCompareItems(items, "north-america", "all", noneSaved))).toEqual(["alta"]);
    expect(slugs(filterCompareItems(items, "europe", "all", noneSaved))).toEqual(["chamonix"]);
    expect(slugs(filterCompareItems(items, "japan", "all", noneSaved))).toEqual(["niseko"]);
    expect(slugs(filterCompareItems(items, "southern-hemisphere", "all", noneSaved))).toEqual([
      "portillo",
    ]);
  });

  test("a slug missing from the catalog is still classified by its country", () => {
    const offCatalog = item("not-in-catalog-xyz", { country: "CH" });
    expect(filterCompareItems([offCatalog], "europe", "all", noneSaved)).toEqual([offCatalog]);
    expect(filterCompareItems([offCatalog], "japan", "all", noneSaved)).toEqual([]);
  });

  test("a slug missing from the catalog with an unmapped country defaults to North America", () => {
    // No catalog latitude is available, so latitude falls back to 0 and the
    // southern-hemisphere latitude rule cannot apply.
    const unknown = item("not-in-catalog-xyz", { country: "ZA" });
    expect(filterCompareItems([unknown], "north-america", "all", noneSaved)).toEqual([unknown]);
    expect(filterCompareItems([unknown], "southern-hemisphere", "all", noneSaved)).toEqual([]);
  });

  test("does not mutate the input list", () => {
    const items = [item("a", { s48: 1 }), item("b", { s48: 50 })];
    const snapshot = [...items];
    filterCompareItems(items, "all", "12in", noneSaved);
    expect(items).toEqual(snapshot);
  });
});

describe("getAriaSort", () => {
  test("maps TanStack sort state to aria-sort tokens", () => {
    expect(getAriaSort("asc")).toBe("ascending");
    expect(getAriaSort("desc")).toBe("descending");
    expect(getAriaSort(false)).toBe("none");
  });
});
