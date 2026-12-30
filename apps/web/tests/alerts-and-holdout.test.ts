import { describe, expect, test } from "bun:test";
import type { WeatherAlert } from "@cirque/contracts";
import {
  formatAlertCountdown,
  formatAlertExpiry,
  sortWeatherAlertsBySeverity,
} from "../src/lib/alerts-format";
import {
  computeBaselineImprovementPct,
  computeHoldoutBarWidthPct,
  sortHoldoutLeaderboard,
} from "../src/lib/holdout-utils";
import { ML_HOLDOUT_LEADERBOARD } from "../src/lib/ml-holdout-data";

function makeAlert(overrides: Partial<WeatherAlert>): WeatherAlert {
  return {
    id: "alert-1",
    event: "Winter Weather Advisory",
    severity: "moderate",
    headline: "Snow expected",
    description: "Details",
    startsAt: "2026-12-29T12:00:00Z",
    expiresAt: "2026-12-29T20:00:00Z",
    source: "NWS",
    ...overrides,
  };
}

describe("alerts-format", () => {
  test("sortWeatherAlertsBySeverity places extreme and severe warnings ahead of moderate/minor", () => {
    const sorted = sortWeatherAlertsBySeverity([
      makeAlert({ id: "minor-1", severity: "minor", expiresAt: "2026-12-29T15:00:00Z" }),
      makeAlert({ id: "severe-late", severity: "severe", expiresAt: "2026-12-30T00:00:00Z" }),
      makeAlert({ id: "extreme-1", severity: "extreme", expiresAt: "2026-12-29T22:00:00Z" }),
      makeAlert({ id: "severe-early", severity: "severe", expiresAt: "2026-12-29T18:00:00Z" }),
    ]);

    expect(sorted.map((a) => a.id)).toEqual([
      "extreme-1",
      "severe-early",
      "severe-late",
      "minor-1",
    ]);
  });

  test("formatAlertCountdown reports upcoming starts, remaining durations, and null when unhydrated or expired", () => {
    const alert = makeAlert({
      startsAt: "2026-12-29T14:00:00Z",
      expiresAt: "2026-12-29T18:30:00Z",
    });

    expect(formatAlertCountdown(alert, null)).toBeNull();
    expect(formatAlertCountdown(alert, Date.parse("2026-12-29T12:00:00Z"))).toBe("Starts in 2h");
    expect(formatAlertCountdown(alert, Date.parse("2026-12-29T15:15:00Z"))).toBe("3h 15m left");
    expect(formatAlertCountdown(alert, Date.parse("2026-12-29T18:05:00Z"))).toBe("25m left");
    expect(formatAlertCountdown(alert, Date.parse("2026-12-29T19:00:00Z"))).toBeNull();
  });

  test("formatAlertExpiry formats valid timestamps using cached timezone formatters and falls back safely", () => {
    expect(formatAlertExpiry("")).toBeNull();
    expect(formatAlertExpiry("not-a-timestamp")).toBeNull();

    const first = formatAlertExpiry("2026-12-29T20:30:00Z", "America/Denver");
    const second = formatAlertExpiry("2026-12-29T20:30:00Z", "America/Denver");
    expect(first).toBeTruthy();
    expect(second).toBe(first);

    // Invalid timezone falls back to ISO prefix without throwing
    expect(formatAlertExpiry("2026-12-29T20:30:00Z", "Not/A_Zone")).toBe("2026-12-29 20:30");
    expect(formatAlertExpiry("2026-12-29T20:30:00Z", "Not/A_Zone")).toBe("2026-12-29 20:30");
  });
});

describe("holdout-utils", () => {
  test("sortHoldoutLeaderboard sorts by CRPS, MAE, and proximity to 80% coverage", () => {
    const byCrps = sortHoldoutLeaderboard(ML_HOLDOUT_LEADERBOARD, "crps");
    expect(byCrps[0]?.crpsCm).toBeLessThanOrEqual(byCrps[byCrps.length - 1]?.crpsCm ?? 0);

    const byMae = sortHoldoutLeaderboard(ML_HOLDOUT_LEADERBOARD, "mae");
    expect(byMae[0]?.maeCm).toBeLessThanOrEqual(byMae[byMae.length - 1]?.maeCm ?? 0);

    const byCov = sortHoldoutLeaderboard(ML_HOLDOUT_LEADERBOARD, "coverage");
    const firstDist = Math.abs((byCov[0]?.coverage80Pct ?? 0) - 80);
    const lastDist = Math.abs((byCov[byCov.length - 1]?.coverage80Pct ?? 0) - 80);
    expect(firstDist).toBeLessThanOrEqual(lastDist);
  });

  test("computeHoldoutBarWidthPct and computeBaselineImprovementPct handle normal and invalid inputs", () => {
    expect(computeHoldoutBarWidthPct(2.88, 5.76)).toBe(50);
    expect(computeHoldoutBarWidthPct(5.76, 5.76)).toBe(100);
    expect(computeHoldoutBarWidthPct(2, 0)).toBe(0);

    expect(computeBaselineImprovementPct(2.88, 5.76)).toBe(50);
    expect(computeBaselineImprovementPct(5.76, 5.76)).toBe(0);
    expect(computeBaselineImprovementPct(2.88, 0)).toBeNull();
  });
});
