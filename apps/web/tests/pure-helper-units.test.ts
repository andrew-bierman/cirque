import { describe, expect, test } from "bun:test";
import type { BandForecast, CompareResortItem } from "@cirque/contracts";
import { getAlertSeverityTone, isSevereAlertSeverity } from "../src/lib/alert-severity";
import {
  POWDER_THRESHOLD_OPTIONS,
  filterCompareItems,
  getPowderThresholdLabel,
} from "../src/lib/compare-utils";
import { mergeDashboardResorts, sortDashboardResorts } from "../src/lib/dashboard-utils";
import { getFixtureCompare, getFixtureForecast } from "../src/lib/fixtures";
import { isKnownForecastRouteSlug, isKnownMapRouteSlug } from "../src/lib/forecast-route";
import {
  DEFAULT_DASHBOARD_STORAGE_KEY,
  loadDefaultToDashboard,
  loadFavorites,
  loadSelectedResort,
  saveDefaultToDashboard,
  saveFavorites,
  saveSelectedResort,
} from "../src/lib/preferences";
import { getContinentForResort } from "../src/lib/regions";
import { formatBriefingHeadline, getStormSlabAdvisory } from "../src/lib/resort-header-utils";
import { getAriaSort } from "../src/lib/table-sort";

const BASE_ITEM = getFixtureCompare()[0] as CompareResortItem;

function item(
  slug: string,
  values: { s24?: number; s48?: number; s7d?: number; score?: number; country?: string },
): CompareResortItem {
  const range = (p50Cm: number) => ({ p10Cm: 0, p50Cm, p90Cm: p50Cm * 2 });
  return {
    ...BASE_ITEM,
    slug,
    name: slug,
    country: values.country ?? "US",
    snow24h: range(values.s24 ?? 0),
    snow48h: range(values.s48 ?? 0),
    snow7d: range(values.s7d ?? 0),
    powderScore: values.score ?? 0,
  };
}

const slugs = (items: CompareResortItem[]) => items.map((entry) => entry.slug);

function cloneBand(band: BandForecast): BandForecast {
  return structuredClone(band);
}

describe("dashboard-utils", () => {
  test("sortDashboardResorts ranks all keys and applies each tie-breaker", () => {
    const a = item("a", { s24: 30, s48: 10, s7d: 20, score: 5 });
    const b = item("b", { s24: 10, s48: 30, s7d: 5, score: 9 });
    const c = item("c", { s24: 20, s48: 20, s7d: 90, score: 7 });
    const items = [a, b, c];

    expect(slugs(sortDashboardResorts(items, "snow24h"))).toEqual(["a", "c", "b"]);
    expect(slugs(sortDashboardResorts(items, "snow48h"))).toEqual(["b", "c", "a"]);
    expect(slugs(sortDashboardResorts(items, "snow7d"))).toEqual(["c", "a", "b"]);
    expect(slugs(sortDashboardResorts(items, "powderScore"))).toEqual(["b", "c", "a"]);

    const lowScore = item("low", { s24: 15, s48: 15, s7d: 15, score: 4 });
    const highScore = item("high", { s24: 15, s48: 15, s7d: 15, score: 8 });
    for (const key of ["snow24h", "snow48h", "snow7d"] as const) {
      expect(slugs(sortDashboardResorts([lowScore, highScore], key))).toEqual(["high", "low"]);
    }

    const dry = item("dry", { s48: 5, score: 8 });
    const deep = item("deep", { s48: 40, score: 8 });
    expect(slugs(sortDashboardResorts([dry, deep], "powderScore"))).toEqual(["deep", "dry"]);
  });

  test("mergeDashboardResorts dedupes and prefers compare items while keeping leader order", () => {
    const leaderA = item("a", { s48: 1 });
    const leaderB = item("b", { s48: 2 });
    const freshA = item("a", { s48: 99 });
    const extra = item("z", { s48: 3 });

    const merged = mergeDashboardResorts([leaderA, leaderB], [extra, freshA]);
    expect(slugs(merged)).toEqual(["a", "b", "z"]);
    expect(merged[0]).toBe(freshA);
    expect(merged[1]).toBe(leaderB);

    const firstDuplicate = item("dup", { s48: 1 });
    const lastDuplicate = item("dup", { s48: 2 });
    const leaders = [firstDuplicate, lastDuplicate];
    const deduped = mergeDashboardResorts(leaders, []);
    expect(deduped).toEqual([lastDuplicate]);
    expect(leaders).toEqual([firstDuplicate, lastDuplicate]);
    expect(mergeDashboardResorts([], [])).toEqual([]);
  });
});

describe("compare-utils", () => {
  const noneSaved = new Set<string>();

  test("filterCompareItems enforces inclusive 0, 15, and 30 cm thresholds", () => {
    const items = [
      item("zero", { s48: 0 }),
      item("below-15", { s48: 14.9 }),
      item("at-15", { s48: 15 }),
      item("below-30", { s48: 29.9 }),
      item("at-30", { s48: 30 }),
    ];

    expect(slugs(filterCompareItems(items, "all", "all", noneSaved))).toEqual([
      "zero",
      "below-15",
      "at-15",
      "below-30",
      "at-30",
    ]);
    expect(slugs(filterCompareItems(items, "all", "6in", noneSaved))).toEqual([
      "at-15",
      "below-30",
      "at-30",
    ]);
    expect(slugs(filterCompareItems(items, "all", "12in", noneSaved))).toEqual(["at-30"]);
  });

  test("filterCompareItems combines region and saved filters with powder thresholds", () => {
    const items = [
      item("alta", { s48: 40, country: "US" }),
      item("chamonix", { s48: 20, country: "FR" }),
      item("niseko", { s48: 35, country: "JP" }),
      item("portillo", { s48: 10, country: "CL" }),
    ];
    const saved = new Set(["chamonix", "niseko"]);

    expect(slugs(filterCompareItems(items, "north-america", "all", noneSaved))).toEqual(["alta"]);
    expect(slugs(filterCompareItems(items, "europe", "all", noneSaved))).toEqual(["chamonix"]);
    expect(slugs(filterCompareItems(items, "japan", "all", noneSaved))).toEqual(["niseko"]);
    expect(slugs(filterCompareItems(items, "southern-hemisphere", "all", noneSaved))).toEqual([
      "portillo",
    ]);
    expect(slugs(filterCompareItems(items, "saved", "all", noneSaved))).toEqual([]);
    expect(slugs(filterCompareItems(items, "saved", "all", saved))).toEqual(["chamonix", "niseko"]);
    expect(slugs(filterCompareItems(items, "saved", "6in", saved))).toEqual([
      "chamonix",
      "niseko",
    ]);
    expect(slugs(filterCompareItems(items, "europe", "6in", noneSaved))).toEqual(["chamonix"]);
  });

  test("getPowderThresholdLabel returns imperial and metric labels", () => {
    expect(POWDER_THRESHOLD_OPTIONS.map((opt) => getPowderThresholdLabel(opt, "imperial"))).toEqual(
      ["All", '6"+', '12"+'],
    );
    expect(POWDER_THRESHOLD_OPTIONS.map((opt) => getPowderThresholdLabel(opt, "metric"))).toEqual([
      "All",
      "15cm+",
      "30cm+",
    ]);
  });
});

describe("alert-severity", () => {
  test("maps extreme and severe to rose; moderate, minor, and unknown to amber", () => {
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
});

describe("table-sort", () => {
  test("getAriaSort maps sort states to aria-sort tokens", () => {
    expect(getAriaSort("asc")).toBe("ascending");
    expect(getAriaSort("desc")).toBe("descending");
    expect(getAriaSort(false)).toBe("none");
  });
});

describe("forecast-route", () => {
  test("accepts known resort and point slugs and rejects unknown slugs", () => {
    expect(isKnownForecastRouteSlug("alta")).toBe(true);
    expect(isKnownForecastRouteSlug("chamonix")).toBe(true);
    expect(isKnownForecastRouteSlug("point")).toBe(true);
    expect(isKnownForecastRouteSlug("not-a-resort")).toBe(false);
    expect(isKnownForecastRouteSlug("")).toBe(false);

    expect(isKnownMapRouteSlug("alta")).toBe(true);
    expect(isKnownMapRouteSlug("point")).toBe(false);
    expect(isKnownMapRouteSlug("not-a-resort")).toBe(false);
  });
});

describe("regions", () => {
  test("getContinentForResort classifies by country and negative latitude rules", () => {
    expect(getContinentForResort({ country: "US", latitude: 40.5885 })).toBe("north-america");
    expect(getContinentForResort({ country: "CA", latitude: 50.1163 })).toBe("north-america");
    expect(getContinentForResort({ country: "FR", latitude: 45.9237 })).toBe("europe");
    expect(getContinentForResort({ country: "AT", latitude: 47.2 })).toBe("europe");
    expect(getContinentForResort({ country: "JP", latitude: 42.8634 })).toBe("japan");
    expect(getContinentForResort({ country: "NZ", latitude: -45.0537 })).toBe("southern-hemisphere");
    expect(getContinentForResort({ country: "CL", latitude: -32.8364 })).toBe("southern-hemisphere");

    // Unknown countries fall back to latitude, then to North America.
    expect(getContinentForResort({ country: "ZA", latitude: -33.9 })).toBe("southern-hemisphere");
    expect(getContinentForResort({ country: "ZA", latitude: 33.9 })).toBe("north-america");
    expect(getContinentForResort({ country: "ZA" })).toBe("north-america");
    expect(getContinentForResort({ country: "US", latitude: -33.9 })).toBe("north-america");
  });
});

describe("resort-header-utils", () => {
  test("getStormSlabAdvisory enforces inclusive 30 cm snow and 40 kph wind thresholds", () => {
    const baseBand = cloneBand(getFixtureForecast("alta").bands.mid);
    const withWeather = (snow24hCm: number, maxWindKph: number): BandForecast => {
      const band = cloneBand(baseBand);
      band.snow24h.p50Cm = snow24hCm;
      band.currentWindKph = maxWindKph;
      if (band.daily[0]) {
        band.daily[0].windMaxKph = 0;
      }
      band.hourly = band.hourly.map((point) => ({ ...point, windKph: 0 }));
      return band;
    };

    const exact = getStormSlabAdvisory(withWeather(30, 40));
    expect(exact.active).toBe(true);
    expect(exact.snow24hCm).toBe(30);
    expect(exact.maxWind24hKph).toBe(40);

    expect(getStormSlabAdvisory(withWeather(29.9, 40)).active).toBe(false);
    expect(getStormSlabAdvisory(withWeather(30, 39.9)).active).toBe(false);
    expect(getStormSlabAdvisory(withWeather(29.9, 39.9)).active).toBe(false);
    expect(getStormSlabAdvisory(withWeather(31, 41)).active).toBe(true);

    const hourlyWind = withWeather(30, 0);
    hourlyWind.hourly[23] = { ...hourlyWind.hourly[23], windKph: 40 };
    const fromHourly = getStormSlabAdvisory(hourlyWind);
    expect(fromHourly.maxWind24hKph).toBe(40);
    expect(fromHourly.active).toBe(true);

    const lateWind = withWeather(30, 0);
    lateWind.hourly[24] = { ...lateWind.hourly[24], windKph: 65 };
    expect(getStormSlabAdvisory(lateWind).active).toBe(false);
  });

  test("formatBriefingHeadline switches at the 2 cm 24h threshold and distinguishes wet/dry quality", () => {
    const baseBand = cloneBand(getFixtureForecast("alta").bands.mid);

    const dryBand = cloneBand(baseBand);
    dryBand.snowQuality = "dry";
    dryBand.snow24h.p50Cm = 2;
    expect(formatBriefingHeadline(dryBand, "Mid Mountain", "metric")).toBe(
      "2 cm of snow forecast at Mid Mountain over the next 24h.",
    );

    const wetBand = cloneBand(baseBand);
    wetBand.snowQuality = "wet_heavy";
    wetBand.snow24h.p50Cm = 5;
    expect(formatBriefingHeadline(wetBand, "Mid Mountain", "metric")).toBe(
      "5 cm of wet & heavy forecast at Mid Mountain over the next 24h.",
    );

    const belowThreshold = cloneBand(baseBand);
    belowThreshold.snowQuality = "dry";
    belowThreshold.snow24h.p50Cm = 1.9;
    belowThreshold.snow7d.p50Cm = 12;
    expect(formatBriefingHeadline(belowThreshold, "Mid Mountain", "metric")).toBe(
      "Dry conditions at Mid Mountain with 12 cm in the 7-day outlook.",
    );
  });
});

function memoryStorage(initial?: Record<string, string>): {
  storage: Storage;
  map: Map<string, string>;
} {
  const map = new Map<string, string>(Object.entries(initial ?? {}));
  const storage = {
    get length() {
      return map.size;
    },
    clear: () => {
      map.clear();
    },
    key: (index: number) => Array.from(map.keys())[index] ?? null,
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
    removeItem: (key: string) => {
      map.delete(key);
    },
  } as Storage;
  return { storage, map };
}

function withWindow<T>(value: unknown, run: () => T): T {
  const hasOwn = Object.prototype.hasOwnProperty.call(globalThis, "window");
  const original = (globalThis as { window?: unknown }).window;
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    writable: true,
    value,
  });
  try {
    return run();
  } finally {
    if (hasOwn) {
      Object.defineProperty(globalThis, "window", {
        configurable: true,
        writable: true,
        value: original,
      });
    } else {
      delete (globalThis as { window?: unknown }).window;
    }
  }
}

describe("preferences", () => {
  test("load/save default-dashboard preferences use defaults and persist toggles", () => {
    const { storage, map } = memoryStorage();

    expect(DEFAULT_DASHBOARD_STORAGE_KEY).toBe("cirque:default-dashboard");
    expect(loadDefaultToDashboard(storage)).toBe(false);

    saveDefaultToDashboard(true, storage);
    expect(map.get(DEFAULT_DASHBOARD_STORAGE_KEY)).toBe("true");
    expect(loadDefaultToDashboard(storage)).toBe(true);

    saveDefaultToDashboard(false, storage);
    expect(map.has(DEFAULT_DASHBOARD_STORAGE_KEY)).toBe(false);
    expect(loadDefaultToDashboard(storage)).toBe(false);
  });

  test("loadFavorites returns [] for missing or corrupted JSON and filters non-string entries", () => {
    withWindow({ localStorage: memoryStorage().storage }, () => {
      expect(loadFavorites()).toEqual([]);
    });

    withWindow(
      {
        localStorage: memoryStorage({ "cirque.favorite-resorts": "{not-json" }).storage,
      },
      () => {
        expect(loadFavorites()).toEqual([]);
      },
    );

    withWindow(
      {
        localStorage: memoryStorage({ "cirque.favorite-resorts": '{"slug":"alta"}' }).storage,
      },
      () => {
        expect(loadFavorites()).toEqual([]);
      },
    );

    withWindow(
      {
        localStorage: memoryStorage({
          "cirque.favorite-resorts": JSON.stringify(["alta", 42, null, "chamonix"]),
        }).storage,
      },
      () => {
        expect(loadFavorites()).toEqual(["alta", "chamonix"]);
      },
    );

    const { storage, map } = memoryStorage();
    withWindow({ localStorage: storage }, () => {
      saveFavorites(["snowbird"]);
    });
    expect(map.get("cirque.favorite-resorts")).toBe(JSON.stringify(["snowbird"]));
  });

  test("selected resort defaults to alta and persists saved slugs", () => {
    withWindow({ localStorage: memoryStorage().storage }, () => {
      expect(loadSelectedResort()).toBe("alta");
    });

    withWindow({ localStorage: memoryStorage({ "cirque.selected-resort": "" }).storage }, () => {
      expect(loadSelectedResort()).toBe("alta");
    });

    const { storage, map } = memoryStorage();
    withWindow({ localStorage: storage }, () => {
      saveSelectedResort("chamonix");
      expect(map.get("cirque.selected-resort")).toBe("chamonix");
      expect(loadSelectedResort()).toBe("chamonix");
    });
  });

  test("handles throwing Storage and inaccessible window.localStorage", () => {
    const throwingStorage = {
      get length(): number {
        throw new Error("blocked");
      },
      clear: () => {
        throw new Error("blocked");
      },
      key: () => {
        throw new Error("blocked");
      },
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
      removeItem: () => {
        throw new Error("blocked");
      },
    } as Storage;

    expect(loadDefaultToDashboard(throwingStorage)).toBe(false);
    expect(() => saveDefaultToDashboard(true, throwingStorage)).not.toThrow();

    const inaccessibleWindow = {};
    Object.defineProperty(inaccessibleWindow, "localStorage", {
      get() {
        throw new Error("SecurityError");
      },
    });

    withWindow(inaccessibleWindow, () => {
      expect(loadFavorites()).toEqual([]);
      expect(() => saveFavorites(["alta"])).not.toThrow();
      expect(loadSelectedResort()).toBe("alta");
      expect(() => saveSelectedResort("alta")).not.toThrow();
    });

    withWindow({ localStorage: throwingStorage }, () => {
      expect(loadFavorites()).toEqual([]);
      expect(() => saveFavorites(["alta"])).not.toThrow();
      expect(loadSelectedResort()).toBe("alta");
      expect(() => saveSelectedResort("alta")).not.toThrow();
    });
  });
});
