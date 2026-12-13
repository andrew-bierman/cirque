import { describe, expect, it } from "bun:test";
import type { HourlyPoint } from "@cirque/contracts";
import { computeSummerMetrics } from "../src/pipeline/physics";

function makeHourlyPoint(
  hour: number,
  overrides: Partial<HourlyPoint> = {},
): HourlyPoint {
  const hh = String(hour).padStart(2, "0");
  return {
    time: `2026-07-15T${hh}:00:00Z`,
    tempC: 14,
    apparentTempC: 13,
    precipMm: 0,
    snowfallCm: 0,
    snowP10Cm: 0,
    snowP90Cm: 0,
    slr: 10,
    windKph: 12,
    windGustKph: 20,
    windDirDeg: 270,
    freezingLevelM: 4200,
    snowLineM: 4000,
    precipProbPct: 10,
    cloudCoverPct: 20,
    visibilityM: 20000,
    snowQuality: "dry",
    ...overrides,
  };
}

describe("computeSummerMetrics", () => {
  it("returns Dry Alpine and low lightning risk for clear summer conditions", () => {
    const hours = Array.from({ length: 24 }, (_, h) => makeHourlyPoint(h));
    const metrics = computeSummerMetrics(hours);

    expect(metrics.trailCondition).toBe("Dry Alpine");
    expect(metrics.lightningRisk).toBe("low");
    expect(metrics.convectiveWindow).toBe("Clear / Low afternoon risk");
    expect(metrics.precip24hMm).toBe(0);
    expect(metrics.peakGust24hKph).toBe(20);
    expect(metrics.trailScore).toBe(10);
  });

  it("detects moderate convective afternoon risk and Wet / Muddy trails", () => {
    const hours = Array.from({ length: 24 }, (_, h) =>
      h >= 13 && h <= 16
        ? makeHourlyPoint(h, {
            precipMm: 1.5,
            precipProbPct: 55,
            cloudCoverPct: 80,
            windGustKph: 35,
          })
        : makeHourlyPoint(h),
    );
    const metrics = computeSummerMetrics(hours);

    expect(metrics.lightningRisk).toBe("moderate");
    expect(metrics.trailCondition).toBe("Wet / Muddy");
    expect(metrics.convectiveWindow).toBe("13:00–17:00");
    expect(metrics.precip24hMm).toBe(6);
    expect(metrics.trailScore).toBeLessThan(8.5);
    expect(metrics.trailScore).toBeGreaterThan(4);
  });

  it("detects Stormy and high lightning risk for heavy afternoon storms", () => {
    const hours = Array.from({ length: 24 }, (_, h) =>
      h >= 14 && h <= 16
        ? makeHourlyPoint(h, {
            precipMm: 6.5,
            precipProbPct: 85,
            cloudCoverPct: 95,
            windGustKph: 72,
          })
        : makeHourlyPoint(h),
    );
    const metrics = computeSummerMetrics(hours);

    expect(metrics.lightningRisk).toBe("high");
    expect(metrics.trailCondition).toBe("Stormy");
    expect(metrics.convectiveWindow).toBe("14:00–17:00");
    expect(metrics.peakGust24hKph).toBe(72);
    expect(metrics.trailScore).toBeLessThan(4);
  });

  it("detects High-Alpine Snowpack when freezing temperatures or snow persist", () => {
    const hours = Array.from({ length: 24 }, (_, h) =>
      makeHourlyPoint(h, {
        tempC: 0.5,
        snowfallCm: h < 4 ? 1.0 : 0,
        precipMm: h < 4 ? 0.5 : 0,
      }),
    );
    const metrics = computeSummerMetrics(hours);

    expect(metrics.trailCondition).toBe("High-Alpine Snowpack");
    expect(metrics.lightningRisk).toBe("low");
  });
});
