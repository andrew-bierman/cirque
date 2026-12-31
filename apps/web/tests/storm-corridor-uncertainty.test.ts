import { describe, expect, test } from "bun:test";
import type {
  HourlyPoint,
  ModelBreakdown,
  SnowRange,
  TravelTractionCheckpoint,
} from "@cirque/contracts";
import {
  classifyBandPhase,
  extractStormWaves,
} from "../src/lib/storm-intelligence";
import {
  type TravelCorridorPayload,
  deriveTravelCorridorViewModel,
} from "../src/lib/travel-corridor";
import { summarizeSnowUncertainty } from "../src/lib/uncertainty";

function makeHour(
  index: number,
  overrides: Partial<HourlyPoint> = {},
): HourlyPoint {
  const iso = new Date(Date.UTC(2026, 11, 20, 6 + index, 0, 0))
    .toISOString()
    .slice(0, 16);
  return {
    time: iso,
    tempC: -6,
    apparentTempC: -11,
    precipMm: 0,
    snowfallCm: 0,
    snowP10Cm: 0,
    snowP90Cm: 0,
    slr: 12,
    windKph: 15,
    windGustKph: 24,
    windDirDeg: 290,
    snowLineM: 1800,
    freezingLevelM: 2050,
    precipProbPct: 10,
    cloudCoverPct: 80,
    visibilityM: 4000,
    snowQuality: "dry_powder",
    ...overrides,
  };
}

function hoursWithSnow(
  length: number,
  snowByIndex: ReadonlyMap<number, number>,
): HourlyPoint[] {
  return Array.from({ length }, (_, i) =>
    makeHour(i, snowByIndex.has(i) ? { snowfallCm: snowByIndex.get(i)! } : {}),
  );
}

function makeModel(displayName: string, snow24hCm: number): ModelBreakdown {
  return {
    modelId: displayName.toLowerCase(),
    displayName,
    provider: displayName,
    resolutionKm: 10,
    weight: 0.5,
    snow24hCm,
    snow48hCm: snow24hCm * 1.5,
    snow7dCm: snow24hCm * 3,
    initializedAt: "2026-12-20T00:00:00Z",
  };
}

describe("summarizeSnowUncertainty bounds", () => {
  test("clamps inverted ranges onto the median and reports zero spread", () => {
    const summary = summarizeSnowUncertainty(
      { p10Cm: 30, p50Cm: 20, p90Cm: 10 },
      80,
    );
    expect(summary.p10Cm).toBe(20);
    expect(summary.p50Cm).toBe(20);
    expect(summary.p90Cm).toBe(20);
    expect(summary.spreadCm).toBe(0);
  });

  test("treats non-finite bounds as zero and non-finite agreement as zero", () => {
    const summary = summarizeSnowUncertainty(
      { p10Cm: Number.NaN, p50Cm: Number.NaN, p90Cm: Number.NaN },
      Number.NaN,
    );
    expect(summary).toMatchObject({
      p10Cm: 0,
      p50Cm: 0,
      p90Cm: 0,
      spreadCm: 0,
      confidenceTier: "low",
      prob6InPct: 0,
      prob12InPct: 0,
    });
  });

  test("clamps negative bounds to zero", () => {
    const summary = summarizeSnowUncertainty(
      { p10Cm: -5, p50Cm: -3, p90Cm: -1 },
      90,
    );
    expect(summary.p10Cm).toBe(0);
    expect(summary.p50Cm).toBe(0);
    expect(summary.p90Cm).toBe(0);
    expect(summary.prob6InPct).toBe(0);
    expect(summary.prob12InPct).toBe(0);
  });

  test("confidence tiers switch exactly at agreement/spread boundaries", () => {
    const range: SnowRange = { p10Cm: 10, p50Cm: 20, p90Cm: 22 };
    expect(summarizeSnowUncertainty(range, 75).confidenceTier).toBe("high");
    expect(summarizeSnowUncertainty(range, 74).confidenceTier).toBe("moderate");
    expect(summarizeSnowUncertainty(range, 55).confidenceTier).toBe("moderate");
    expect(summarizeSnowUncertainty(range, 54).confidenceTier).toBe("low");
    // Spread just over 12 cm drops a high-agreement range out of "high".
    expect(
      summarizeSnowUncertainty({ p10Cm: 10, p50Cm: 20, p90Cm: 22.1 }, 80)
        .confidenceTier,
    ).toBe("moderate");
  });

  test("small dry ranges earn high confidence at 60% agreement but not below", () => {
    const range: SnowRange = { p10Cm: 0, p50Cm: 1, p90Cm: 4 };
    expect(summarizeSnowUncertainty(range, 60).confidenceTier).toBe("high");
    expect(summarizeSnowUncertainty(range, 59).confidenceTier).toBe("moderate");
  });

  test("exceedance probabilities are ordered and bounded for a normal range", () => {
    const summary = summarizeSnowUncertainty(
      { p10Cm: 10, p50Cm: 20, p90Cm: 30 },
      80,
    );
    expect(summary.prob6InPct).toBe(69);
    expect(summary.prob12InPct).toBe(10);
    expect(summary.prob6InPct).toBeGreaterThanOrEqual(summary.prob12InPct);
    expect(summary.prob6InPct).toBeLessThanOrEqual(100);
    expect(summary.prob12InPct).toBeGreaterThanOrEqual(0);
  });

  test("model divergence note appears only at or above 8 cm between extremes", () => {
    const range: SnowRange = { p10Cm: 10, p50Cm: 20, p90Cm: 30 };
    expect(
      summarizeSnowUncertainty(range, 80, [
        makeModel("A", 28),
        makeModel("B", 20),
      ]).modelDivergenceNote,
    ).toBe("A 28 cm vs B 20 cm");
    expect(
      summarizeSnowUncertainty(range, 80, [
        makeModel("A", 27.9),
        makeModel("B", 20),
      ]).modelDivergenceNote,
    ).toBeNull();
    expect(
      summarizeSnowUncertainty(range, 80, [makeModel("A", 28)])
        .modelDivergenceNote,
    ).toBeNull();
    expect(
      summarizeSnowUncertainty(range, 80, []).modelDivergenceNote,
    ).toBeNull();
    expect(summarizeSnowUncertainty(range, 80).modelDivergenceNote).toBeNull();
  });
});

function makeCorridorPayload(
  overrides: Partial<TravelCorridorPayload> = {},
): TravelCorridorPayload {
  return {
    corridor: {
      id: "little-cottonwood-canyon",
      name: "Little Cottonwood Canyon",
      provider: "udot",
      roadway: "SR-210",
    },
    checkedAt: "2026-12-19T14:00:00.000Z",
    road: {
      status: "unknown",
      observations: [],
      source: { url: "https://udottraffic.utah.gov", updatedAt: null },
    },
    traction: {
      status: "unknown",
      publishedOrder: null,
      source: { url: "https://udottraffic.utah.gov", updatedAt: null },
    },
    closure: {
      status: "unknown",
      events: [],
      source: { url: "https://udottraffic.utah.gov", updatedAt: null },
    },
    alerts: {
      status: "unknown",
      items: [],
      source: { url: "https://udottraffic.utah.gov", updatedAt: null },
    },
    ...overrides,
  };
}

function checkpoint(
  id: string,
  milepost: number,
  code: string,
  fresh = true,
): TravelTractionCheckpoint {
  return {
    id,
    name: id.toUpperCase(),
    direction: "EB",
    milepost,
    code,
    updatedAt: null,
    statusChangedAt: null,
    fresh,
  };
}

describe("travel-corridor checkpoint and order edge cases", () => {
  test("keeps only fresh checkpoints, sorted by milepost and capped at six", () => {
    const vm = deriveTravelCorridorViewModel(
      makeCorridorPayload({
        traction: {
          status: "required",
          publishedOrder: null,
          source: { url: "https://udottraffic.utah.gov", updatedAt: null },
          checkpoints: [
            checkpoint("c3", 30, "R-1"),
            checkpoint("c1", 10, "R-0"),
            checkpoint("c2", 20, "R0"),
            checkpoint("c4", 40, "R-1", false),
            checkpoint("c5", 15, "R-2"),
            checkpoint("c6", 25, "R-1"),
            checkpoint("c7", 35, "R-1"),
            checkpoint("c8", 5, "R-1"),
            checkpoint("c9", 45, "R-1"),
            checkpoint("c10", 50, "R-1"),
          ],
        },
      }),
    );
    expect(vm.checkpoints.map((cp) => cp.id)).toEqual([
      "c8",
      "c1",
      "c5",
      "c2",
      "c6",
      "c3",
    ]);
    expect(vm.checkpoints.map((cp) => cp.isActiveRestriction)).toEqual([
      true,
      false,
      true,
      false,
      true,
      true,
    ]);
  });

  test("normalizes checkpoint codes and treats empty codes as inactive", () => {
    const vm = deriveTravelCorridorViewModel(
      makeCorridorPayload({
        traction: {
          status: "not_required",
          publishedOrder: null,
          source: { url: "https://udottraffic.utah.gov", updatedAt: null },
          checkpoints: [
            checkpoint("lower", 1, " r-1 "),
            checkpoint("blank", 2, "  "),
          ],
        },
      }),
    );
    expect(vm.checkpoints[0]).toMatchObject({
      code: "R-1",
      isActiveRestriction: true,
    });
    expect(vm.checkpoints[1]).toMatchObject({
      code: "",
      isActiveRestriction: false,
    });
  });

  test("humanizes published orders and hides sampled scope without a traction badge", () => {
    const vm = deriveTravelCorridorViewModel(
      makeCorridorPayload({
        traction: {
          status: "not_required",
          publishedOrder: {
            devicesRequired: true,
            type: "4wd_and_chains",
            direction: "eastbound",
          },
          scope: "sampled_checkpoints_only",
          source: { url: "https://udottraffic.utah.gov", updatedAt: null },
        },
      }),
    );
    expect(vm.publishedOrderSummary).toBe("4WD And Chains · eastbound");
    expect(vm.showSampledScope).toBe(true);
    expect(vm.traction).toEqual({
      label: "No Active Traction Order",
      variant: "glacier",
    });
  });

  test("hides sampled scope when traction status is unknown", () => {
    const vm = deriveTravelCorridorViewModel(
      makeCorridorPayload({
        traction: {
          status: "unknown",
          publishedOrder: null,
          scope: "sampled_checkpoints_only",
          source: { url: "https://udottraffic.utah.gov", updatedAt: null },
        },
      }),
    );
    expect(vm.traction).toBeNull();
    expect(vm.showSampledScope).toBe(false);
  });

  test("hides a none published order and maps closure scopes", () => {
    const vm = deriveTravelCorridorViewModel(
      makeCorridorPayload({
        traction: {
          status: "required",
          publishedOrder: {
            devicesRequired: false,
            type: "none",
            direction: null,
          },
          source: { url: "https://udottraffic.utah.gov", updatedAt: null },
        },
        closure: {
          status: "closed",
          events: [
            {
              id: 1,
              scope: "both_directions",
              direction: null,
              updatedAt: null,
            },
            {
              id: 2,
              scope: "directional",
              direction: "eastbound",
              updatedAt: null,
            },
            { id: 3, scope: "unknown", direction: null, updatedAt: null },
          ],
          source: { url: "https://udottraffic.utah.gov", updatedAt: null },
        },
      }),
    );
    expect(vm.publishedOrderSummary).toBeNull();
    expect(vm.closureDetails).toEqual([
      "Full closure (both directions)",
      "Directional closure · eastbound",
      "unknown closure",
    ]);
    expect(vm.hasHazard).toBe(true);
  });

  test("deduplicates a roadway prefix already present in the corridor name", () => {
    const vm = deriveTravelCorridorViewModel(
      makeCorridorPayload({
        corridor: {
          id: "i-70",
          name: "I-70 Vail Pass",
          provider: "cdot",
          roadway: "I-70",
        },
      }),
    );
    expect(vm.corridorHeading).toBe("I-70 Vail Pass");
  });
});

describe("storm-wave boundary cases", () => {
  test("includes a wave totalling exactly 2 cm and drops one at 1.9 cm", () => {
    expect(
      extractStormWaves(
        hoursWithSnow(10, new Map([[3, 2.0]])),
        "America/Denver",
      ),
    ).toHaveLength(1);
    expect(
      extractStormWaves(
        hoursWithSnow(10, new Map([[3, 1.9]])),
        "America/Denver",
      ),
    ).toEqual([]);
  });

  test("treats 0.4 cm/hr as active snow but still requires the 2 cm wave minimum", () => {
    expect(
      extractStormWaves(
        hoursWithSnow(10, new Map([[3, 0.4]])),
        "America/Denver",
      ),
    ).toEqual([]);
    const waves = extractStormWaves(
      hoursWithSnow(
        10,
        new Map([
          [3, 1.0],
          [4, 1.0],
        ]),
      ),
      "America/Denver",
    );
    expect(waves).toHaveLength(1);
    expect(waves[0]!.totalSnowCm).toBe(2);
  });

  test("bridges a 2-hour lull but splits on a 3-hour lull", () => {
    const bridged = extractStormWaves(
      hoursWithSnow(
        20,
        new Map([
          [2, 2],
          [5, 2],
        ]),
      ),
      "America/Denver",
    );
    expect(bridged.map((w) => [w.startIndex, w.endIndex])).toEqual([[2, 5]]);
    const split = extractStormWaves(
      hoursWithSnow(
        20,
        new Map([
          [2, 2],
          [6, 2],
        ]),
      ),
      "America/Denver",
    );
    expect(split.map((w) => [w.startIndex, w.endIndex])).toEqual([
      [2, 2],
      [6, 6],
    ]);
  });

  test("resolves required horizon from the wave end index", () => {
    const horizonAt = (index: number) =>
      extractStormWaves(
        hoursWithSnow(index + 1, new Map([[index, 2]])),
        "America/Denver",
      )[0]!.requiredHorizon;
    expect(horizonAt(23)).toBe("24h");
    expect(horizonAt(24)).toBe("48h");
    expect(horizonAt(48)).toBe("72h");
    expect(horizonAt(72)).toBe("7d");
  });

  test("caps waves at maxWaves and keeps the first peak on ties", () => {
    const hourly = hoursWithSnow(
      40,
      new Map([
        [2, 2],
        [10, 2],
        [20, 2],
        [30, 2],
      ]),
    );
    expect(extractStormWaves(hourly, "America/Denver", 1)).toHaveLength(1);
    expect(extractStormWaves(hourly, "America/Denver", 0)).toEqual([]);
    const tied = extractStormWaves(
      hoursWithSnow(
        10,
        new Map([
          [2, 2],
          [4, 2],
        ]),
      ),
      "America/Denver",
    );
    expect(tied[0]!.peakIndex).toBe(2);
  });

  test("falls back to the peak hour's SLR when no snow-weighted SLR exists", () => {
    // Only snow hour has slr -3: no positive SLR feeds the weighted average,
    // so the fallback must return the peak hour's -3 (not 0 from a weighted
    // average over zero positive contributions).
    const waves = extractStormWaves(
      hoursWithSnow(10, new Map([[3, 2]])).map((pt) =>
        pt.snowfallCm > 0 ? { ...pt, slr: -3 } : pt,
      ),
      "America/Denver",
    );
    expect(waves[0]!.avgSlr).toBe(-3);
  });

  test("classifyBandPhase switches exactly at the 150 m and temperature edges", () => {
    expect(classifyBandPhase(2650, 2500, 5)).toBe("snow");
    expect(classifyBandPhase(2649, 2500, 5)).toBe("snow-line");
    expect(classifyBandPhase(2350, 2500, 5)).toBe("snow-line");
    expect(classifyBandPhase(2349, 2500, 5)).toBe("mix-risk");
    expect(classifyBandPhase(2000, 2500, -1.5)).toBe("snow");
    expect(classifyBandPhase(2000, 2500, 1.0)).toBe("snow-line");
    expect(classifyBandPhase(2000, 2500, 1.1)).toBe("mix-risk");
  });
});
