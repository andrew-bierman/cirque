import { describe, expect, test } from "bun:test";
import type { CompareResortItem } from "@cirque/contracts";
import { getFixtureCompare } from "../src/lib/fixtures";
import {
  type RadarTimelineFrame,
  escapeHtml,
  fetchRainViewerRadar,
  formatRadarTimeLabel,
  getPowderScoreColors,
  getSnowCmForWindow,
  matchesPreset,
  rankMapStormLeaders,
  sortFallbackPinsByStorm,
  stepRadarFrameIndex,
  summarizeRadarFrame,
} from "../src/lib/map-helpers";

const RAINVIEWER_URL = "https://api.rainviewer.com/public/weather-maps.json";

/** Swaps `globalThis.fetch` for the duration of `run`, always restoring it. */
async function withStubbedFetch<T>(
  stub: (input: string | URL | Request, init?: RequestInit) => Promise<Response>,
  run: () => Promise<T>,
): Promise<T> {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = stub as unknown as typeof fetch;
  try {
    return await run();
  } finally {
    globalThis.fetch = originalFetch;
  }
}

function radarPayload(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

describe("escapeHtml", () => {
  test("escapes every HTML-significant character", () => {
    expect(escapeHtml(`<img src="x" onerror='alert(1)'>`)).toBe(
      "&lt;img src=&quot;x&quot; onerror=&#39;alert(1)&#39;&gt;",
    );
  });

  test("escapes ampersands first so existing entities are not double-decoded", () => {
    expect(escapeHtml("Snow & Ice")).toBe("Snow &amp; Ice");
    expect(escapeHtml("&lt;b&gt;")).toBe("&amp;lt;b&amp;gt;");
  });

  test("leaves safe text, including non-ASCII resort names, untouched", () => {
    expect(escapeHtml("Val d’Isère – Åre 2,469 m")).toBe("Val d’Isère – Åre 2,469 m");
    expect(escapeHtml("")).toBe("");
  });
});

describe("getPowderScoreColors", () => {
  test("tier boundaries are inclusive at 6.5, 8.0, and 9.0", () => {
    expect(getPowderScoreColors(10).label).toBe("Epic (9.0+)");
    expect(getPowderScoreColors(9.0).label).toBe("Epic (9.0+)");
    expect(getPowderScoreColors(8.99).label).toBe("Powder (8.0+)");
    expect(getPowderScoreColors(8.0).label).toBe("Powder (8.0+)");
    expect(getPowderScoreColors(7.99).label).toBe("Good (6.5+)");
    expect(getPowderScoreColors(6.5).label).toBe("Good (6.5+)");
    expect(getPowderScoreColors(6.49).label).toBe("Moderate (<6.5)");
    expect(getPowderScoreColors(0).label).toBe("Moderate (<6.5)");
  });

  test("each tier has its own background and border colour", () => {
    const tiers = [9.5, 8.5, 7, 3].map((score) => getPowderScoreColors(score));
    expect(new Set(tiers.map((t) => t.bg)).size).toBe(4);
    expect(new Set(tiers.map((t) => t.border)).size).toBe(4);
    for (const tier of tiers) {
      expect(tier.bg).toMatch(/^#[0-9a-f]{6}$/);
      expect(tier.border).toMatch(/^#[0-9a-f]{6}$/);
    }
  });

  test("a non-finite score falls into the lowest tier", () => {
    expect(getPowderScoreColors(Number.NaN).label).toBe("Moderate (<6.5)");
  });
});

describe("map snow window and region presets", () => {
  const source = {
    snow24h: { p50Cm: 1 },
    snow48h: { p50Cm: 2 },
    snow7d: { p50Cm: 3 },
  };

  test("getSnowCmForWindow selects the matching p50", () => {
    expect(getSnowCmForWindow(source, "24h")).toBe(1);
    expect(getSnowCmForWindow(source, "48h")).toBe(2);
    expect(getSnowCmForWindow(source, "7d")).toBe(3);
  });

  test("matchesPreset uses country first, then a southern latitude", () => {
    const base = getFixtureCompare()[0] as CompareResortItem;
    const pin = (country: string, latitude: number) => ({
      item: { ...base, country },
      latitude,
      longitude: 0,
    });

    expect(matchesPreset(pin("FR", 45), "all")).toBe(true);
    expect(matchesPreset(pin("FR", 45), "europe")).toBe(true);
    expect(matchesPreset(pin("FR", 45), "north-america")).toBe(false);
    expect(matchesPreset(pin("JP", 43), "japan")).toBe(true);
    // An unmapped country south of the equator is grouped by latitude.
    expect(matchesPreset(pin("ZA", -33), "southern-hemisphere")).toBe(true);
    expect(matchesPreset(pin("ZA", 33), "southern-hemisphere")).toBe(false);
  });
});

describe("formatRadarTimeLabel", () => {
  const frame = (overrides: Partial<RadarTimelineFrame>): RadarTimelineFrame => ({
    tileUrl: "https://tiles.example/{z}/{x}/{y}.png",
    frameTime: 1_768_500_000,
    isNowcast: false,
    ...overrides,
  });

  test("returns null without a frame or a usable timestamp", () => {
    expect(formatRadarTimeLabel(undefined)).toBeNull();
    expect(formatRadarTimeLabel(frame({ frameTime: 0 }))).toBeNull();
  });

  test("formats an observed frame as a clock time (unix seconds, not milliseconds)", () => {
    const label = formatRadarTimeLabel(frame({}));
    expect(label).toMatch(/^\d{1,2}:\d{2}\s[AP]M$/);
    // Same instant formatted independently, to pin the seconds → ms conversion.
    const expected = new Intl.DateTimeFormat("en-US", {
      hour: "numeric",
      minute: "2-digit",
    }).format(new Date(1_768_500_000 * 1000));
    expect(label).toBe(expected);
  });

  test("prefixes nowcast frames with Forecast", () => {
    const observed = formatRadarTimeLabel(frame({}));
    expect(formatRadarTimeLabel(frame({ isNowcast: true }))).toBe(`Forecast ${observed}`);
  });

  test("returns null instead of throwing for an unrepresentable timestamp", () => {
    expect(formatRadarTimeLabel(frame({ frameTime: Number.MAX_VALUE }))).toBeNull();
    expect(formatRadarTimeLabel(frame({ frameTime: Number.NaN }))).toBeNull();
  });
});

describe("fetchRainViewerRadar", () => {
  test("returns null for a non-ok response", async () => {
    const result = await withStubbedFetch(
      async () => new Response("rate limited", { status: 429 }),
      () => fetchRainViewerRadar(),
    );
    expect(result).toBeNull();
  });

  test("returns null when fetch throws", async () => {
    const result = await withStubbedFetch(
      async () => {
        throw new TypeError("Failed to fetch");
      },
      () => fetchRainViewerRadar(),
    );
    expect(result).toBeNull();
  });

  test("returns null for a malformed (non-JSON) body", async () => {
    const result = await withStubbedFetch(
      async () => new Response("<html>", { status: 200 }),
      () => fetchRainViewerRadar(),
    );
    expect(result).toBeNull();
  });

  test("returns null when the payload has no frames", async () => {
    for (const body of [{}, { radar: {} }, { host: "https://h", radar: { past: [], nowcast: [] } }]) {
      const result = await withStubbedFetch(
        async () => radarPayload(body),
        () => fetchRainViewerRadar(),
      );
      expect(result).toBeNull();
    }
  });

  test("requests the RainViewer index and forwards the abort signal", async () => {
    const controller = new AbortController();
    const calls: Array<{ url: string; signal: AbortSignal | null | undefined }> = [];
    await withStubbedFetch(
      async (input, init) => {
        calls.push({ url: String(input), signal: init?.signal });
        return radarPayload({});
      },
      () => fetchRainViewerRadar(controller.signal),
    );
    expect(calls).toEqual([{ url: RAINVIEWER_URL, signal: controller.signal }]);
  });

  test("keeps the last 6 observed frames and the first 4 nowcast frames, in order", async () => {
    const past = Array.from({ length: 8 }, (_, i) => ({ time: 1000 + i, path: `/past/${i}` }));
    const nowcast = Array.from({ length: 6 }, (_, i) => ({ time: 2000 + i, path: `/now/${i}` }));

    const result = await withStubbedFetch(
      async () => radarPayload({ host: "https://tiles.example", radar: { past, nowcast } }),
      () => fetchRainViewerRadar(),
    );

    expect(result?.frames.map((f) => f.frameTime)).toEqual([
      1002, 1003, 1004, 1005, 1006, 1007, 2000, 2001, 2002, 2003,
    ]);
    expect(result?.frames.map((f) => f.isNowcast)).toEqual([
      false, false, false, false, false, false, true, true, true, true,
    ]);
    expect(result?.frames[0]?.tileUrl).toBe(
      "https://tiles.example/past/2/256/{z}/{x}/{y}/2/1_1.png",
    );
    expect(result?.frames[6]?.tileUrl).toBe(
      "https://tiles.example/now/0/256/{z}/{x}/{y}/2/1_1.png",
    );
  });

  test("falls back to the default tile host and works with only observed frames", async () => {
    const result = await withStubbedFetch(
      async () => radarPayload({ radar: { past: [{ time: 1234, path: "/v2/radar/1234" }] } }),
      () => fetchRainViewerRadar(),
    );
    expect(result).toEqual({
      frames: [
        {
          tileUrl: "https://tilecache.rainviewer.com/v2/radar/1234/256/{z}/{x}/{y}/2/1_1.png",
          frameTime: 1234,
          isNowcast: false,
        },
      ],
    });
  });
});

describe("rankMapStormLeaders and sortFallbackPinsByStorm", () => {
  const base = getFixtureCompare()[0] as CompareResortItem;

  const makePin = (
    slug: string,
    name: string,
    country: string,
    latitude: number,
    snow: { h24: number; h48: number; d7: number },
    powderScore: number,
  ) => ({
    item: {
      ...base,
      slug,
      name,
      country,
      powderScore,
      snow24h: { ...base.snow24h, p50Cm: snow.h24 },
      snow48h: { ...base.snow48h, p50Cm: snow.h48 },
      snow7d: { ...base.snow7d, p50Cm: snow.d7 },
    },
    latitude,
    longitude: -111,
  });

  const samplePins = [
    makePin("alta", "Alta Ski Area", "US", 40.58, { h24: 18, h48: 42, d7: 70 }, 9.1),
    makePin("chamonix", "Chamonix-Mont-Blanc", "FR", 45.92, { h24: 32, h48: 35, d7: 85 }, 8.9),
    makePin("snowbird", "Snowbird", "US", 40.58, { h24: 18, h48: 42, d7: 65 }, 9.4),
    makePin("niseko", "Niseko United", "JP", 42.86, { h24: 26, h48: 54, d7: 95 }, 9.2),
  ];

  test("ranks top resorts by the active snow window with powder score tie-break", () => {
    const leaders48h = rankMapStormLeaders(samplePins, "all", "48h", 3);
    expect(leaders48h.map((leader) => leader.slug)).toEqual(["niseko", "snowbird", "alta"]);
    expect(leaders48h[0]?.snowCm).toBe(54);

    const leaders24h = rankMapStormLeaders(samplePins, "all", "24h", 2);
    expect(leaders24h.map((leader) => leader.slug)).toEqual(["chamonix", "niseko"]);
  });

  test("filters by continent preset and honors limit=0 cleanly", () => {
    const naLeaders = rankMapStormLeaders(samplePins, "north-america", "7d", 5);
    expect(naLeaders.map((leader) => leader.slug)).toEqual(["alta", "snowbird"]);
    expect(rankMapStormLeaders(samplePins, "all", "48h", 0)).toEqual([]);
  });

  test("sortFallbackPinsByStorm returns a new sorted array without mutating input", () => {
    const originalOrder = samplePins.map((p) => p.item.slug);
    const sorted = sortFallbackPinsByStorm(samplePins, "all", "7d");
    expect(sorted.map((p) => p.item.slug)).toEqual(["niseko", "chamonix", "alta", "snowbird"]);
    expect(samplePins.map((p) => p.item.slug)).toEqual(originalOrder);
  });
});

describe("radar frame stepping and summary helpers", () => {
  const frames: RadarTimelineFrame[] = [
    { tileUrl: "https://tiles.example/0.png", frameTime: 1000, isNowcast: false },
    { tileUrl: "https://tiles.example/1.png", frameTime: 1600, isNowcast: false },
    { tileUrl: "https://tiles.example/2.png", frameTime: 2200, isNowcast: true },
  ];

  test("stepRadarFrameIndex wraps cleanly in both directions and handles empty timelines", () => {
    expect(stepRadarFrameIndex(0, -1, 3)).toBe(2);
    expect(stepRadarFrameIndex(2, 1, 3)).toBe(0);
    expect(stepRadarFrameIndex(1, 1, 3)).toBe(2);
    expect(stepRadarFrameIndex(0, 1, 0)).toBe(0);
  });

  test("summarizeRadarFrame reports position, phase, and clamped progress", () => {
    expect(summarizeRadarFrame([], 0)).toBeNull();
    expect(summarizeRadarFrame(frames, 0)).toEqual({
      positionLabel: "1/3",
      phaseLabel: "Observed",
      percent: 0,
    });
    expect(summarizeRadarFrame(frames, 2)).toEqual({
      positionLabel: "3/3",
      phaseLabel: "Nowcast",
      percent: 100,
    });
    expect(summarizeRadarFrame(frames, 99)).toEqual({
      positionLabel: "3/3",
      phaseLabel: "Nowcast",
      percent: 100,
    });
    expect(summarizeRadarFrame([frames[0]!], 0)).toEqual({
      positionLabel: "1/1",
      phaseLabel: "Observed",
      percent: 100,
    });
  });

  test("rankMapStormLeaders top-K matches sortFallbackPinsByStorm order and tiebreakers", () => {
    const base = getFixtureCompare()[0] as CompareResortItem;
    const samplePins = Array.from({ length: 20 }, (_, i) => ({
      item: {
        ...base,
        slug: `resort-${i}`,
        name: `Resort ${String(20 - i).padStart(2, "0")}`,
        country: i % 2 === 0 ? "US" : "FR",
        snow48h: { p10Cm: 0, p50Cm: (i % 5) * 10, p90Cm: 60 },
        powderScore: 5 + (i % 4),
      },
      latitude: 45,
      longitude: -110,
    }));

    const full = sortFallbackPinsByStorm(samplePins, "north-america", "48h").slice(0, 5);
    const topK = rankMapStormLeaders(samplePins, "north-america", "48h", 5);
    expect(topK.map((l) => l.slug)).toEqual(full.map((p) => p.item.slug));
    expect(rankMapStormLeaders(samplePins, "all", "48h", 0)).toEqual([]);
  });
});
