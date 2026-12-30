import { describe, expect, test } from "bun:test";
import type { AlertsSource } from "../src/lib/data-source";
import { getFixtureAlerts, getFixtureCompare, getFixtureForecast, getFixtureObservations } from "../src/lib/fixtures";
import {
  POWDER_ALERT_PRESETS,
  findMatchingPowderPreset,
  previewPowderAlertMatches,
} from "../src/lib/powder-alert-presets";
import { buildTelemetryGlance } from "../src/lib/telemetry-summary";

describe("powder-alert-presets", () => {
  test("findMatchingPowderPreset matches built-in presets and returns null for custom thresholds", () => {
    for (const preset of POWDER_ALERT_PRESETS) {
      expect(findMatchingPowderPreset(preset.minSnow24hCm, preset.minPowderScore)).toBe(preset.id);
    }
    expect(findMatchingPowderPreset(20, 8.5)).toBeNull();
  });

  test("previewPowderAlertMatches evaluates any-resort and single-resort draft rules", () => {
    const items = getFixtureCompare();
    const anyMatches = previewPowderAlertMatches(items, {
      resortSlug: null,
      minSnow24hCm: 5,
      minPowderScore: 5,
    });
    expect(anyMatches.count).toBeGreaterThan(0);
    expect(anyMatches.sampleNames.length).toBeLessThanOrEqual(2);
    expect(anyMatches.sampleNames.length + anyMatches.remainingCount).toBe(anyMatches.count);

    const first = items[0];
    if (!first) throw new Error("Expected fixture compare items");
    const single = previewPowderAlertMatches(items, {
      resortSlug: first.slug,
      minSnow24hCm: 0,
      minPowderScore: 0,
    });
    expect(single.count).toBe(1);
    expect(single.sampleNames).toEqual([first.name]);
    expect(single.remainingCount).toBe(0);

    expect(
      previewPowderAlertMatches([], {
        resortSlug: null,
        minSnow24hCm: 10,
        minPowderScore: 7,
      }),
    ).toEqual({ count: 0, sampleNames: [], remainingCount: 0 });
  });
});

describe("buildTelemetryGlance", () => {
  const forecast = getFixtureForecast("alta");
  const band = forecast.bands.mid;
  const observations = getFixtureObservations("alta");
  const fixtureAlerts = getFixtureAlerts("alta");

  test("builds four live telemetry glance cards when stations and alerts are present", () => {
    const alerts: AlertsSource = {
      state: "current",
      alerts: fixtureAlerts.alerts,
      lastCheckedAt: null,
    };
    const items = buildTelemetryGlance({
      forecast,
      band,
      unit: "imperial",
      observations,
      observationsLoading: false,
      observationsError: false,
      alerts,
      totalSwe48hMm: 38,
      peakGust48hKph: 62,
    });

    expect(items.map((item) => item.tab)).toEqual(["models", "snowpack", "wind", "physics"]);
    expect(items[0]?.primary).toContain("NWP");
    expect(items[1]?.secondary).toContain("live station");
    expect(items[2]?.tone).toBe("rose");
    expect(items[2]?.secondary).toContain("active advisory");
    expect(items[3]?.secondary).toContain("SLR");
  });

  test("stays fail-closed when SNOTEL observations or NWS alerts are loading, offline, or silent", () => {
    const loadingAlerts: AlertsSource = { state: "loading", alerts: [], lastCheckedAt: null };
    const loadingItems = buildTelemetryGlance({
      forecast,
      band,
      unit: "metric",
      observations: undefined,
      observationsLoading: true,
      observationsError: false,
      alerts: loadingAlerts,
      totalSwe48hMm: 12,
      peakGust48hKph: 30,
    });
    expect(loadingItems[1]?.secondary).toBe("Checking SNOTEL…");
    expect(loadingItems[2]?.secondary).toBe("Checking NWS…");

    const offlineAlerts: AlertsSource = { state: "unavailable", alerts: [], lastCheckedAt: null };
    const offlineItems = buildTelemetryGlance({
      forecast,
      band,
      unit: "metric",
      observations: {
        ...observations,
        stations: [],
        unavailableStations: [{ stationId: "1308", stationName: "Atwater" }],
      },
      observationsLoading: false,
      observationsError: false,
      alerts: offlineAlerts,
      totalSwe48hMm: 12,
      peakGust48hKph: 30,
    });
    expect(offlineItems[1]?.secondary).toBe("Stations silent");
    expect(offlineItems[2]?.secondary).toBe("NWS feed offline");

    const notCoveredAlerts: AlertsSource = { state: "not_covered", alerts: [], lastCheckedAt: null };
    const foreignItems = buildTelemetryGlance({
      forecast,
      band,
      unit: "metric",
      observations: { ...observations, stations: [], unavailableStations: [] },
      observationsLoading: false,
      observationsError: true,
      alerts: notCoveredAlerts,
      totalSwe48hMm: 12,
      peakGust48hKph: 30,
    });
    expect(foreignItems[1]?.secondary).toBe("SNOTEL feed offline");
    expect(foreignItems[2]?.secondary).toContain("Hold risk:");
  });
});
