import { describe, expect, it } from "bun:test";
import type { ModelBreakdown } from "@cirque/contracts";
import {
  formatModelSpreadBriefing,
  getPopularSpotlightLocations,
} from "../src/lib/model-comparison-export";

const SAMPLE_MODELS: ModelBreakdown[] = [
  {
    modelId: "cirque_consensus",
    displayName: "Cirque Consensus ML",
    provider: "Cirque",
    resolutionKm: 3,
    weight: 1,
    snow24hCm: 25.4,
    snow48hCm: 38.1,
    snow7dCm: 63.5,
    initializedAt: "2026-12-30T12:00:00Z",
  },
  {
    modelId: "ecmwf_ifs",
    displayName: "ECMWF IFS",
    provider: "ECMWF",
    resolutionKm: 9,
    weight: 0.4,
    snow24hCm: 30.48,
    snow48hCm: 43.18,
    snow7dCm: 71.12,
    initializedAt: "2026-12-30T12:00:00Z",
  },
  {
    modelId: "noaa_gfs",
    displayName: "NOAA GFS",
    provider: "NOAA",
    resolutionKm: 13,
    weight: 0.3,
    snow24hCm: 20.32,
    snow48hCm: 30.48,
    snow7dCm: 50.8,
    initializedAt: "2026-12-30T12:00:00Z",
  },
];

describe("formatModelSpreadBriefing", () => {
  it("formats a unit-aware multi-model breakdown for each horizon", () => {
    expect(formatModelSpreadBriefing([], "24h", "imperial")).toBe("");

    const imp24 = formatModelSpreadBriefing(SAMPLE_MODELS, "24h", "imperial");
    expect(imp24).toContain("Cirque 24h Model Spread (3 models ·");
    expect(imp24).toContain('Range: 8"–12" (spread 4")');
    expect(imp24).toContain('- Cirque Consensus ML: 10" (Ensemble baseline)');
    expect(imp24).toContain('- ECMWF IFS: 12" (40% wt · +2")');
    expect(imp24).toContain('- NOAA GFS: 8" (30% wt · -2")');

    const metric7d = formatModelSpreadBriefing(SAMPLE_MODELS, "7d", "metric");
    expect(metric7d).toContain("Cirque 7d Model Spread (3 models ·");
    expect(metric7d).toContain("- Cirque Consensus ML: 64 cm (Ensemble baseline)");
    expect(metric7d).toContain("- ECMWF IFS: 71 cm (40% wt · +8 cm)");
  });
});

describe("getPopularSpotlightLocations", () => {
  it("returns curated global quick-picks and deduplicates saved slugs", () => {
    const all = getPopularSpotlightLocations(new Set());
    expect(all.length).toBeGreaterThanOrEqual(5);
    expect(all.every((loc) => loc.isCurated && Boolean(loc.slug))).toBe(true);
    expect(all.some((loc) => loc.slug === "chamonix")).toBe(true);

    const filtered = getPopularSpotlightLocations(new Set(["chamonix", "alta"]));
    expect(filtered.some((loc) => loc.slug === "chamonix")).toBe(false);
    expect(filtered.some((loc) => loc.slug === "alta")).toBe(false);
    expect(filtered.length).toBe(all.length - 2);
  });
});
