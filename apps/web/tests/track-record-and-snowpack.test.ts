import { describe, expect, test } from "bun:test";
import type { SnotelObservation, TrackRecordDay } from "@cirque/contracts";
import {
  classifySnowpackDensity,
  deriveStationSnowpackInsights,
} from "../src/lib/snowpack-metrics";
import {
  classifyTrackRecordDay,
  summarizeTrackRecord,
} from "../src/lib/track-record-stats";

function makeTrackDay(overrides: Partial<TrackRecordDay>): TrackRecordDay {
  const base = {
    date: "2026-12-20",
    issuedAt: "2026-12-19T13:00:00Z",
    p10Cm: 6,
    p50Cm: 12,
    p90Cm: 20,
    observedCm: 14,
    isSnowDay: true,
    ...overrides,
  };
  const isInRange =
    overrides.isInRange ?? (base.observedCm >= base.p10Cm && base.observedCm <= base.p90Cm);
  return { ...base, isInRange };
}

function makeStation(overrides: Partial<SnotelObservation> = {}): SnotelObservation {
  return {
    stationId: "766:UT:SNTL",
    stationName: "Snowbird",
    network: "SNOTEL",
    elevationM: 2938,
    observedAt: "2026-12-20T12:00:00Z",
    snowDepthCm: 200,
    sweMm: 520,
    snow24hCm: 18,
    snow72hCm: 36,
    tempC: -7,
    ...overrides,
  };
}

describe("track-record-stats", () => {
  test("classifyTrackRecordDay distinguishes in-range, above-p90, and below-p10 days", () => {
    expect(classifyTrackRecordDay(makeTrackDay({ observedCm: 14, isInRange: true }))).toBe("in-range");
    expect(classifyTrackRecordDay(makeTrackDay({ observedCm: 20.1, isInRange: true }))).toBe("in-range");
    expect(classifyTrackRecordDay(makeTrackDay({ observedCm: 26, isInRange: false }))).toBe("above-p90");
    expect(classifyTrackRecordDay(makeTrackDay({ observedCm: 2, isInRange: false }))).toBe("below-p10");
  });

  test("summarizeTrackRecord computes coverage percentage, MAE, bias, and per-day deltas", () => {
    const stats = summarizeTrackRecord([
      makeTrackDay({ date: "2026-12-18", p10Cm: 5, p50Cm: 10, p90Cm: 18, observedCm: 12 }),
      makeTrackDay({ date: "2026-12-19", p10Cm: 8, p50Cm: 15, p90Cm: 22, observedCm: 10 }),
      makeTrackDay({ date: "2026-12-20", p10Cm: 4, p50Cm: 10, p90Cm: 16, observedCm: 22 }),
      makeTrackDay({ date: "2026-12-21", p10Cm: 10, p50Cm: 16, p90Cm: 24, observedCm: 4 }),
    ]);

    expect(stats.totalDays).toBe(4);
    expect(stats.inRangeDays).toBe(2);
    expect(stats.aboveRangeDays).toBe(1);
    expect(stats.belowRangeDays).toBe(1);
    expect(stats.coveragePct).toBe(50);
    // |+2| + |-5| + |+12| + |-12| = 31 / 4 = 7.75 -> 7.8
    expect(stats.maeCm).toBe(7.8);
    // (+2 - 5 + 12 - 12) = -3 / 4 = -0.75 -> -0.8
    expect(stats.biasCm).toBe(-0.8);
    expect(stats.byDate.get("2026-12-20")?.status).toBe("above-p90");
    expect(stats.byDate.get("2026-12-20")?.deltaCm).toBe(12);
  });
});

describe("snowpack-metrics", () => {
  test("classifySnowpackDensity classifies light, settled, and dense packs", () => {
    expect(classifySnowpackDensity(18).densityClass).toBe("light");
    expect(classifySnowpackDensity(27).densityClass).toBe("settled");
    expect(classifySnowpackDensity(40).densityClass).toBe("dense");
  });

  test("deriveStationSnowpackInsights computes density and 24h/72h share and fails closed on missing readings", () => {
    const valid = deriveStationSnowpackInsights(makeStation());
    // 520 mm SWE / 2000 mm depth = 26%
    expect(valid.densityPct).toBe(26);
    expect(valid.densityClass).toBe("settled");
    expect(valid.recent24hSharePct).toBe(50);

    const missingSwe = deriveStationSnowpackInsights(
      makeStation({ missing: ["sweMm", "snow24hCm"] }),
    );
    expect(missingSwe.densityPct).toBeNull();
    expect(missingSwe.recent24hSharePct).toBeNull();

    const impossibleDensity = deriveStationSnowpackInsights(
      makeStation({ snowDepthCm: 20, sweMm: 500 }),
    );
    expect(impossibleDensity.densityPct).toBeNull();
  });
});
