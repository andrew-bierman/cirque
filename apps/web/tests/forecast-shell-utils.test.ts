import { describe, expect, it } from "bun:test";
import { RESORTS_CATALOG, type WeatherAlert } from "@cirque/contracts";
import type { AlertsSource } from "../src/lib/data-source";
import {
  areAlertsSourcesEqual,
  computeTelemetryWindowStats,
  resolveActiveResort,
} from "../src/lib/forecast-shell-utils";

function makeHour(precipMm: number, windGustKph: number, freezingLevelM: number) {
  return {
    time: "2026-12-20T00:00",
    tempC: -5,
    apparentTempC: -11,
    precipMm,
    snowfallCm: precipMm,
    snowP10Cm: precipMm * 0.7,
    snowP90Cm: precipMm * 1.3,
    slr: 12,
    windKph: windGustKph * 0.7,
    windGustKph,
    windDirDeg: 290,
    freezingLevelM,
    snowLineM: freezingLevelM - 150,
    precipProbPct: 80,
    cloudCoverPct: 90,
    visibilityM: 1200,
    snowQuality: "dry_powder" as const,
  };
}

describe("forecast shell memoization and lookup helpers", () => {
  it("computes 48h telemetry stats in a single pass without slicing past 48 hours", () => {
    expect(
      computeTelemetryWindowStats({ hourly: [], currentWindKph: 18, elevationM: 2900 }),
    ).toEqual({
      totalSwe48hMm: 0,
      peakGust48hKph: 18,
      minFreezeM: 2900,
      maxFreezeM: 2900,
    });

    const hourly = Array.from({ length: 72 }, (_, idx) =>
      // Hour 60 has an extreme outlier that must NOT affect the 48h window.
      idx === 60 ? makeHour(99, 150, 500) : makeHour(1, 20 + idx, 1800 + idx * 10),
    );
    const stats = computeTelemetryWindowStats({
      hourly,
      currentWindKph: 15,
      elevationM: 2900,
    });
    expect(stats.totalSwe48hMm).toBe(48);
    expect(stats.peakGust48hKph).toBe(67);
    expect(stats.minFreezeM).toBe(1800);
    expect(stats.maxFreezeM).toBe(2270);
  });

  it("compares AlertsSource by value and alert element identity", () => {
    const alertA: WeatherAlert = {
      id: "a1",
      event: "Winter Storm Warning",
      severity: "severe",
      headline: "Heavy snow",
      description: "Snow expected",
      startsAt: "2026-12-20T00:00:00Z",
      expiresAt: "2026-12-21T00:00:00Z",
      source: "NWS",
    };
    const a: AlertsSource = { state: "current", alerts: [alertA], lastCheckedAt: null };
    const b: AlertsSource = { state: "current", alerts: [alertA], lastCheckedAt: null };
    const c: AlertsSource = { state: "unavailable", alerts: [alertA], lastCheckedAt: "2026-12-20T00:00:00Z" };
    const d: AlertsSource = { state: "current", alerts: [], lastCheckedAt: null };

    expect(areAlertsSourcesEqual(a, b)).toBe(true);
    expect(areAlertsSourcesEqual(a, c)).toBe(false);
    expect(areAlertsSourcesEqual(a, d)).toBe(false);
  });

  it("resolves active resort via O(1) catalog path and live override list", () => {
    const alta = resolveActiveResort(RESORTS_CATALOG, "alta");
    expect(alta.slug).toBe("alta");

    const fallback = resolveActiveResort(RESORTS_CATALOG, "nonexistent-slug");
    expect(fallback.slug).toBe(RESORTS_CATALOG[0]!.slug);

    const custom = { ...alta, name: "Alta Custom" };
    expect(resolveActiveResort([custom], "alta").name).toBe("Alta Custom");
  });
});
