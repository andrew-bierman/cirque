import { describe, expect, test } from "bun:test";
import {
  type CompareResortItem,
  MAX_POWDER_ALERT_RULES,
  MAX_POWDER_ALERT_SNOW_CM,
  type PowderAlertRule,
  RESORTS_CATALOG,
  type SavedMountain,
  dedupeSavedMountains,
  evaluatePowderAlerts,
  getResortBySlug,
  isCalendarDate,
  migrateUserState,
} from "../src";

function sampleItem(slug: string, snow24hCm: number, powderScore: number): CompareResortItem {
  return {
    slug,
    name: slug,
    region: "Utah Wasatch",
    country: "US",
    midElevationM: 2900,
    snow24h: { p10Cm: snow24hCm * 0.7, p50Cm: snow24hCm, p90Cm: snow24hCm * 1.3 },
    snow48h: { p10Cm: snow24hCm, p50Cm: snow24hCm * 1.5, p90Cm: snow24hCm * 2 },
    snow7d: { p10Cm: snow24hCm * 1.5, p50Cm: snow24hCm * 2.5, p90Cm: snow24hCm * 3.5 },
    avgSlr24h: 13,
    snowQuality: "dry_powder",
    powderScore,
    confidencePct: 84,
    currentTempC: -6,
    windHoldRisk: "low",
  };
}

describe("contracts O(1) lookup and indexed powder alerts", () => {
  test("getResortBySlug resolves every catalog entry and rejects unknown slugs", () => {
    for (const resort of RESORTS_CATALOG) {
      expect(getResortBySlug(resort.slug)).toBe(resort);
    }
    expect(getResortBySlug("")).toBeUndefined();
    expect(getResortBySlug("definitely-not-a-resort")).toBeUndefined();
    expect(getResortBySlug("__proto__")).toBeUndefined();
    expect(getResortBySlug("constructor")).toBeUndefined();
  });

  test("evaluatePowderAlerts combines global and per-slug rules without duplicates and sorts snowiest first", () => {
    const items = [
      sampleItem("brighton", 18, 7.8),
      sampleItem("alta", 24, 9.1),
      sampleItem("snowbird", 18, 8.6),
      sampleItem("jackson-hole", 10, 8.9),
    ];
    const rules: PowderAlertRule[] = [
      { id: "disabled", resortSlug: null, minSnow24hCm: 0, minPowderScore: 0, isEnabled: false },
      { id: "global", resortSlug: null, minSnow24hCm: 18, minPowderScore: 7.5, isEnabled: true },
      { id: "alta-specific", resortSlug: "alta", minSnow24hCm: 15, minPowderScore: 8.0, isEnabled: true },
      { id: "jackson-low", resortSlug: "jackson-hole", minSnow24hCm: 8, minPowderScore: 8.5, isEnabled: true },
    ];

    const matches = evaluatePowderAlerts(items, rules);
    expect(matches.map((m) => m.slug)).toEqual(["alta", "snowbird", "brighton", "jackson-hole"]);
    expect(evaluatePowderAlerts(items, [rules[0]!])).toEqual([]);
    expect(evaluatePowderAlerts([], rules)).toEqual([]);
  });

  test("isCalendarDate handles Gregorian leap years, century rules, and invalid boundaries", () => {
    expect(isCalendarDate("1583-01-01")).toBe(true);
    expect(isCalendarDate("2000-02-29")).toBe(true);
    expect(isCalendarDate("2024-02-29")).toBe(true);
    expect(isCalendarDate("2026-12-31")).toBe(true);

    expect(isCalendarDate("1582-12-31")).toBe(false);
    expect(isCalendarDate("1900-02-29")).toBe(false);
    expect(isCalendarDate("2100-02-29")).toBe(false);
    expect(isCalendarDate("2026-02-29")).toBe(false);
    expect(isCalendarDate("2026-02-30")).toBe(false);
    expect(isCalendarDate("2026-04-31")).toBe(false);
    expect(isCalendarDate("2026-13-01")).toBe(false);
    expect(isCalendarDate("2026-00-10")).toBe(false);
    expect(isCalendarDate("2026-01-00")).toBe(false);
    expect(isCalendarDate("2026-1-01")).toBe(false);
    expect(isCalendarDate("202a-01-01")).toBe(false);
  });

  test("dedupeSavedMountains handles 0/1/2/N items preserving first-seen order", () => {
    const alta: SavedMountain = {
      kind: "curated",
      slug: "alta",
      name: "Alta",
      region: "Utah",
      country: "US",
    };
    const altaDup: SavedMountain = { ...alta, name: "Alta Duplicate" };
    const point: SavedMountain = {
      kind: "point",
      id: "pt-1",
      name: "Backcountry Bowl",
      latitude: 40.58,
      longitude: -111.64,
      elevationM: 3100,
    };
    const pointDup: SavedMountain = { ...point, name: "Backcountry Dup" };

    expect(dedupeSavedMountains([])).toEqual([]);
    const single = [alta];
    const dedupedSingle = dedupeSavedMountains(single);
    expect(dedupedSingle).toEqual([alta]);
    expect(dedupedSingle).not.toBe(single);

    expect(dedupeSavedMountains([alta, altaDup])).toEqual([alta]);
    expect(dedupeSavedMountains([alta, point])).toEqual([alta, point]);
    expect(dedupeSavedMountains([alta, point, altaDup, pointDup])).toEqual([alta, point]);
  });

  test("migrateUserState clamps oversized legacy alert thresholds and caps rules early", () => {
    const oversizedRules = Array.from({ length: MAX_POWDER_ALERT_RULES + 5 }, (_, idx) => ({
      id: `rule-${idx}`,
      resortSlug: idx % 2 === 0 ? "alta" : null,
      minSnow24hCm: idx === 0 ? MAX_POWDER_ALERT_SNOW_CM + 50 : 20,
      minPowderScore: 7,
      isEnabled: true,
    }));
    const migrated = migrateUserState({
      schemaVersion: 0,
      preferences: { unit: "metric", theme: "dark", selectedResortSlug: "alta" },
      savedMountains: [
        { kind: "curated", slug: "alta", name: "Alta", region: "Utah", country: "US" },
        { kind: "curated", slug: "alta", name: "Alta 2", region: "Utah", country: "US" },
      ],
      powderAlertRules: [{ invalid: true }, ...oversizedRules],
    });

    expect(migrated.savedMountains).toHaveLength(1);
    expect(migrated.powderAlertRules).toHaveLength(MAX_POWDER_ALERT_RULES);
    expect(migrated.powderAlertRules?.[0]?.minSnow24hCm).toBe(MAX_POWDER_ALERT_SNOW_CM);
  });
});
