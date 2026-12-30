import { describe, expect, test } from "bun:test";
import type { DailySummary } from "@cirque/contracts";
import {
  countSevereAlerts,
  describeSnowLineRelation,
  summarizeExtendedOutlook,
} from "../src/lib/telemetry-panel-metrics";

function makeDay(date: string, dayName: string, p50Cm: number): DailySummary {
  return {
    date,
    dayName,
    snow: { p10Cm: p50Cm * 0.6, p50Cm, p90Cm: p50Cm * 1.4 },
    overnightSnowCm: p50Cm * 0.5,
    daytimeSnowCm: p50Cm * 0.5,
    precipMm: p50Cm,
    tempMinC: -8,
    tempMaxC: -2,
    windMaxKph: 20,
    gustMaxKph: 35,
    avgSlr: 12,
    snowLineMinM: 1800,
    snowLineMaxM: 2100,
    snowQuality: "dry_powder",
    confidencePct: 80,
    powderScore: 6,
    summary: "Snow",
  };
}

describe("telemetry-panel-metrics", () => {
  test("summarizeExtendedOutlook aggregates Days 3-7 (indices 2..6) in one pass", () => {
    const daily = [
      makeDay("2026-12-20", "Sun", 50), // Day 1 (excluded)
      makeDay("2026-12-21", "Mon", 40), // Day 2 (excluded)
      makeDay("2026-12-22", "Tue", 5),
      makeDay("2026-12-23", "Wed", 18),
      makeDay("2026-12-24", "Thu", 7),
      makeDay("2026-12-25", "Fri", 0),
      makeDay("2026-12-26", "Sat", 12),
      makeDay("2026-12-27", "Sun", 99), // Day 8 (excluded)
    ];

    const summary = summarizeExtendedOutlook(daily);
    expect(summary.extendedSnowCm).toBe(42);
    expect(summary.bestExtendedDay?.dayName).toBe("Wed");
    expect(summary.bestExtendedDay?.snow.p50Cm).toBe(18);
  });

  test("summarizeExtendedOutlook handles short daily arrays cleanly", () => {
    expect(summarizeExtendedOutlook([])).toEqual({
      extendedSnowCm: 0,
      bestExtendedDay: undefined,
    });
    expect(summarizeExtendedOutlook([makeDay("2026-12-20", "Sun", 10)])).toEqual({
      extendedSnowCm: 0,
      bestExtendedDay: undefined,
    });
  });

  test("describeSnowLineRelation classifies snow line against base, mid, and summit bands", () => {
    const bands = {
      base: { elevationM: 2200 },
      mid: { elevationM: 2700 },
      summit: { elevationM: 3200 },
    } as Parameters<typeof describeSnowLineRelation>[1];

    expect(describeSnowLineRelation(2100, bands)).toBe("All-mountain snow down to base");
    expect(describeSnowLineRelation(2200, bands)).toBe("All-mountain snow down to base");
    expect(describeSnowLineRelation(2500, bands)).toBe("Rain/snow mix near base; snow above mid");
    expect(describeSnowLineRelation(3000, bands)).toBe("Snow confined to upper mountain");
    expect(describeSnowLineRelation(3500, bands)).toBe("Snow line above summit elevation");
  });

  test("countSevereAlerts tallies severe/extreme advisories in one pass", () => {
    expect(countSevereAlerts([])).toEqual({ severeCount: 0, hasSevere: false });
    expect(
      countSevereAlerts([
        { id: "1", event: "Winter Weather Advisory", severity: "moderate", headline: "", source: "NWS" },
      ] as Parameters<typeof countSevereAlerts>[0]),
    ).toEqual({ severeCount: 0, hasSevere: false });
    expect(
      countSevereAlerts([
        { id: "1", event: "Winter Storm Warning", severity: "severe", headline: "", source: "NWS" },
        { id: "2", event: "Blizzard Warning", severity: "extreme", headline: "", source: "NWS" },
        { id: "3", event: "Wind Advisory", severity: "moderate", headline: "", source: "NWS" },
      ] as Parameters<typeof countSevereAlerts>[0]),
    ).toEqual({ severeCount: 2, hasSevere: true });
  });
});
