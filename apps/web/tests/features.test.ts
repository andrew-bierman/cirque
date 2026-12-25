import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { type BandForecast, type CompareResortItem, RESORTS_CATALOG } from "@cirque/contracts";
import { createStore } from "jotai";
import { getAlertSeverityTone, isSevereAlertSeverity } from "../src/lib/alert-severity";
import { isChunkLoadError } from "../src/lib/chunk-reload";
import {
  formatAscentElevation,
  formatAscentElevationRange,
  getElevationChapters,
} from "../src/lib/use-elevation-ascent";
import {
  corridorIdForResort,
  hasVerifiedTravelData,
} from "../src/lib/travel-corridor";
import {
  POWDER_THRESHOLD_OPTIONS,
  filterCompareItems,
  getPowderThresholdLabel,
} from "../src/lib/compare-utils";
import { mergeDashboardResorts, sortDashboardResorts } from "../src/lib/dashboard-utils";
import { isKnownForecastRouteSlug, isKnownMapRouteSlug } from "../src/lib/forecast-route";
import { ML_HOLDOUT_LEADERBOARD } from "../src/lib/ml-holdout-data";
import {
  copyForecastUrl,
  getStormSlabAdvisory,
} from "../src/lib/resort-header-utils";
import { getFixtureCompare, getFixtureForecast } from "../src/lib/fixtures";
import {
  DEFAULT_DASHBOARD_STORAGE_KEY,
  loadDefaultToDashboard,
  saveDefaultToDashboard,
} from "../src/lib/preferences";
import {
  createDefaultToDashboardStorage,
  defaultToDashboardAtom,
} from "../src/lib/store";

function cloneBand(band: BandForecast): BandForecast {
  return structuredClone(band);
}

describe("getStormSlabAdvisory", () => {
  test("stays inactive when 24h snow is >= 30 cm but wind is below 40 kph", () => {
    const altaMid = getFixtureForecast("alta").bands.mid;
    const advisory = getStormSlabAdvisory(altaMid);
    expect(advisory.snow24hCm).toBeGreaterThanOrEqual(30);
    expect(advisory.maxWind24hKph).toBeLessThan(40);
    expect(advisory.active).toBe(false);
  });

  test("activates when 24h snow >= 30 cm and 24h max wind >= 40 kph", () => {
    const whistlerMid = getFixtureForecast("whistler-blackcomb").bands.mid;
    const advisory = getStormSlabAdvisory(whistlerMid);
    expect(advisory.snow24hCm).toBeGreaterThanOrEqual(30);
    expect(advisory.maxWind24hKph).toBeGreaterThanOrEqual(40);
    expect(advisory.active).toBe(true);
  });

  test("stays inactive when wind >= 40 kph but 24h snow < 30 cm", () => {
    const band = cloneBand(getFixtureForecast("alta").bands.mid);
    band.snow24h.p50Cm = 29;
    band.currentWindKph = 52;
    const advisory = getStormSlabAdvisory(band);
    expect(advisory.active).toBe(false);
  });

  test("ignores hourly wind spikes beyond the first 24 hours", () => {
    const band = cloneBand(getFixtureForecast("alta").bands.mid);
    band.snow24h.p50Cm = 35;
    band.currentWindKph = 20;
    if (band.daily[0]) {
      band.daily[0].windMaxKph = 25;
    }
    band.hourly = band.hourly.map((pt, idx) => ({
      ...pt,
      windKph: idx < 24 ? 25 : 65,
    }));
    const advisory = getStormSlabAdvisory(band);
    expect(advisory.maxWind24hKph).toBe(25);
    expect(advisory.active).toBe(false);
  });
});

describe("copyForecastUrl", () => {
  test("returns false for empty URL", async () => {
    expect(await copyForecastUrl("")).toBe(false);
  });

  test("uses navigator.clipboard.writeText when available", async () => {
    const originalNavigator = globalThis.navigator;
    let written = "";
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: {
        clipboard: {
          writeText: async (text: string) => {
            written = text;
          },
        },
      },
    });

    try {
      const ok = await copyForecastUrl("https://cirque.ski/forecast/alta");
      expect(ok).toBe(true);
      expect(written).toBe("https://cirque.ski/forecast/alta");
    } finally {
      Object.defineProperty(globalThis, "navigator", {
        configurable: true,
        value: originalNavigator,
      });
    }
  });

  test("fails gracefully when clipboard API throws and document is unavailable", async () => {
    const originalNavigator = globalThis.navigator;
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: {
        clipboard: {
          writeText: async () => {
            throw new Error("Permission denied");
          },
        },
      },
    });

    try {
      const ok = await copyForecastUrl("https://cirque.ski/forecast/alta");
      expect(ok).toBe(false);
    } finally {
      Object.defineProperty(globalThis, "navigator", {
        configurable: true,
        value: originalNavigator,
      });
    }
  });
});

describe("CompareView powder threshold filter", () => {
  const baseItem = getFixtureCompare()[0] as CompareResortItem;
  const sampleItems: CompareResortItem[] = [
    { ...baseItem, slug: "alta", name: "Alta Ski Area", country: "US", snow48h: { p10Cm: 30, p50Cm: 42, p90Cm: 55 } },
    { ...baseItem, slug: "chamonix", name: "Chamonix-Mont-Blanc", country: "FR", snow48h: { p10Cm: 14, p50Cm: 20, p90Cm: 28 } },
    { ...baseItem, slug: "niseko", name: "Niseko United", country: "JP", snow48h: { p10Cm: 5, p50Cm: 9, p90Cm: 14 } },
  ];

  test("filters by 48h snow thresholds across all, 6in (15cm+), and 12in (30cm+)", () => {
    const emptySaved = new Set<string>();
    expect(filterCompareItems(sampleItems, "all", "all", emptySaved).map((i) => i.slug)).toEqual([
      "alta",
      "chamonix",
      "niseko",
    ]);
    expect(filterCompareItems(sampleItems, "all", "6in", emptySaved).map((i) => i.slug)).toEqual([
      "alta",
      "chamonix",
    ]);
    expect(filterCompareItems(sampleItems, "all", "12in", emptySaved).map((i) => i.slug)).toEqual([
      "alta",
    ]);
  });

  test("combines threshold filter with region and saved filters", () => {
    const saved = new Set(["chamonix", "niseko"]);
    expect(filterCompareItems(sampleItems, "saved", "6in", saved).map((i) => i.slug)).toEqual([
      "chamonix",
    ]);
    expect(filterCompareItems(sampleItems, "europe", "12in", saved)).toEqual([]);
  });

  test("renders imperial and metric labels correctly", () => {
    expect(POWDER_THRESHOLD_OPTIONS.map((o) => getPowderThresholdLabel(o, "imperial"))).toEqual([
      "All",
      '6"+',
      '12"+',
    ]);
    expect(POWDER_THRESHOLD_OPTIONS.map((o) => getPowderThresholdLabel(o, "metric"))).toEqual([
      "All",
      "15cm+",
      "30cm+",
    ]);
  });
});

describe("Dashboard preferences and rankings", () => {
  test("persists cirque:default-dashboard in Storage", () => {
    const map = new Map<string, string>();
    const storage = {
      get length() {
        return map.size;
      },
      clear: () => map.clear(),
      key: (i: number) => Array.from(map.keys())[i] ?? null,
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => {
        map.set(k, v);
      },
      removeItem: (k: string) => {
        map.delete(k);
      },
    } as Storage;

    expect(DEFAULT_DASHBOARD_STORAGE_KEY).toBe("cirque:default-dashboard");
    expect(loadDefaultToDashboard(storage)).toBe(false);

    saveDefaultToDashboard(true, storage);
    expect(map.get("cirque:default-dashboard")).toBe("true");
    expect(loadDefaultToDashboard(storage)).toBe(true);

    saveDefaultToDashboard(false, storage);
    expect(loadDefaultToDashboard(storage)).toBe(false);
  });

  test("sorts dashboard resorts across 48h, 24h, 7d, and powderScore", () => {
    const items = getFixtureCompare().slice(0, 4);
    const by48h = sortDashboardResorts(items, "snow48h");
    expect(by48h[0]?.snow48h.p50Cm).toBeGreaterThanOrEqual(by48h[1]?.snow48h.p50Cm ?? 0);

    const by24h = sortDashboardResorts(items, "snow24h");
    expect(by24h[0]?.snow24h.p50Cm).toBeGreaterThanOrEqual(by24h[1]?.snow24h.p50Cm ?? 0);

    const by7d = sortDashboardResorts(items, "snow7d");
    expect(by7d[0]?.snow7d.p50Cm).toBeGreaterThanOrEqual(by7d[1]?.snow7d.p50Cm ?? 0);

    const byScore = sortDashboardResorts(items, "powderScore");
    expect(byScore[0]?.powderScore).toBeGreaterThanOrEqual(byScore[1]?.powderScore ?? 0);
  });

  test("ML holdout leaderboard includes all 4 benchmark models with canonical metrics", () => {
    expect(ML_HOLDOUT_LEADERBOARD).toHaveLength(4);
    const byId = new Map(ML_HOLDOUT_LEADERBOARD.map((m) => [m.id, m]));
    expect(byId.get("pytorch-quantile-mlp")).toMatchObject({
      modelName: "Cirque-3.0-Edge-CONUS (Mondrian, 506-Stn 2025–26)",
      tag: "Best MAE & CRPS",
      bestMetric: "both",
      maeCm: 4.29,
      crpsCm: 2.70,
      coverage80Pct: 80.4,
      brier12In: 0.0241,
    });
    expect(byId.get("catboost-multiquantile")).toMatchObject({
      tag: "Tree Ensemble",
      bestMetric: null,
      maeCm: 4.43,
      crpsCm: 3.33,
      brier12In: 0.0256,
    });
    const lowestMae = Math.min(...ML_HOLDOUT_LEADERBOARD.map((m) => m.maeCm));
    for (const entry of ML_HOLDOUT_LEADERBOARD) {
      if (entry.tag.includes("Best MAE")) {
        expect(entry.maeCm).toBe(lowestMae);
      }
    }
    expect(byId.get("global-quantile-mlp")).toMatchObject({
      modelName: "Cirque-3.0-Edge-Global (ARCO-ERA5, 286-Stn)",
      maeCm: 4.75,
      crpsCm: 3.15,
      coverage80Pct: 81.6,
    });
    expect(byId.get("hrrr-3km-raw")).toMatchObject({
      maeCm: 7.19,
      crpsCm: 5.76,
      coverage80Pct: 21.6,
    });
  });
});

describe("isChunkLoadError", () => {
  test("matches stale-deploy chunk and dynamic module import errors", () => {
    expect(
      isChunkLoadError(
        new TypeError("Failed to fetch dynamically imported module: https://cirque.ski/assets/DashboardView-abc.js"),
      ),
    ).toBe(true);
    expect(isChunkLoadError(new Error("Importing a module script failed."))).toBe(true);
    expect(isChunkLoadError(new Error("Loading chunk 42 failed"))).toBe(true);
    expect(isChunkLoadError("Failed to fetch dynamically imported module")).toBe(true);
  });

  test("returns false for unrelated errors and non-error values", () => {
    expect(isChunkLoadError(new Error("Network timeout"))).toBe(false);
    expect(isChunkLoadError(null)).toBe(false);
    expect(isChunkLoadError(undefined)).toBe(false);
    expect(isChunkLoadError(404)).toBe(false);
  });
});

describe("corridorIdForResort", () => {
  test("maps verified Utah and Tahoe resorts to supported corridors and returns null otherwise", () => {
    expect(corridorIdForResort("alta")).toBe("little-cottonwood-canyon");
    expect(corridorIdForResort("snowbird")).toBe("little-cottonwood-canyon");
    expect(corridorIdForResort("brighton")).toBe("big-cottonwood-canyon");
    expect(corridorIdForResort("solitude")).toBe("big-cottonwood-canyon");
    expect(corridorIdForResort("palisades-tahoe")).toBe("donner-pass-i80");
    expect(corridorIdForResort("jackson-hole")).toBeNull();
  });

  test("hasVerifiedTravelData hides all-unknown feeds and allows verified observations/orders", () => {
    const base = {
      corridor: {
        id: "little-cottonwood-canyon",
        name: "Little Cottonwood Canyon",
        provider: "udot",
        roadway: "SR-210",
      },
      checkedAt: "2026-12-15T18:00:00Z",
      road: {
        status: "unknown" as const,
        observations: [],
        source: { url: "https://www.udottraffic.utah.gov", updatedAt: null },
        reason: "no_qualified_keyless_feed",
      },
      traction: {
        status: "unknown" as const,
        publishedOrder: null,
        source: { url: "https://www.udottraffic.utah.gov", updatedAt: null },
        reason: "no_qualified_keyless_feed",
      },
      closure: {
        status: "unknown" as const,
        events: [],
        source: { url: "https://www.udottraffic.utah.gov", updatedAt: null },
        reason: "no_qualified_keyless_feed",
      },
      alerts: {
        status: "unknown" as const,
        items: [],
        source: { url: "https://www.udottraffic.utah.gov", updatedAt: null },
        reason: "no_qualified_keyless_feed",
      },
    };
    expect(hasVerifiedTravelData(base)).toBe(false);
    expect(
      hasVerifiedTravelData({
        ...base,
        traction: { ...base.traction, status: "required" },
      }),
    ).toBe(true);
    expect(
      hasVerifiedTravelData({
        ...base,
        road: {
          ...base.road,
          status: "reported",
          observations: [
            {
              segment: "SR-210",
              condition: "Snow Packed",
              weather: "Snowing",
              restriction: null,
              updatedAt: "2026-12-15T17:55:00Z",
            },
          ],
        },
      }),
    ).toBe(true);
  });
});

describe("QA regressions (#306, #308, #309)", () => {
  test("mergeDashboardResorts preserves all 40 catalog resorts when merged with 8 compare items (#309)", () => {
    const template = getFixtureCompare()[0];
    if (!template) throw new Error("Expected fixture compare item");

    const all40Leaders: CompareResortItem[] = RESORTS_CATALOG.map((r) => ({
      ...template,
      slug: r.slug,
      name: r.name,
      region: r.region,
      country: r.country,
    }));
    const featured8 = all40Leaders.slice(0, 8);

    const merged = mergeDashboardResorts(all40Leaders, featured8);
    expect(merged).toHaveLength(RESORTS_CATALOG.length);
    expect(merged.some((item) => item.slug === "zermatt")).toBe(true);
  });

  test("isKnownForecastRouteSlug accepts point and catalog slugs, rejecting unknown slugs (#308)", () => {
    expect(isKnownForecastRouteSlug("point")).toBe(true);
    expect(isKnownForecastRouteSlug("alta")).toBe(true);
    expect(isKnownForecastRouteSlug("nonexistent-resort")).toBe(false);
  });

  test("isKnownMapRouteSlug accepts only known catalog resort slugs (#354)", () => {
    expect(isKnownMapRouteSlug("alta")).toBe(true);
    expect(isKnownMapRouteSlug("jackson-hole")).toBe(true);
    expect(isKnownMapRouteSlug("point")).toBe(false);
    expect(isKnownMapRouteSlug("nonexistent-resort")).toBe(false);
  });

  test("defaultToDashboardAtom and storage adapter sync across consumers (#354)", () => {
    const map = new Map<string, string>();
    const storageAdapter = createDefaultToDashboardStorage(() => ({
      getItem: (k) => map.get(k) ?? null,
      setItem: (k, v) => {
        map.set(k, v);
      },
      removeItem: (k) => {
        map.delete(k);
      },
    }));

    expect(storageAdapter.getItem(DEFAULT_DASHBOARD_STORAGE_KEY, false)).toBe(false);
    storageAdapter.setItem(DEFAULT_DASHBOARD_STORAGE_KEY, true);
    expect(map.get(DEFAULT_DASHBOARD_STORAGE_KEY)).toBe("true");
    expect(storageAdapter.getItem(DEFAULT_DASHBOARD_STORAGE_KEY, false)).toBe(true);
    storageAdapter.setItem(DEFAULT_DASHBOARD_STORAGE_KEY, false);
    expect(map.has(DEFAULT_DASHBOARD_STORAGE_KEY)).toBe(false);

    const store = createStore();
    expect(store.get(defaultToDashboardAtom)).toBe(false);
    store.set(defaultToDashboardAtom, true);
    expect(store.get(defaultToDashboardAtom)).toBe(true);
    store.set(defaultToDashboardAtom, false);
    expect(store.get(defaultToDashboardAtom)).toBe(false);
  });

  test("/about route renders AboutPage rather than LandingPage (#306)", () => {
    const routeSrc = readFileSync(
      resolve(import.meta.dir, "../src/routes/about.tsx"),
      "utf8",
    );
    expect(routeSrc).toContain("AboutPage");
    expect(routeSrc).not.toContain("LandingPage");
  });
});

describe("Issue #396 web accessibility, units, alerts, and 404", () => {
  test("alert severity helper maps extreme/severe to rose and moderate/minor/unknown to amber", () => {
    expect(isSevereAlertSeverity("extreme")).toBe(true);
    expect(isSevereAlertSeverity("severe")).toBe(true);
    expect(isSevereAlertSeverity("moderate")).toBe(false);
    expect(isSevereAlertSeverity("minor")).toBe(false);
    expect(isSevereAlertSeverity("unknown")).toBe(false);

    expect(getAlertSeverityTone("extreme")).toBe("rose");
    expect(getAlertSeverityTone("severe")).toBe("rose");
    expect(getAlertSeverityTone("moderate")).toBe("amber");
    expect(getAlertSeverityTone("minor")).toBe("amber");
    expect(getAlertSeverityTone("unknown")).toBe("amber");
  });

  test("elevation ascent chapters and readouts respect Imperial and Metric units", () => {
    const imperialChapters = getElevationChapters("imperial");
    expect(imperialChapters.map((c) => c.elevationLabel)).toEqual([
      "8,530 ft",
      "9,662 ft",
      "11,068 ft",
    ]);
    expect(imperialChapters[0]?.specs).toEqual([
      { label: "Phase boundary", value: "Wet-bulb 33.2 °F" },
      { label: "Freezing level", value: "7,940 ft" },
      { label: "Base crystal density", value: "11:1 SLR" },
    ]);
    expect(formatAscentElevation(0, "imperial")).toBe("8,530 ft");
    expect(formatAscentElevation(0.446, "imperial")).toBe("9,662 ft");
    expect(formatAscentElevation(1, "imperial")).toBe("11,068 ft");
    expect(formatAscentElevationRange("imperial")).toBe("8,530 ft → 11,068 ft");

    const metricChapters = getElevationChapters("metric");
    expect(metricChapters.map((c) => c.elevationLabel)).toEqual([
      "2,600 m",
      "2,945 m",
      "3,374 m",
    ]);
    expect(metricChapters[0]?.specs).toEqual([
      { label: "Phase boundary", value: "Wet-bulb 0.7 °C" },
      { label: "Freezing level", value: "2,420 m" },
      { label: "Base crystal density", value: "11:1 SLR" },
    ]);
    expect(formatAscentElevation(0, "metric")).toBe("2,600 m");
    expect(formatAscentElevation(0.446, "metric")).toBe("2,945 m");
    expect(formatAscentElevation(1, "metric")).toBe("3,374 m");
    expect(formatAscentElevationRange("metric")).toBe("2,600 m → 3,374 m");
  });
});
