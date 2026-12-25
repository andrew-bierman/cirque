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
