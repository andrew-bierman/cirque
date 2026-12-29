import { describe, expect, test } from "bun:test";
import { getResortBySlug } from "@cirque/contracts";
import type { HourlyPoint } from "@cirque/contracts";
import { getFixtureForecast } from "../src/lib/fixtures";
import {
  classifyBandPhase,
  deriveElevationBandBreakdown,
  extractStormWaves,
} from "../src/lib/storm-intelligence";

function makeHour(index: number, overrides: Partial<HourlyPoint> = {}): HourlyPoint {
  const iso = new Date(Date.UTC(2026, 11, 20, 6 + index, 0, 0)).toISOString().slice(0, 16);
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

describe("storm-intelligence", () => {
  test("extractStormWaves clusters contiguous snow, bridges <=2h lulls, and splits distinct waves", () => {
    const hourly: HourlyPoint[] = Array.from({ length: 60 }, (_, idx) => {
      // Wave 1: hours 2..4 + 2h lull (5..6) + hours 7..8 -> bridged into one wave
      if (idx === 2) return makeHour(idx, { snowfallCm: 1.5, snowP10Cm: 0.9, snowP90Cm: 2.2, slr: 11, windGustKph: 35, snowLineM: 1900 });
      if (idx === 3) return makeHour(idx, { snowfallCm: 3.4, snowP10Cm: 2.1, snowP90Cm: 4.8, slr: 14, windGustKph: 48, snowLineM: 1700 });
      if (idx === 4) return makeHour(idx, { snowfallCm: 1.6, snowP10Cm: 1.0, snowP90Cm: 2.4, slr: 13, windGustKph: 40, snowLineM: 1750 });
      if (idx === 7) return makeHour(idx, { snowfallCm: 1.1, snowP10Cm: 0.6, snowP90Cm: 1.7, slr: 12, windGustKph: 30, snowLineM: 1800 });
      if (idx === 8) return makeHour(idx, { snowfallCm: 0.8, snowP10Cm: 0.4, snowP90Cm: 1.3, slr: 12, windGustKph: 28, snowLineM: 1820 });
      // Trace flurry at hour 16 (under 2 cm total -> filtered out)
      if (idx === 16) return makeHour(idx, { snowfallCm: 0.9, snowP10Cm: 0.4, snowP90Cm: 1.4, slr: 10 });
      // Wave 2: hours 30..32 (requires 48h horizon)
      if (idx === 30) return makeHour(idx, { snowfallCm: 2.0, snowP10Cm: 1.2, snowP90Cm: 3.0, slr: 15, windGustKph: 52, snowLineM: 1600 });
      if (idx === 31) return makeHour(idx, { snowfallCm: 4.2, snowP10Cm: 2.8, snowP90Cm: 5.9, slr: 16, windGustKph: 61, snowLineM: 1550 });
      if (idx === 32) return makeHour(idx, { snowfallCm: 1.8, snowP10Cm: 1.0, snowP90Cm: 2.6, slr: 15, windGustKph: 44, snowLineM: 1650 });
      return makeHour(idx);
    });

    const waves = extractStormWaves(hourly, "America/Denver");
    expect(waves).toHaveLength(2);

    const [wave1, wave2] = waves;
    expect(wave1).toBeDefined();
    expect(wave1!.index).toBe(1);
    expect(wave1!.startIndex).toBe(2);
    expect(wave1!.endIndex).toBe(8);
    expect(wave1!.peakIndex).toBe(3);
    expect(wave1!.durationHours).toBe(7);
    expect(wave1!.totalSnowCm).toBe(8.4);
    expect(wave1!.peakRateCmHr).toBe(3.4);
    expect(wave1!.maxGustKph).toBe(48);
    expect(wave1!.minSnowLineM).toBe(1700);
    expect(wave1!.maxSnowLineM).toBe(1900);
    expect(wave1!.requiredHorizon).toBe("24h");
    expect(wave1!.windowLabel).toContain("Today");

    expect(wave2).toBeDefined();
    expect(wave2!.index).toBe(2);
    expect(wave2!.startIndex).toBe(30);
    expect(wave2!.endIndex).toBe(32);
    expect(wave2!.peakIndex).toBe(31);
    expect(wave2!.totalSnowCm).toBe(8.0);
    expect(wave2!.requiredHorizon).toBe("48h");
  });

  test("extractStormWaves returns empty list for dry forecasts", () => {
    const dry = Array.from({ length: 24 }, (_, idx) => makeHour(idx, { snowfallCm: 0.1 }));
    expect(extractStormWaves(dry, "America/Denver")).toEqual([]);
  });

  test("classifyBandPhase distinguishes all-snow, near snow line, and mix-risk bands", () => {
    expect(classifyBandPhase(3100, 2500, -4)).toBe("snow");
    expect(classifyBandPhase(2550, 2500, 0.2)).toBe("snow-line");
    expect(classifyBandPhase(2100, 2500, 2.8)).toBe("mix-risk");
    // Cold temperature still keeps snow even near nominal snow line
    expect(classifyBandPhase(2450, 2500, -2.5)).toBe("snow");
  });

  test("deriveElevationBandBreakdown computes proportional 24h bars and phase statuses across Base/Mid/Summit", () => {
    const resort = getResortBySlug("alta")!;
    const forecast = getFixtureForecast("alta");
    const breakdown = deriveElevationBandBreakdown(resort, forecast, resort.bands.base.elevationM + 350);

    expect(breakdown.map((b) => b.bandKey)).toEqual(["base", "mid", "summit"]);
    expect(breakdown[2]!.relativeSnow24hPct).toBe(100);
    expect(breakdown[0]!.elevationM).toBe(resort.bands.base.elevationM);
    expect(breakdown[2]!.elevationM).toBe(resort.bands.summit.elevationM);
    expect(breakdown[0]!.snowLineDeltaM).toBe(-350);
  });
});
