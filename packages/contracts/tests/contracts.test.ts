import { describe, expect, it } from "bun:test";
import accuracyFixture from "../fixtures/accuracy-scorecard.json";
import forecastAltaFixture from "../fixtures/forecast-alta.json";
import {
  AccuracyScorecardSchema,
  ForecastResponseSchema,
  RESORTS_CATALOG,
  ResortSchema,
  getResortBySlug,
} from "../src";

describe("@cirque/contracts", () => {
  it("validates all curated Wasatch and global resorts", () => {
    expect(RESORTS_CATALOG.length).toBeGreaterThanOrEqual(14);
    for (const resort of RESORTS_CATALOG) {
      const parsed = ResortSchema.safeParse(resort);
      expect(parsed.success).toBe(true);
    }
    const alta = getResortBySlug("alta");
    expect(alta?.name).toBe("Alta Ski Area");
    expect(alta?.bands.mid.elevationM).toBe(2945);
  });

  it("validates golden accuracy scorecard fixture", () => {
    const parsed = AccuracyScorecardSchema.safeParse(accuracyFixture);
    expect(parsed.success).toBe(true);
  });

  it("validates golden alta forecast fixture", () => {
    const parsed = ForecastResponseSchema.safeParse(forecastAltaFixture);
    expect(parsed.success).toBe(true);
  });
});
