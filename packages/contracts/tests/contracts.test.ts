import { describe, expect, it } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import accuracyFixture from "../fixtures/accuracy-scorecard.json";
import dashboardFixture from "../fixtures/dashboard.json";
import forecastAltaEnrichedFixture from "../fixtures/forecast-alta-enriched.json";
import forecastAltaFixture from "../fixtures/forecast-alta.json";
import liveVerificationFixture from "../fixtures/live-verification-summary.json";
import travelDonnerFixture from "../fixtures/travel-corridor-donner.json";
import travelLccFixture from "../fixtures/travel-corridor-lcc.json";
import {
  AccuracyScorecardSchema,
  AlertsResponseSchema,
  DashboardResponseSchema,
  ForecastResponseSchema,
  HourlyHighlightsSchema,
  LiveVerificationSummarySchema,
  RESORTS_CATALOG,
  ResortSchema,
  SearchLocationResultSchema,
  SeasonModeSchema,
  SummerMetricsSchema,
  TravelCorridorResultSchema,
  TravelCorridorsListResponseSchema,
  USER_STATE_SCHEMA_VERSION,
  UserStateV1Schema,
  createDefaultUserState,
  dedupeSavedMountains,
  getResortBySlug,
  migrateUserState,
  parseImportedUserState,
  serializeUserState,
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

  it("migrates legacy v0 snapshots, deduplicates saved mountains, and handles corrupt or future payloads", () => {
    const defaults = createDefaultUserState("chamonix", "2026-12-10T12:00:00Z");
    expect(defaults.schemaVersion).toBe(USER_STATE_SCHEMA_VERSION);
    expect(defaults.savedMountains).toEqual([]);
    expect(defaults.preferences.selectedResortSlug).toBe("chamonix");
    expect(UserStateV1Schema.safeParse(defaults).success).toBe(true);

    const legacyMigrated = migrateUserState(null, {
      unit: "metric",
      theme: "dark",
      selectedResortSlug: "niseko",
      savedMountains: [
        {
          kind: "curated",
          slug: "niseko",
          name: "Niseko United",
          region: "Hokkaido",
          country: "JP",
        },
        {
          kind: "curated",
          slug: "niseko",
          name: "Niseko United",
          region: "Hokkaido",
          country: "JP",
        },
        { kind: "curated", slug: "" }, // invalid entry filtered safely
      ],
    });
    expect(legacyMigrated.schemaVersion).toBe(1);
    expect(legacyMigrated.preferences).toEqual({
      unit: "metric",
      theme: "dark",
      selectedResortSlug: "niseko",
    });
    expect(legacyMigrated.savedMountains).toHaveLength(1);
    expect(legacyMigrated.savedMountains[0]?.kind).toBe("curated");

    const futurePayload = migrateUserState({
      schemaVersion: 99,
      updatedAt: "2027-01-01T00:00:00Z",
      preferences: { unit: "metric", theme: "dark", selectedResortSlug: "zermatt" },
      savedMountains: [
        {
          kind: "point",
          id: "46.0207,7.7491",
          name: "Zermatt",
          latitude: 46.0207,
          longitude: 7.7491,
          elevationM: 2950,
        },
      ],
    });
    expect(futurePayload.schemaVersion).toBe(1);
    expect(futurePayload.preferences.selectedResortSlug).toBe("zermatt");
    expect(futurePayload.savedMountains).toHaveLength(1);

    const deduped = dedupeSavedMountains([
      ...futurePayload.savedMountains,
      ...futurePayload.savedMountains,
    ]);
    expect(deduped).toHaveLength(1);

    const serialized = serializeUserState(legacyMigrated);
    expect(parseImportedUserState(serialized)).toEqual(legacyMigrated);
    expect(parseImportedUserState("{not-json")).toBeNull();
  });

  it("validates HourlyHighlightsSchema and DashboardResponseSchema", () => {
    const emptyHighlights = HourlyHighlightsSchema.safeParse({
      peakSnowHour: null,
      peakGustHour: null,
      minTempC: 0,
      maxTempC: 0,
      minSnowLineM: null,
      maxSnowLineM: null,
      total24hSnowCm: 0,
      total72hSnowCm: 0,
      total7dSnowCm: 0,
    });
    expect(emptyHighlights.success).toBe(true);

    const populatedHighlights = HourlyHighlightsSchema.safeParse({
      peakSnowHour: { time: "2026-12-10T12:00", snowfallCm: 3.4, slr: 14.2 },
      peakGustHour: { time: "2026-12-10T15:00", windGustKph: 62.5, windKph: 38.0 },
      minTempC: -12.4,
      maxTempC: -2.1,
      minSnowLineM: 1850,
      maxSnowLineM: 2400,
      total24hSnowCm: 18.5,
      total72hSnowCm: 32.0,
      total7dSnowCm: 48.2,
    });
    expect(populatedHighlights.success).toBe(true);

    const dashboard = DashboardResponseSchema.safeParse({
      generatedAt: "2026-12-10T12:00:00Z",
      engineVersion: "0.1.0",
      mlModelVersion: "slr-rf-lgbm-v1",
      leaders: [],
      totalResortsTracked: 0,
      activeStormCount: 0,
      maxSnow7dCm: 0,
      topResortSlug: null,
      summaryHeadline: "No resorts tracked.",
    });
    expect(dashboard.success).toBe(true);
  });

  it("validates golden dashboard, enriched forecast, and live verification summary fixtures", () => {
    const dashboard = DashboardResponseSchema.safeParse(dashboardFixture);
    expect(dashboard.success).toBe(true);

    const enrichedForecast = ForecastResponseSchema.safeParse(forecastAltaEnrichedFixture);
    expect(enrichedForecast.success).toBe(true);

    const liveSummary = LiveVerificationSummarySchema.safeParse(liveVerificationFixture);
    expect(liveSummary.success).toBe(true);
  });

  it("keeps shared JSON fixtures byte-identical between packages/contracts and apps/apple", () => {
    const testsDir = dirname(fileURLToPath(import.meta.url));
    const contractsFixturesDir = resolve(testsDir, "../fixtures");
    const appleResourcesDir = resolve(testsDir, "../../../apps/apple/Sources/CirqueCore/Resources");

    const contractFiles = readdirSync(contractsFixturesDir)
      .filter((name) => name.endsWith(".json"))
      .sort();
    const appleFiles = readdirSync(appleResourcesDir)
      .filter((name) => name.endsWith(".json"))
      .sort();

    expect(appleFiles).toEqual(contractFiles);
    for (const file of contractFiles) {
      const contractBytes = readFileSync(resolve(contractsFixturesDir, file));
      const appleBytes = readFileSync(resolve(appleResourcesDir, file));
      expect(contractBytes.equals(appleBytes)).toBe(true);
    }
  });

  it("validates SeasonModeSchema and optional SummerMetricsSchema on BandForecast", () => {
    expect(SeasonModeSchema.safeParse("winter").success).toBe(true);
    expect(SeasonModeSchema.safeParse("summer").success).toBe(true);
    expect(SeasonModeSchema.safeParse("spring").success).toBe(false);

    const validSummer = SummerMetricsSchema.safeParse({
      trailScore: 8.6,
      lightningRisk: "low",
      convectiveWindow: "Clear / Low afternoon risk",
      trailCondition: "Dry Alpine",
      precip24hMm: 0.4,
      peakGust24hKph: 24,
    });
    expect(validSummer.success).toBe(true);

    const invalidSummer = SummerMetricsSchema.safeParse({
      trailScore: 11,
      lightningRisk: "extreme",
      convectiveWindow: "14:00–17:00",
      trailCondition: "Dry Alpine",
      precip24hMm: -1,
      peakGust24hKph: 20,
    });
    expect(invalidSummer.success).toBe(false);

    const withSummer = ForecastResponseSchema.safeParse({
      ...forecastAltaFixture,
      bands: {
        ...forecastAltaFixture.bands,
        mid: {
          ...forecastAltaFixture.bands.mid,
          summerMetrics: validSummer.data,
        },
      },
    });
    expect(withSummer.success).toBe(true);
  });

  it("validates TravelCorridorResultSchema and TravelCorridorsListResponseSchema golden fixtures", () => {
    const lcc = TravelCorridorResultSchema.safeParse(travelLccFixture);
    expect(lcc.success).toBe(true);

    const donner = TravelCorridorResultSchema.safeParse(travelDonnerFixture);
    expect(donner.success).toBe(true);

    const list = TravelCorridorsListResponseSchema.safeParse({
      corridors: [travelLccFixture.corridor, travelDonnerFixture.corridor],
    });
    expect(list.success).toBe(true);

    const invalid = TravelCorridorResultSchema.safeParse({
      ...travelLccFixture,
      road: { ...travelLccFixture.road, status: "open" },
    });
    expect(invalid.success).toBe(false);
  });
});
