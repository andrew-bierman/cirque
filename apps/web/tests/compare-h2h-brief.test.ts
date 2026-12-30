import { describe, expect, it } from "bun:test";
import type { CompareResortItem } from "@cirque/contracts";
import {
  deriveHeadToHeadVerdict,
  formatHeadToHeadBriefing,
  summarizeStormWaves,
} from "../src/lib/compare-h2h-brief";
import type { StormWave } from "../src/lib/storm-intelligence";

function makeResort(overrides: Partial<CompareResortItem> = {}): CompareResortItem {
  return {
    slug: "alta",
    name: "Alta Ski Area",
    region: "Utah Wasatch",
    country: "US",
    midElevationM: 2945,
    snow24h: { p10Cm: 15, p50Cm: 25, p90Cm: 35 },
    snow48h: { p10Cm: 28, p50Cm: 45, p90Cm: 62 },
    snow7d: { p10Cm: 50, p50Cm: 75, p90Cm: 100 },
    avgSlr24h: 14,
    snowQuality: "blower",
    powderScore: 9.2,
    confidencePct: 86,
    currentTempC: -7,
    windHoldRisk: "low",
    ...overrides,
  };
}

describe("deriveHeadToHeadVerdict", () => {
  it("returns null for fewer than 2 pinned resorts", () => {
    expect(deriveHeadToHeadVerdict([], "imperial")).toBeNull();
    expect(deriveHeadToHeadVerdict([makeResort()], "imperial")).toBeNull();
  });

  it("highlights the 48h snowfall leader and margin, plus calmer-wind alternative when leader is windy", () => {
    const mammoth = makeResort({
      slug: "mammoth",
      name: "Mammoth Mountain",
      snow48h: { p10Cm: 40, p50Cm: 60.96, p90Cm: 80 },
      powderScore: 8.7,
      windHoldRisk: "high",
    });
    const alta = makeResort({
      slug: "alta",
      name: "Alta Ski Area",
      snow48h: { p10Cm: 25, p50Cm: 40.64, p90Cm: 55 },
      powderScore: 9.1,
      windHoldRisk: "low",
    });

    const verdict = deriveHeadToHeadVerdict([alta, mammoth], "imperial");
    expect(verdict).toBe(
      'Mammoth Mountain leads 48h snow by +8" (24") · Lower wind risk at Alta Ski Area',
    );
  });

  it("handles virtual 48h ties by calling out the powder score leader", () => {
    const alta = makeResort({
      slug: "alta",
      name: "Alta Ski Area",
      snow48h: { p10Cm: 20, p50Cm: 30, p90Cm: 40 },
      powderScore: 9.2,
    });
    const snowbird = makeResort({
      slug: "snowbird",
      name: "Snowbird",
      snow48h: { p10Cm: 20, p50Cm: 29.5, p90Cm: 40 },
      powderScore: 8.8,
    });

    expect(deriveHeadToHeadVerdict([alta, snowbird], "metric")).toBe(
      "48h snow tied (30 cm) · Alta Ski Area leads score (9.2)",
    );
  });

  it("falls back to powder score leader on dry comparisons", () => {
    const dryA = makeResort({
      slug: "a",
      name: "Resort A",
      snow48h: { p10Cm: 0, p50Cm: 0, p90Cm: 0 },
      powderScore: 3.1,
    });
    const dryB = makeResort({
      slug: "b",
      name: "Resort B",
      snow48h: { p10Cm: 0, p50Cm: 0.2, p90Cm: 0.5 },
      powderScore: 4.5,
    });

    expect(deriveHeadToHeadVerdict([dryA, dryB], "imperial")).toBe(
      "Best powder score: Resort B (4.5)",
    );
  });
});

describe("formatHeadToHeadBriefing", () => {
  it("formats a compact multi-line clipboard summary in the active unit system", () => {
    const alta = makeResort({
      slug: "alta",
      name: "Alta Ski Area",
      snow48h: { p10Cm: 25.4, p50Cm: 38.1, p90Cm: 50.8 },
    });
    const jackson = makeResort({
      slug: "jackson-hole",
      name: "Jackson Hole",
      region: "Wyoming",
      snow48h: { p10Cm: 15.24, p50Cm: 25.4, p90Cm: 35.56 },
      powderScore: 8.4,
      snowQuality: "dry_powder",
      avgSlr24h: 12,
      windHoldRisk: "moderate",
      confidencePct: 79.6,
    });

    const text = formatHeadToHeadBriefing([alta, jackson], "imperial");
    expect(text).toContain("Cirque Head-to-Head (2 resorts)");
    expect(text).toContain('Alta Ski Area leads 48h snow by +5" (15")');
    expect(text).toContain("Alta Ski Area (Utah Wasatch):");
    expect(text).toContain("Jackson Hole (Wyoming):");
    expect(text).toContain("80% conf");
    expect(formatHeadToHeadBriefing([], "metric")).toBe("");
  });
});

describe("summarizeStormWaves", () => {
  const wave = (id: string, index: number, totalSnowCm: number): StormWave => ({
    id,
    index,
    startIndex: 0,
    endIndex: 6,
    peakIndex: 3,
    startTime: "2026-12-30T12:00:00Z",
    endTime: "2026-12-30T18:00:00Z",
    peakTime: "2026-12-30T15:00:00Z",
    windowLabel: "Wed 12p–6p",
    totalSnowCm,
    totalP10Cm: totalSnowCm * 0.7,
    totalP90Cm: totalSnowCm * 1.3,
    peakRateCmHr: 3.2,
    avgSlr: 14,
    maxGustKph: 38,
    minSnowLineM: 2100,
    maxSnowLineM: 2400,
    durationHours: 7,
    requiredHorizon: "24h",
  });

  it("aggregates multi-wave snowfall and marks the heaviest wave only when 2+ waves exist", () => {
    expect(summarizeStormWaves([])).toEqual({
      count: 0,
      totalSnowCm: 0,
      heaviestWaveId: null,
    });
    expect(summarizeStormWaves([wave("w1", 1, 14.2)])).toEqual({
      count: 1,
      totalSnowCm: 14.2,
      heaviestWaveId: null,
    });
    expect(summarizeStormWaves([wave("w1", 1, 14.2), wave("w2", 2, 26.8)])).toEqual({
      count: 2,
      totalSnowCm: 41,
      heaviestWaveId: "w2",
    });
  });
});
