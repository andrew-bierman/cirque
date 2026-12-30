import { describe, expect, test } from "bun:test";
import { MAX_RESULT_BYTES, utf8ByteLengthWithin } from "../src/api-client";
import {
  chunkSlugsForCompare,
  formatSlugsQuery,
  isPlainObject,
  projectForecastData,
  sanitizeTravelData,
  summarizeBands,
  withMissingReadingsNull,
} from "../src/sanitizers";

describe("mcp modular sanitizers and byte-budget fast paths", () => {
  test("utf8ByteLengthWithin matches exact UTF-8 byte length for ASCII and multi-byte strings", () => {
    expect(utf8ByteLengthWithin(MAX_RESULT_BYTES, "a".repeat(10_000))).toBe(true);
    expect(utf8ByteLengthWithin(MAX_RESULT_BYTES, "a".repeat(MAX_RESULT_BYTES))).toBe(true);
    expect(utf8ByteLengthWithin(MAX_RESULT_BYTES, "a".repeat(MAX_RESULT_BYTES + 1))).toBe(false);
    // 4-byte emoji surrogate pairs: 8,192 emojis = 32,768 bytes (fits); 8,193 emojis = 32,772 bytes (overflows).
    const snowflake = "❄"; // 3 bytes in UTF-8
    const skis = "🎿"; // 4 bytes in UTF-8 (2 UTF-16 code units)
    expect(utf8ByteLengthWithin(12, snowflake.repeat(4))).toBe(true);
    expect(utf8ByteLengthWithin(11, snowflake.repeat(4))).toBe(false);
    expect(utf8ByteLengthWithin(12, skis.repeat(3))).toBe(true);
    expect(utf8ByteLengthWithin(11, skis.repeat(3))).toBe(false);
    expect(utf8ByteLengthWithin(10, "12345", "67890")).toBe(true);
    expect(utf8ByteLengthWithin(10, "12345", "678901")).toBe(false);
  });

  test("chunkSlugsForCompare respects both 15-item and 1000-char limits in O(N)", () => {
    const twenty = Array.from({ length: 20 }, (_, i) => `resort-${i}`);
    const chunks = chunkSlugsForCompare(twenty);
    expect(chunks).toHaveLength(2);
    expect(chunks[0]!.split(",")).toHaveLength(15);
    expect(chunks[1]!.split(",")).toHaveLength(5);

    const longSlugs = Array.from({ length: 12 }, (_, i) => `${"a".repeat(95)}-${i}`);
    const charChunks = chunkSlugsForCompare(longSlugs);
    expect(charChunks.length).toBeGreaterThan(1);
    for (const chunk of charChunks) {
      expect(chunk.length).toBeLessThanOrEqual(1000);
    }
    expect(charChunks.join(",").split(",")).toEqual(longSlugs);
  });

  test("formatSlugsQuery trims and deduplicates while preserving order", () => {
    expect(formatSlugsQuery(" alta , snowbird, alta , , brighton ")).toBe("alta,snowbird,brighton");
    expect(formatSlugsQuery(["alta", " alta ", "snowbird"])).toBe("alta,snowbird");
  });

  test("isPlainObject and sanitizers strip non-finite numbers and bulky hourly/daily arrays", () => {
    expect(isPlainObject({})).toBe(true);
    expect(isPlainObject(null)).toBe(false);
    expect(isPlainObject([])).toBe(false);
    expect(isPlainObject("str")).toBe(false);

    const projected = projectForecastData(
      {
        resortSlug: "alta",
        resortName: "Alta",
        briefing: { headline: "Storm" },
        provenance: { cacheStatus: "live" },
        bands: {
          mid: {
            band: "mid",
            elevationM: 2900,
            snow24h: { p10Cm: 10, p50Cm: 18, p90Cm: Number.POSITIVE_INFINITY },
            hourly: [{ time: "2026-12-29T00:00" }],
            daily: [{ date: "2026-12-29" }],
          },
        },
      },
      true,
    );
    expect(projected?.bands).toEqual({
      mid: {
        band: "mid",
        elevationM: 2900,
        snow24h: { p10Cm: 10, p50Cm: 18 },
      },
    });
    expect(summarizeBands(null)).toBeUndefined();

    const obs = withMissingReadingsNull({
      stations: [{ name: "Collins", tempC: -99, missing: ["tempC", 123] }, "ignored"],
    });
    expect((obs.stations as Array<Record<string, unknown>>)[0]?.tempC).toBeNull();

    const travel = sanitizeTravelData({
      road: { status: "unknown", reason: "no_qualified_keyless_feed" },
      closure: { status: "unknown", reason: 42 },
    });
    expect((travel.road as Record<string, unknown>).reason).toContain("No qualified public source");
    expect("reason" in (travel.closure as Record<string, unknown>)).toBe(false);
  });
});
