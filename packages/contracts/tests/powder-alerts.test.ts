import { describe, expect, it } from "bun:test";
import dashboardFixture from "../fixtures/dashboard.json";
import {
  DashboardResponseSchema,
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
});
