import { describe, expect, it } from "bun:test";
import accuracyFixture from "../fixtures/accuracy-scorecard.json";
import forecastAltaFixture from "../fixtures/forecast-alta.json";
import {
  AccuracyScorecardSchema,
  AlertsResponseSchema,
  ForecastResponseSchema,
  RESORTS_CATALOG,
  ResortSchema,
  SearchLocationResultSchema,
  getResortBySlug,
} from "../src";

describe("@cirque/contracts", () => {
  it("validates all curated Wasatch and global resorts", () => {
    expect(RESORTS_CATALOG.length).toBeGreaterThanOrEqual(40);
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

  it("validates weather alert and global search schemas", () => {
    const alertRes = AlertsResponseSchema.safeParse({
      resortSlug: "alta",
      resortName: "Alta Ski Area",
      alerts: [
        {
          id: "nws-slc-1",
          event: "Winter Storm Warning",
          severity: "severe",
          headline: "Winter Storm Warning for Wasatch Mountains",
          description: "Heavy snow expected above 7000 feet.",
          startsAt: "2026-12-10T06:00:00Z",
          expiresAt: "2026-12-11T12:00:00Z",
          source: "NOAA NWS",
        },
      ],
      updatedAt: "2026-12-10T05:00:00Z",
    });
    expect(alertRes.success).toBe(true);

    const searchRes = SearchLocationResultSchema.safeParse({
      name: "Zermatt",
      region: "Valais",
      country: "CH",
      latitude: 46.0207,
      longitude: 7.7491,
      elevationM: 1620,
      timezone: "Europe/Zurich",
      isCurated: false,
    });
    expect(searchRes.success).toBe(true);
  });
});
