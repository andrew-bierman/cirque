import CirqueCore
import Foundation
import Testing

@Suite("CirqueCore Contract & Engine Tests")
struct CirqueCoreTests {
    @Test("Decodes bundled resorts.json fixture")
    func decodesResortsFixture() throws {
        let resorts = try CirqueFixtures.loadResorts()
        #expect(resorts.count >= 32)

        let slugs = Set(resorts.map(\.slug))
        for expectedSlug in ["alta", "whistler-blackcomb", "zermatt", "niseko", "portillo", "remarkables"] {
            #expect(slugs.contains(expectedSlug))
        }

        let alta = resorts.first { $0.slug == "alta" }
        #expect(alta != nil)
        #expect(alta?.name == "Alta Ski Area")
        #expect(alta?.region == "Utah Wasatch")
        #expect(alta?.featured == true)
        #expect(alta?.bands.mid.elevationM == 2945)
        #expect(alta?.bands.summit.label == "Mt. Baldy")
        #expect(alta?.stations.count == 2)
        #expect(alta?.stations.first?.network == .snotel)
    }

    @Test("Decodes bundled forecast-alta.json fixture")
    func decodesAltaForecastFixture() throws {
        let forecast = try CirqueFixtures.loadAltaForecast()
        #expect(forecast.resortSlug == "alta")
        #expect(forecast.briefing.powderDayAlert == true)
        #expect(forecast.briefing.windHoldRisk == .low)
        #expect(forecast.briefing.modelAgreementPct == 86)

        #expect(forecast.bands.base.snow24h.p50Cm == 13.5)
        #expect(forecast.bands.mid.snow24h.p50Cm == 18.2)
        #expect(forecast.bands.summit.snow24h.p50Cm == 21.8)
        #expect(forecast.bands.mid.snowQuality == .blower)
        #expect(forecast.bands.mid.powderScore == 9.1)

        #expect(forecast.bands.mid.hourly.count == 1)
        #expect(forecast.bands.mid.daily.count == 1)
        #expect(forecast.models.count == 4)
        #expect(forecast.provenance.cacheStatus == .live)
    }

    @Test("Decodes bundled forecast-alta-enriched.json fixture")
    func decodesEnrichedAltaForecastFixture() throws {
        let forecast = try CirqueFixtures.loadEnrichedAltaForecast()
        #expect(forecast.resortSlug == "alta")
        #expect(forecast.bands.mid.hourlyHighlights?.peakSnowHour?.snowfallCm == 3.2)
        #expect(forecast.bands.mid.hourlyHighlights?.total7dSnowCm == 51.0)
        #expect(
            forecast.bands.mid.microclimateNote
                == "Little Cottonwood NW flow enhances dendritic snowfall at Collins Mid."
        )
    }

    @Test("Decodes bundled accuracy-scorecard.json fixture")
    func decodesAccuracyScorecardFixture() throws {
        let scorecard = try CirqueFixtures.loadAccuracyScorecard()
        #expect(scorecard.powderBenchCompatible == true)
        #expect(scorecard.models.count == 5)
        #expect(scorecard.horizons.count == 4)

        let cirqueML = scorecard.models.first { $0.modelId == "cirque_ml_v1" }
        #expect(cirqueML?.category == .cirqueML)
        #expect((cirqueML?.maeCm ?? 0) > 0)
        #expect((cirqueML?.skillScoreVsRaw ?? 0) > 0)
        #expect(scorecard.horizons.first?.horizonHours == 24)
        #expect((scorecard.horizons.first?.improvementPct ?? 0) > 0)
    }

    @Test("Decodes bundled dashboard.json fixture")
    func decodesDashboardFixture() throws {
        let dashboard = try CirqueFixtures.loadDashboard()
        #expect(dashboard.topResortSlug == "alta")
        #expect(dashboard.totalResortsTracked == 42)
        #expect(dashboard.activeStormCount == 6)
        #expect(dashboard.leaders.count == 1)
        #expect(dashboard.leaders.first?.snowQuality == .blower)
    }

    @Test("Decodes bundled live-verification-summary.json fixture")
    func decodesLiveVerificationSummaryFixture() throws {
        let summary = try CirqueFixtures.loadLiveVerificationSummary()
        #expect(summary.sampleCount == 148)
        #expect(summary.lastVerifiedAt == "2026-12-10T06:00:00Z")
        #expect(summary.source == .d1)
        #expect(summary.models.count == 2)
        #expect(summary.models.first?.modelId == "cirque_ml_v3")
        #expect(summary.models.first?.coverage80pct == 0.81)
        #expect(summary.models.last?.coverage80pct == nil)
    }

    @Test("PowderAlertEngine triggers when thresholds are met")
    func powderAlertTriggers() throws {
        let forecast = try CirqueFixtures.loadAltaForecast()
        let rule = PowderAlertRule(
            resortSlug: "alta",
            preferredBand: .mid,
            minSnow24hCm: 15.0,
            minPowderScore: 8.5,
            isEnabled: true
        )

        let matches = PowderAlertEngine.evaluate(forecast: forecast, rules: [rule])
        #expect(matches.count == 1)
        #expect(matches.first?.resortSlug == "alta")
        #expect(matches.first?.band == .mid)
        #expect(matches.first?.snow24hCm == 18.2)
    }

    @Test("PowderAlertEngine filters by threshold, band, resort, and enabled state")
    func powderAlertFilters() throws {
        let forecast = try CirqueFixtures.loadAltaForecast()

        let tooHighSnow = PowderAlertRule(resortSlug: "alta", preferredBand: .base, minSnow24hCm: 15.0, minPowderScore: 7.0)
        let tooHighScore = PowderAlertRule(resortSlug: "alta", preferredBand: .mid, minSnow24hCm: 10.0, minPowderScore: 9.5)
        let wrongResort = PowderAlertRule(resortSlug: "snowbird", preferredBand: .mid, minSnow24hCm: 5.0, minPowderScore: 5.0)
        let disabled = PowderAlertRule(resortSlug: nil, preferredBand: .summit, minSnow24hCm: 5.0, minPowderScore: 5.0, isEnabled: false)
        let wildcardMatch = PowderAlertRule(resortSlug: nil, preferredBand: .summit, minSnow24hCm: 20.0, minPowderScore: 8.5, isEnabled: true)

        let matches = PowderAlertEngine.evaluate(
            forecast: forecast,
            rules: [tooHighSnow, tooHighScore, wrongResort, disabled, wildcardMatch]
        )
        #expect(matches.count == 1)
        #expect(matches.first?.band == .summit)
    }

    @Test("CirqueUnits converts and formats imperial and metric values")
    func unitConversionsAndFormatting() {
        #expect(abs(CirqueUnits.cmToInches(25.4) - 10.0) < 0.001)
        #expect(abs(CirqueUnits.inchesToCm(10.0) - 25.4) < 0.001)
        #expect(abs(CirqueUnits.celsiusToFahrenheit(0.0) - 32.0) < 0.001)
        #expect(abs(CirqueUnits.celsiusToFahrenheit(-10.0) - 14.0) < 0.001)
        #expect(abs(CirqueUnits.kphToMph(100.0) - 62.1371) < 0.01)
        #expect(abs(CirqueUnits.metersToFeet(1000.0) - 3280.84) < 0.1)

        #expect(CirqueUnits.formatSnow(18.2, unit: .metric) == "18.2 cm")
        #expect(CirqueUnits.formatSnow(25.4, unit: .imperial) == "10.0\"")
        #expect(CirqueUnits.formatTemp(-8.6, unit: .metric) == "-9°C")
        #expect(CirqueUnits.formatTemp(0.0, unit: .imperial) == "32°F")

        let range = SnowRange(p10Cm: 12.7, p50Cm: 18.2, p90Cm: 25.4)
        #expect(CirqueUnits.formatSnowRange(range, unit: .metric) == "13–25 cm")
        #expect(CirqueUnits.formatSnowRange(range, unit: .imperial) == "5–10\"")
    }

    @Test("Decodes AlertsResponse and WeatherAlert JSON")
    func decodesAlertsResponse() throws {
        let json = """
        {
          "resortSlug": "alta",
          "resortName": "Alta Ski Area",
          "alerts": [
            {
              "id": "nws-slc-1",
              "event": "Winter Storm Warning",
              "severity": "severe",
              "headline": "Winter Storm Warning for Wasatch Mountains",
              "description": "Heavy snow expected above 7000 feet.",
              "startsAt": "2026-12-10T06:00:00Z",
              "expiresAt": "2026-12-11T12:00:00Z",
              "source": "NOAA NWS"
            },
            {
              "id": "nws-slc-2",
              "event": "Wind Advisory",
              "severity": "unexpected_value",
              "headline": "Gusty ridge winds expected",
              "description": "Ridge gusts up to 55 mph.",
              "startsAt": "2026-12-10T08:00:00Z",
              "expiresAt": "2026-12-10T20:00:00Z",
              "source": "NOAA NWS"
            }
          ],
          "updatedAt": "2026-12-10T05:00:00Z"
        }
        """
        let response = try JSONDecoder().decode(AlertsResponse.self, from: Data(json.utf8))
        #expect(response.id == "alta")
        #expect(response.resortSlug == "alta")
        #expect(response.resortName == "Alta Ski Area")
        #expect(response.updatedAt == "2026-12-10T05:00:00Z")
        #expect(response.alerts.count == 2)

        let first = try #require(response.alerts.first)
        #expect(first.id == "nws-slc-1")
        #expect(first.event == "Winter Storm Warning")
        #expect(first.severity == .severe)
        #expect(first.headline == "Winter Storm Warning for Wasatch Mountains")
        #expect(first.description == "Heavy snow expected above 7000 feet.")
        #expect(first.source == "NOAA NWS")

        #expect(response.alerts.last?.severity == .unknown)
    }

    @Test("Decodes SearchLocationResult JSON for curated and global locations")
    func decodesSearchLocationResult() throws {
        let json = """
        [
          {
            "name": "Zermatt",
            "region": "Valais",
            "country": "CH",
            "latitude": 46.0207,
            "longitude": 7.7491,
            "elevationM": 1620,
            "timezone": "Europe/Zurich",
            "isCurated": false
          },
          {
            "slug": "alta",
            "name": "Alta Ski Area",
            "region": "Utah Wasatch",
            "country": "US",
            "latitude": 40.5885,
            "longitude": -111.638,
            "elevationM": 2945,
            "timezone": "America/Denver",
            "isCurated": true
          }
        ]
        """
        let results = try JSONDecoder().decode([SearchLocationResult].self, from: Data(json.utf8))
        #expect(results.count == 2)

        let zermatt = results[0]
        #expect(zermatt.slug == nil)
        #expect(zermatt.name == "Zermatt")
        #expect(zermatt.region == "Valais")
        #expect(zermatt.country == "CH")
        #expect(zermatt.elevationM == 1620)
        #expect(zermatt.timezone == "Europe/Zurich")
        #expect(zermatt.isCurated == false)
        #expect(!zermatt.id.isEmpty)

        let alta = results[1]
        #expect(alta.slug == "alta")
        #expect(alta.id == "alta")
        #expect(alta.isCurated == true)
    }

    @Test("Decodes HourlyHighlights with populated and nullable fields")
    func decodesHourlyHighlights() throws {
        let json = """
        {
          "peakSnowHour": {
            "time": "2026-12-10T12:00:00Z",
            "snowfallCm": 4.8,
            "slr": 16.5
          },
          "peakGustHour": {
            "time": "2026-12-10T15:00:00Z",
            "windGustKph": 64.0,
            "windKph": 42.0
          },
          "minTempC": -14.2,
          "maxTempC": -5.1,
          "minSnowLineM": 1650.0,
          "maxSnowLineM": 2100.0,
          "total24hSnowCm": 22.5,
          "total72hSnowCm": 48.0,
          "total7dSnowCm": 74.3
        }
        """
        let highlights = try JSONDecoder().decode(HourlyHighlights.self, from: Data(json.utf8))
        #expect(highlights.peakSnowHour?.snowfallCm == 4.8)
        #expect(highlights.peakSnowHour?.slr == 16.5)
        #expect(highlights.peakGustHour?.windGustKph == 64.0)
        #expect(highlights.minTempC == -14.2)
        #expect(highlights.maxTempC == -5.1)
        #expect(highlights.minSnowLineM == 1650.0)
        #expect(highlights.maxSnowLineM == 2100.0)
        #expect(highlights.total24hSnowCm == 22.5)
        #expect(highlights.total72hSnowCm == 48.0)
        #expect(highlights.total7dSnowCm == 74.3)

        let nullableJson = """
        {
          "peakSnowHour": null,
          "peakGustHour": null,
          "minTempC": -4.0,
          "maxTempC": 2.0,
          "minSnowLineM": null,
          "maxSnowLineM": null,
          "total24hSnowCm": 0.0,
          "total72hSnowCm": 0.0,
          "total7dSnowCm": 0.0
        }
        """
        let empty = try JSONDecoder().decode(HourlyHighlights.self, from: Data(nullableJson.utf8))
        #expect(empty.peakSnowHour == nil)
        #expect(empty.peakGustHour == nil)
        #expect(empty.minSnowLineM == nil)
        #expect(empty.maxSnowLineM == nil)
    }

    @Test("Decodes DashboardResponse JSON")
    func decodesDashboardResponse() throws {
        let json = """
        {
          "generatedAt": "2026-12-10T06:00:00Z",
          "engineVersion": "0.6.0",
          "mlModelVersion": "cirque_ml_v1",
          "leaders": [
            {
              "slug": "alta",
              "name": "Alta Ski Area",
              "region": "Utah Wasatch",
              "country": "US",
              "midElevationM": 2945,
              "snow24h": { "p10Cm": 12.0, "p50Cm": 18.2, "p90Cm": 24.5 },
              "snow48h": { "p10Cm": 20.0, "p50Cm": 28.0, "p90Cm": 36.0 },
              "snow7d": { "p10Cm": 35.0, "p50Cm": 52.4, "p90Cm": 68.0 },
              "avgSlr24h": 15.2,
              "snowQuality": "blower",
              "powderScore": 9.1,
              "confidencePct": 86,
              "currentTempC": -9.5,
              "windHoldRisk": "low"
            }
          ],
          "totalResortsTracked": 32,
          "activeStormCount": 6,
          "maxSnow7dCm": 52.4,
          "topResortSlug": "alta",
          "summaryHeadline": "6 active storms (>=15 cm 7d) across 32 tracked resorts; Alta Ski Area leads with 52.4 cm."
        }
        """
        let dashboard = try JSONDecoder().decode(DashboardResponse.self, from: Data(json.utf8))
        #expect(dashboard.totalResortsTracked == 32)
        #expect(dashboard.activeStormCount == 6)
        #expect(dashboard.maxSnow7dCm == 52.4)
        #expect(dashboard.topResortSlug == "alta")
        #expect(dashboard.leaders.count == 1)
        #expect(dashboard.leaders.first?.slug == "alta")
        #expect(dashboard.leaders.first?.snowQuality == .blower)
    }

    @Test("ForecastDiskCache round-trips forecast and dashboard payloads")
    func diskCacheRoundTrip() async throws {
        let cachesBase = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first!
        let testDir = cachesBase.appendingPathComponent("cirque-cache-test-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: testDir) }

        let cache = ForecastDiskCache(directoryURL: testDir)
        let forecast = try CirqueFixtures.loadAltaForecast()
        let cachedDate = Date(timeIntervalSince1970: 1_765_344_000)

        try await cache.saveForecast(forecast, for: "alta", cachedAt: cachedDate)
        let loadedForecast = await cache.loadForecast(for: "alta")
        #expect(loadedForecast?.forecast == forecast)
        #expect(loadedForecast?.cachedAt == cachedDate)
        #expect(await cache.loadForecast(for: "nonexistent") == nil)

        let resorts = try CirqueFixtures.loadResorts()
        let compare = CirqueFixtures.sampleCompareItems(resorts: resorts, altaForecast: forecast)
        let dashboard = CirqueFixtures.sampleDashboard(from: compare)
        try await cache.saveDashboard(dashboard, cachedAt: cachedDate)

        let loadedDashboard = await cache.loadDashboard()
        #expect(loadedDashboard?.dashboard == dashboard)
        #expect(loadedDashboard?.cachedAt == cachedDate)

        try await cache.clearAll()
        #expect(await cache.loadForecast(for: "alta") == nil)
        #expect(await cache.loadDashboard() == nil)
    }

    @Test("ResortStore falls back to ForecastDiskCache and formats offline age")
    @MainActor
    func resortStoreOfflineFallback() async throws {
        let cachesBase = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first!
        let testDir = cachesBase.appendingPathComponent("cirque-store-test-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: testDir) }

        let cache = ForecastDiskCache(directoryURL: testDir)
        let forecast = try CirqueFixtures.loadAltaForecast()
        let resorts = try CirqueFixtures.loadResorts()
        let compare = CirqueFixtures.sampleCompareItems(resorts: resorts, altaForecast: forecast)
        let dashboard = CirqueFixtures.sampleDashboard(from: compare)

        let now = Date(timeIntervalSince1970: 1_765_351_200)
        let twoHoursAgo = now.addingTimeInterval(-7200)
        try await cache.saveForecast(forecast, for: "alta", cachedAt: twoHoursAgo)
        try await cache.saveDashboard(dashboard, cachedAt: twoHoursAgo)

        let suiteName = "cirque-test-\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suiteName)!
        defer { defaults.removePersistentDomain(forName: suiteName) }

        let unreachableClient = CirqueAPIClient(baseURL: URL(string: "http://127.0.0.1:1")!)
        let store = ResortStore(apiClient: unreachableClient, defaults: defaults, diskCache: cache)

        await store.loadInitialData()

        #expect(store.usingOfflineFallback == true)
        #expect(store.forecasts["alta"] == forecast)
        #expect(store.forecastCachedAt["alta"] == twoHoursAgo)
        #expect(store.dashboard == dashboard)
        #expect(store.dashboardCachedAt == twoHoursAgo)
        #expect(store.offlineStatusLabel(for: twoHoursAgo, now: now) == "Offline · Cached 2h ago")
        #expect(store.offlineStatusLabel(for: nil, now: now) == "Offline · Bundled preview")
    }

    @Test("JsonRenderSpec decodes flat @cirque/ui-spec wire payload")
    func jsonRenderSpecDecodes() throws {
        let json = """
        {
          "root": "root",
          "elements": {
            "root": {
              "type": "Stack",
              "props": { "direction": "vertical", "gap": "lg" },
              "children": ["elevation-bands-section"]
            },
            "elevation-bands-section": {
              "type": "Section",
              "props": { "title": "Elevation Bands" },
              "children": ["elevation-bands-table"]
            },
            "elevation-bands-table": {
              "type": "Table",
              "props": {
                "headers": ["Band", "24h Snow"],
                "rows": [["summit", "22.0 cm"]]
              }
            }
          },
          "state": { "resortSlug": "alta" }
        }
        """
        let spec = try JSONDecoder().decode(JsonRenderSpec.self, from: Data(json.utf8))
        #expect(spec.root == "root")
        #expect(spec.elements["root"]?.type == "Stack")
        #expect(spec.elements["root"]?.children == ["elevation-bands-section"])
        #expect(spec.elements["elevation-bands-table"]?.type == "Table")
        #expect(spec.state?["resortSlug"] == .string("alta"))
    }
}
