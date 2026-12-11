import { describe, expect, test } from "bun:test";
import type { BandForecast, CompareResortItem } from "@cirque/contracts";
import {
  POWDER_THRESHOLD_OPTIONS,
  filterCompareItems,
  getPowderThresholdLabel,
} from "../src/components/CompareView";
import {
  copyForecastUrl,
  getStormSlabAdvisory,
} from "../src/components/ResortHeader";
import { getFixtureCompare, getFixtureForecast } from "../src/lib/fixtures";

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
