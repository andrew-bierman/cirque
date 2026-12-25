import { describe, expect, it } from "bun:test";
import dashboardFixture from "../fixtures/dashboard.json";
import {
  DashboardResponseSchema,
  MAX_POWDER_ALERT_ID_LENGTH,
  MAX_POWDER_ALERT_RULES,
  MAX_POWDER_ALERT_SNOW_CM,
  type PowderAlertRule,
  createDefaultUserState,
  evaluatePowderAlerts,
  migrateUserState,
  parseImportedUserState,
  serializeUserState,
} from "../src";

const base = DashboardResponseSchema.parse(dashboardFixture).leaders[0]!;

function item(slug: string, p50Cm: number, powderScore: number) {
  return { ...base, slug, powderScore, snow24h: { p10Cm: 0, p50Cm, p90Cm: 60 } };
}

function rule(overrides: Partial<PowderAlertRule> = {}): PowderAlertRule {
  return {
    id: "any",
    resortSlug: null,
    minSnow24hCm: 15,
    minPowderScore: 7.5,
    isEnabled: true,
    ...overrides,
  };
}

const items = [
  item("at-threshold", 15, 7.5),
  item("deep", 30, 9),
  item("deep-but-poor", 40, 7.4),
  item("great-but-thin", 14.9, 9.5),
];

const matchedSlugs = (...rules: PowderAlertRule[]) =>
  evaluatePowderAlerts(items, rules).map((match) => match.slug);

describe("evaluatePowderAlerts", () => {
  it("requires both thresholds inclusively and sorts snowiest first", () => {
    expect(matchedSlugs(rule())).toEqual(["deep", "at-threshold"]);
  });

  it("respects resort scope and enabled state", () => {
    expect(matchedSlugs(rule({ resortSlug: "deep" }))).toEqual(["deep"]);
    expect(matchedSlugs(rule({ isEnabled: false }))).toEqual([]);
    expect(matchedSlugs()).toEqual([]);
  });

  it("lists a resort once when several rules match", () => {
    expect(matchedSlugs(rule(), rule({ id: "deep", resortSlug: "deep" }))).toEqual([
      "deep",
      "at-threshold",
    ]);
  });
});

describe("powder alert rules in user state", () => {
  it("round-trips rules and accepts state saved before alerts existed", () => {
    const before = createDefaultUserState("alta", "2026-12-24T00:00:00Z");
    expect(migrateUserState(before)).toEqual(before);

    const state = { ...before, powderAlertRules: [rule()] };
    expect(parseImportedUserState(serializeUserState(state))).toEqual(state);
  });

  it("drops only the corrupt rules and keeps the rest of the state", () => {
    const migrated = migrateUserState({
      ...createDefaultUserState("niseko"),
      powderAlertRules: [rule(), rule({ id: "bad", minPowderScore: 99 }), null],
    });
    expect(migrated.powderAlertRules).toEqual([rule()]);
    expect(migrated.preferences.selectedResortSlug).toBe("niseko");
  });

  it("drops non-finite, out-of-range and over-long-id rules", () => {
    const good = rule({ id: "x".repeat(MAX_POWDER_ALERT_ID_LENGTH), minSnow24hCm: MAX_POWDER_ALERT_SNOW_CM });
    const migrated = migrateUserState({
      ...createDefaultUserState("alta"),
      powderAlertRules: [
        good,
        rule({ id: "inf", minSnow24hCm: Number.POSITIVE_INFINITY }),
        rule({ id: "huge", minSnow24hCm: MAX_POWDER_ALERT_SNOW_CM + 1 }),
        rule({ id: "neg", minSnow24hCm: -1 }),
        rule({ id: "y".repeat(MAX_POWDER_ALERT_ID_LENGTH + 1) }),
        rule({ id: "unknown-slug", resortSlug: "not-a-resort" }),
      ],
    });
    expect(migrated.powderAlertRules?.map((r) => r.id)).toEqual([good.id, "unknown-slug"]);
  });

  it("keeps only the first MAX_POWDER_ALERT_RULES rules", () => {
    const many = Array.from({ length: MAX_POWDER_ALERT_RULES + 5 }, (_, i) => rule({ id: `r${i}` }));
    const migrated = migrateUserState({
      ...createDefaultUserState("alta"),
      powderAlertRules: many,
    });
    expect(migrated.powderAlertRules).toHaveLength(MAX_POWDER_ALERT_RULES);
    expect(migrated.powderAlertRules?.[0]?.id).toBe("r0");
  });
});
