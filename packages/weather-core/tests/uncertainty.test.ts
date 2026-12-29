import { describe, expect, it } from "bun:test";
import { summarizeSnowUncertainty } from "../src/uncertainty";

describe("summarizeSnowUncertainty", () => {
  it("classifies tight high-agreement intervals as high confidence", () => {
    const summary = summarizeSnowUncertainty({ p10Cm: 14, p50Cm: 18, p90Cm: 22 }, 84);
    expect(summary.confidenceTier).toBe("high");
    expect(summary.confidenceLabel).toBe("High confidence");
    expect(summary.spreadCm).toBe(8);
    expect(summary.prob6InPct).toBeGreaterThanOrEqual(70);
    expect(summary.prob12InPct).toBeLessThan(10);
  });

  it("classifies wide low-agreement intervals as low confidence with divergence note", () => {
    const summary = summarizeSnowUncertainty(
      { p10Cm: 4, p50Cm: 16, p90Cm: 34 },
      45,
      [
        {
          modelId: "hrrr",
          displayName: "HRRR",
          provider: "NOAA",
          resolutionKm: 3,
          weight: 0.4,
          snow24hCm: 32,
          snow48hCm: 40,
          snow7dCm: 45,
          initializedAt: "2026-01-10T00:00Z",
        },
        {
          modelId: "gfs",
          displayName: "GFS",
          provider: "NOAA",
          resolutionKm: 13,
          weight: 0.2,
          snow24hCm: 8,
          snow48hCm: 14,
          snow7dCm: 20,
          initializedAt: "2026-01-10T00:00Z",
        },
      ],
    );
    expect(summary.confidenceTier).toBe("low");
    expect(summary.confidenceLabel).toBe("Wide spread");
    expect(summary.spreadCm).toBe(30);
    expect(summary.modelDivergenceNote).toBe("HRRR 32 cm vs GFS 8 cm");
    expect(summary.prob12InPct).toBeGreaterThanOrEqual(10);
  });
});
