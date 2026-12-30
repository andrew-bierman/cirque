import { describe, expect, test } from "bun:test";
import type { SearchLocationResult } from "@cirque/contracts";
import { foldSearchText, mergeSearchResults, searchCuratedLocal } from "../src/lib/spotlight-match";

const loc = (over: Partial<SearchLocationResult>): SearchLocationResult => ({
  name: "Somewhere",
  region: "R",
  country: "C",
  latitude: 1,
  longitude: 2,
  elevationM: 1000,
  timezone: "UTC",
  isCurated: false,
  ...over,
});

describe("foldSearchText", () => {
  test("lowercases and strips diacritics", () => {
    expect(foldSearchText("Zürs Åre")).toBe("zurs are");
  });
});

describe("searchCuratedLocal", () => {
  test("returns nothing for blank queries", () => {
    expect(searchCuratedLocal("   ")).toEqual([]);
  });
  test("finds curated resorts case/diacritic-insensitively and marks them curated", () => {
    const results = searchCuratedLocal("ALTA");
    expect(results.length).toBeGreaterThan(0);
    expect(results.every((r) => r.isCurated && r.slug)).toBe(true);
    expect(results[0]?.name.toLowerCase().startsWith("alta")).toBe(true);
  });
  test("name prefix outranks other matches", () => {
    const results = searchCuratedLocal("alt");
    const firstNonPrefix = results.findIndex((r) => !foldSearchText(r.name).startsWith("alt"));
    const lastPrefix = results.map((r) => foldSearchText(r.name).startsWith("alt")).lastIndexOf(true);
    if (firstNonPrefix !== -1) expect(lastPrefix).toBeLessThan(firstNonPrefix);
  });
  test("multi-token queries require every token", () => {
    expect(searchCuratedLocal("alta zzzzqqq")).toEqual([]);
  });
  test("respects limit", () => {
    expect(searchCuratedLocal("a", 3).length).toBeLessThanOrEqual(3);
  });
  test("caches repeated folded queries without allowing caller mutations to poison cache", () => {
    const first = searchCuratedLocal("  ALTA  ", 5);
    expect(first.length).toBeGreaterThan(0);
    const expectedSlug = first[0]?.slug;
    first.pop();
    const second = searchCuratedLocal("alta", 5);
    expect(second.length).toBeGreaterThan(0);
    expect(second[0]?.slug).toBe(expectedSlug);
  });
});

describe("mergeSearchResults", () => {
  test("keeps local order and appends only new remote rows", () => {
    const a = loc({ slug: "a", name: "A", isCurated: true });
    const b = loc({ slug: "b", name: "B", isCurated: true });
    const c = loc({ name: "Peak C", latitude: 5, longitude: 6 });
    expect(mergeSearchResults([a, b], [loc({ slug: "b", name: "B" }), c])).toEqual([a, b, c]);
  });
  test("dedupes un-slugged remote rows by name+coords", () => {
    const c = loc({ name: "Peak C", latitude: 5, longitude: 6 });
    expect(mergeSearchResults([], [c, { ...c }])).toEqual([c]);
  });
  test("handles missing remote", () => {
    const a = loc({ slug: "a" });
    expect(mergeSearchResults([a], undefined)).toEqual([a]);
  });
});
