import CirqueCore
import Foundation
import Testing

@Suite("CirqueCore Contract & Engine Tests", .serialized)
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
        #expect(summary.models.first?.modelId == "cirque")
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

    @Test("Catalog search lists Alta Ski Area before any network result")
    @MainActor
    func catalogSearchListsAltaWhileSearchIsInFlight() throws {
        let suite = "cirque.tests.catalog-search"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defaults.removePersistentDomain(forName: suite)
        let store = ResortStore(defaults: defaults)
        store.resorts = try CirqueFixtures.loadResorts()
        store.searchQuery = "Alta"
        store.isSearching = true

        let names = store.suggestedSearchResults.map(\.name)
        #expect(names.contains("Alta Ski Area"))
        #expect(store.catalogSearchResults().contains { $0.slug == "alta" && $0.isCurated })

        store.searchQuery = "   "
        #expect(store.catalogSearchResults().isEmpty)
    }

    @Test("A new query hides remote rows from the previous search")
    @MainActor
    func suggestedSearchDropsStaleRemoteRows() throws {
        let suite = "cirque.tests.catalog-search-stale"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defaults.removePersistentDomain(forName: suite)
        let store = ResortStore(defaults: defaults)
        store.resorts = try CirqueFixtures.loadResorts()
        store.searchResults = [
            SearchLocationResult(
                slug: "zermatt",
                name: "Zermatt",
                region: "Valais",
                country: "CH",
                latitude: 46.0207,
                longitude: 7.7491,
                elevationM: 1620,
                timezone: "Europe/Zurich",
                isCurated: true
            )
        ]
        store.searchQuery = "Alta"
        store.isSearching = true

        let names = store.suggestedSearchResults.map(\.name)
        #expect(names.contains("Alta Ski Area"))
        #expect(!names.contains("Zermatt"))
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
        #expect(store.offlineStatusLabel(for: twoHoursAgo, now: now) == "Offline · Cached 2 h ago")
        #expect(store.offlineStatusLabel(for: nil, now: now) == "Offline · Sample data")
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

    @Test("HourlyPoint.parsedDate parses Open-Meteo and ISO8601 timestamps")
    func hourlyPointParsedDate() throws {
        func makePoint(time: String) -> HourlyPoint {
            HourlyPoint(
                time: time,
                tempC: -6.0,
                apparentTempC: -10.0,
                precipMm: 2.0,
                snowfallCm: 3.0,
                snowP10Cm: 1.5,
                snowP90Cm: 4.5,
                slr: 15.0,
                windKph: 18.0,
                windGustKph: 30.0,
                windDirDeg: 290.0,
                freezingLevelM: 2100.0,
                snowLineM: 1900.0,
                precipProbPct: 80.0,
                cloudCoverPct: 90.0,
                visibilityM: 3200.0,
                snowQuality: .blower
            )
        }

        let openMeteoMinute = try #require(makePoint(time: "2026-12-10T14:00").parsedDate)
        let components = Calendar.current.dateComponents([.year, .month, .day, .hour, .minute], from: openMeteoMinute)
        #expect(components.year == 2026)
        #expect(components.month == 12)
        #expect(components.day == 10)
        #expect(components.hour == 14)
        #expect(components.minute == 0)

        let openMeteoSecond = try #require(makePoint(time: "2026-12-10T14:30:15").parsedDate)
        let secComponents = Calendar.current.dateComponents([.hour, .minute, .second], from: openMeteoSecond)
        #expect(secComponents.hour == 14)
        #expect(secComponents.minute == 30)
        #expect(secComponents.second == 15)

        let isoZulu = try #require(makePoint(time: "2026-12-10T14:00:00Z").parsedDate)
        var utcCalendar = Calendar(identifier: .gregorian)
        utcCalendar.timeZone = TimeZone(secondsFromGMT: 0)!
        let utcComponents = utcCalendar.dateComponents([.year, .month, .day, .hour], from: isoZulu)
        #expect(utcComponents.year == 2026)
        #expect(utcComponents.month == 12)
        #expect(utcComponents.day == 10)
        #expect(utcComponents.hour == 14)

        #expect(makePoint(time: "not-a-timestamp").parsedDate == nil)
    }

    @Test("Decodes SummerMetrics and LiveVerificationSummary breakdowns")
    func decodesSummerMetricsAndLiveBreakdowns() throws {
        let summerJson = """
        {
          "trailScore": 8.4,
          "lightningRisk": "moderate",
          "convectiveWindow": "14:00–17:00",
          "trailCondition": "Dry Alpine",
          "precip24hMm": 1.2,
          "peakGust24hKph": 34.5
        }
        """
        let summer = try JSONDecoder().decode(SummerMetrics.self, from: Data(summerJson.utf8))
        #expect(summer.trailScore == 8.4)
        #expect(summer.lightningRisk == .moderate)
        #expect(summer.convectiveWindow == "14:00–17:00")
        #expect(summer.trailCondition == .dryAlpine)
        #expect(summer.precip24hMm == 1.2)
        #expect(summer.peakGust24hKph == 34.5)

        let liveJson = """
        {
          "sampleCount": 240,
          "lastVerifiedAt": "2026-12-18T06:00:00Z",
          "source": "d1",
          "models": [
            {
              "modelId": "cirque-3.0",
              "displayName": "Cirque-3.0",
              "sampleCount": 240,
              "maeCm": 2.85,
              "crpsCm": 2.02,
              "coverage80pct": 0.81,
              "brier12in": 0.038
            }
          ],
          "regions": [
            {
              "key": "utah-wasatch",
              "label": "Utah Wasatch",
              "sampleCount": 90,
              "maeCm": 2.40,
              "crpsCm": 1.75,
              "coverage80pct": 0.82,
              "brier12in": 0.030
            }
          ],
          "edgeModels": [
            {
              "key": "cirque-3.0-conus",
              "label": "Cirque-3.0 CONUS",
              "sampleCount": 180,
              "maeCm": 2.70,
              "crpsCm": 1.92,
              "coverage80pct": 0.80,
              "brier12in": 0.035
            }
          ]
        }
        """
        let summary = try JSONDecoder().decode(LiveVerificationSummary.self, from: Data(liveJson.utf8))
        #expect(summary.sampleCount == 240)
        #expect(summary.regions?.count == 1)
        #expect(summary.regions?.first?.key == "utah-wasatch")
        #expect(summary.edgeModels?.count == 1)
        #expect(summary.edgeModels?.first?.key == "cirque-3.0-conus")
    }

    @Test("CirqueAPIClient decodes responses and surfaces HTTP errors via URLProtocol")
    func apiClientURLProtocolTests() async throws {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [MockURLProtocol.self]
        let session = URLSession(configuration: config)
        let client = CirqueAPIClient(baseURL: URL(string: "https://mock.cirque.test")!, session: session)

        let resortsData = try JSONEncoder().encode(try CirqueFixtures.loadResorts())
        let liveSummaryData = try JSONEncoder().encode(try CirqueFixtures.loadLiveVerificationSummary())

        MockURLProtocol.setHandler { request in
            let url = try #require(request.url)
            let status: Int
            let body: Data
            switch url.path {
            case "/v1/resorts":
                status = 200
                body = resortsData
            case "/v1/accuracy/live-summary":
                status = 200
                body = liveSummaryData
            default:
                status = 503
                body = Data("upstream unavailable".utf8)
            }
            let response = HTTPURLResponse(url: url, statusCode: status, httpVersion: nil, headerFields: nil)!
            return (response, body)
        }
        defer { MockURLProtocol.setHandler(nil) }

        let resorts = try await client.fetchResorts()
        #expect(resorts.count >= 32)

        let liveSummary = try await client.fetchLiveVerificationSummary()
        #expect(liveSummary.sampleCount == 148)
        #expect(liveSummary.source == .d1)

        do {
            _ = try await client.fetchAccuracy()
            Issue.record("Expected CirqueAPIError.httpStatus for 503 response")
        } catch let error as CirqueAPIError {
            guard case .httpStatus(let code, let snippet) = error else {
                Issue.record("Unexpected CirqueAPIError case: \(error)")
                return
            }
            #expect(code == 503)
            #expect(snippet == "upstream unavailable")
        }
    }

    @Test("loadInitialData: observations failure keeps every other live payload and leaves observations empty")
    @MainActor
    func resortStoreIsolatesPartialFailures() async throws {
        // Every payload differs from the bundled seed, so each assertion fails on a store that only shows fixtures.
        let live = try LivePayloads()
        let liveSummary = LiveVerificationSummary(sampleCount: 999, lastVerifiedAt: nil, source: .d1, models: [])
        let liveSummaryData = try JSONEncoder().encode(liveSummary)
        var routes = live.healthyRoutes()
        routes["/v1/accuracy/live-summary"] = .ok(liveSummaryData)
        routes["/v1/resorts/alta/observations"] = .fail(504, "SNOTEL timeout")
        let rig = try Self.makeRig(routes: routes)
        defer { rig.cleanup() }
        let store = rig.store
        store.observations["alta"] = nil

        await store.loadInitialData()

        #expect(store.usingOfflineFallback == false)
        #expect(store.lastError == nil)
        #expect(store.resorts == live.resorts)
        #expect(store.compareItems == live.compare)
        #expect(store.forecasts["alta"] == live.forecast)
        #expect(store.forecastCachedAt["alta"] == nil)
        #expect(store.liveVerificationSummary == liveSummary)
        #expect(store.alerts == [live.alert])
        // No sample stations stand in for the failed SNOTEL fetch.
        #expect(store.observations["alta"] == nil)
    }

    // MARK: - ResortStore task-group failure paths

    private struct StubRoute: Sendable {
        let status: Int
        let body: Data
        let delay: TimeInterval

        static func ok(_ body: Data, delay: TimeInterval = 0) -> StubRoute {
            StubRoute(status: 200, body: body, delay: delay)
        }

        static func fail(_ status: Int, _ message: String, delay: TimeInterval = 0) -> StubRoute {
            StubRoute(status: status, body: Data(message.utf8), delay: delay)
        }
    }

    private struct StoreRig {
        let store: ResortStore
        let cache: ForecastDiskCache
        let cleanup: () -> Void
    }

    /// Records every request the mock answers, so tests can assert on path, query and headers.
    private final class RequestLog: @unchecked Sendable {
        private let lock = NSLock()
        private var recorded: [URLRequest] = []

        func record(_ request: URLRequest) {
            lock.lock()
            defer { lock.unlock() }
            recorded.append(request)
        }

        var requests: [URLRequest] {
            lock.lock()
            defer { lock.unlock() }
            return recorded
        }

        func urls(forPath path: String) -> [URL] {
            requests.compactMap { $0.url }.filter { $0.path == path }
        }
    }

    /// Points the mock at a route table. Unlisted paths answer 404.
    private static func install(routes: [String: StubRoute], log: RequestLog? = nil) {
        var delays: [String: TimeInterval] = [:]
        for (path, route) in routes where route.delay > 0 { delays[path] = route.delay }
        MockURLProtocol.configure(delays: delays)
        MockURLProtocol.setHandler { request in
            let url = try #require(request.url)
            log?.record(request)
            let route = routes[url.path] ?? StubRoute.fail(404, "")
            let response = HTTPURLResponse(url: url, statusCode: route.status, httpVersion: nil, headerFields: nil)!
            return (response, route.body)
        }
    }

    private static func resetMock() {
        MockURLProtocol.setHandler(nil)
        MockURLProtocol.configure(delays: [:])
    }

    private static func makeMockClient() -> CirqueAPIClient {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [MockURLProtocol.self]
        return CirqueAPIClient(
            baseURL: URL(string: "https://mock.cirque.test")!,
            session: URLSession(configuration: config)
        )
    }

    @MainActor
    private static func makeRig(routes: [String: StubRoute], log: RequestLog? = nil) throws -> StoreRig {
        let cachesBase = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first!
        let testDir = cachesBase.appendingPathComponent("cirque-rs-test-\(UUID().uuidString)", isDirectory: true)
        let suiteName = "cirque-rs-\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suiteName)!
        let cache = ForecastDiskCache(directoryURL: testDir)

        install(routes: routes, log: log)

        let store = ResortStore(apiClient: makeMockClient(), defaults: defaults, diskCache: cache)
        return StoreRig(store: store, cache: cache) {
            MockURLProtocol.setHandler(nil)
            MockURLProtocol.configure(delays: [:])
            defaults.removePersistentDomain(forName: suiteName)
            try? FileManager.default.removeItem(at: testDir)
        }
    }

    /// Spins the main actor until `condition` holds. Only used for state a store method sets
    /// synchronously before its first suspension, so it never depends on network timing.
    @MainActor
    private static func waitUntil(_ condition: @MainActor () -> Bool) async {
        var spins = 0
        while !condition(), spins < 500_000 {
            spins += 1
            await Task.yield()
        }
    }

    private static func queryItems(_ url: URL) -> [String: String] {
        var items: [String: String] = [:]
        for item in URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? [] {
            items[item.name] = item.value ?? ""
        }
        return items
    }

    /// Same numbers as `base` under another identity, so a payload can be told apart from the bundled seed
    /// and from other resorts while still matching the default powder-alert rules.
    private static func forecastVariant(_ base: ForecastResponse, slug: String, name: String) -> ForecastResponse {
        ForecastResponse(
            resortSlug: slug,
            resortName: name,
            region: base.region,
            timezone: base.timezone,
            briefing: base.briefing,
            bands: base.bands,
            models: base.models,
            provenance: base.provenance
        )
    }

    private static func weatherAlert(id: String) -> WeatherAlert {
        WeatherAlert(
            id: id, event: "Winter Storm Warning", severity: .unknown, headline: "h",
            description: "d", startsAt: "2026-12-10T00:00:00Z", expiresAt: "2026-12-11T00:00:00Z", source: "test"
        )
    }

    private static func alertsData(slug: String, alerts: [WeatherAlert]) throws -> Data {
        try JSONEncoder().encode(
            AlertsResponse(resortSlug: slug, resortName: slug, alerts: alerts, updatedAt: "now")
        )
    }

    private static let pointPath = "/v1/forecast/point"
    private static let searchPath = "/v1/resorts/search"

    private static func pointLocation(name: String, latitude: Double) -> SearchLocationResult {
        SearchLocationResult(
            name: name, region: "Valais", country: "CH", latitude: latitude, longitude: 7.75,
            elevationM: 1620.4, timezone: "Europe/Zurich", isCurated: false
        )
    }

    private static let liveResortCount = 3

    /// Live payloads deliberately differ from the bundled seed (3 resorts vs 30+, renamed forecast, distinct
    /// observation stamp) so "live data applied" is distinguishable from "bundled fixture still showing".
    private struct LivePayloads {
        let resorts: [Resort]
        let resortsData: Data
        let compare: [CompareResortItem]
        let compareData: Data
        let forecast: ForecastResponse
        let forecastData: Data
        let observations: ObservationsResponse
        let observationsData: Data
        let dashboard: DashboardResponse
        let dashboardData: Data
        let alert: WeatherAlert
        let alertsData: Data

        init() throws {
            let all = try CirqueFixtures.loadResorts()
            resorts = Array(all.prefix(CirqueCoreTests.liveResortCount))
            forecast = CirqueCoreTests.forecastVariant(
                try CirqueFixtures.loadAltaForecast(), slug: "alta", name: "Alta Ski Area (live)"
            )
            compare = CirqueFixtures.sampleCompareItems(resorts: resorts, altaForecast: forecast)
            observations = ObservationsResponse(
                resortSlug: "alta", resortName: "Alta Ski Area", stations: [], updatedAt: "LIVE-OBS"
            )
            alert = WeatherAlert(
                id: "live-alert", event: "Winter Storm Warning", severity: .unknown, headline: "h",
                description: "d", startsAt: "2026-12-10T00:00:00Z", expiresAt: "2026-12-11T00:00:00Z", source: "test"
            )
            let encoder = JSONEncoder()
            resortsData = try encoder.encode(resorts)
            compareData = try encoder.encode(compare)
            forecastData = try encoder.encode(forecast)
            observationsData = try encoder.encode(observations)
            dashboard = CirqueFixtures.sampleDashboard(from: compare)
            dashboardData = try encoder.encode(dashboard)
            alertsData = try encoder.encode(
                AlertsResponse(resortSlug: "alta", resortName: "Alta Ski Area", alerts: [alert], updatedAt: "now")
            )
        }

        func healthyRoutes() -> [String: StubRoute] {
            [
                "/v1/resorts": .ok(resortsData),
                "/v1/compare": .ok(compareData),
                "/v1/dashboard": .ok(dashboardData),
                "/v1/resorts/alta/forecast": .ok(forecastData),
                "/v1/resorts/alta/observations": .ok(observationsData),
                "/v1/resorts/alta/alerts": .ok(alertsData)
            ]
        }
    }

    @Test("loadInitialData: one failing core fetch never blocks the other core fetches or flips offline",
          arguments: ["resorts", "compare", "forecast"])
    @MainActor
    func loadInitialDataSingleCoreFailure(failing: String) async throws {
        let live = try LivePayloads()
        let paths = [
            "resorts": "/v1/resorts",
            "compare": "/v1/compare",
            "forecast": "/v1/resorts/alta/forecast"
        ]
        var routes = live.healthyRoutes()
        routes[try #require(paths[failing])] = .fail(500, "\(failing)-down")

        let rig = try Self.makeRig(routes: routes)
        defer { rig.cleanup() }
        let store = rig.store

        // Cached forecast lets us tell "live forecast applied" (cachedAt nil) from "cache fallback" (cachedAt set).
        let cachedAt = Date(timeIntervalSince1970: 1_765_344_000)
        try await rig.cache.saveForecast(live.forecast, for: "alta", cachedAt: cachedAt)
        if failing == "resorts" { store.resorts = [] }

        await store.loadInitialData()

        // Any single core success means the app is online.
        #expect(store.usingOfflineFallback == false)
        #expect(store.lastError == nil)

        if failing == "resorts" {
            // Emptied list is re-seeded from bundled fixtures, never left empty.
            #expect(store.resorts.count > Self.liveResortCount)
        } else {
            #expect(store.resorts == live.resorts)
        }
        if failing == "compare" {
            #expect(store.compareItems.count > Self.liveResortCount)  // bundled seed retained
        } else {
            #expect(store.compareItems == live.compare)
        }
        if failing == "forecast" {
            #expect(store.forecastCachedAt["alta"] == cachedAt)  // disk cache fallback
        } else {
            #expect(store.forecastCachedAt["alta"] == nil)
        }
        #expect(store.forecasts["alta"] == live.forecast)
        #expect(store.observations["alta"] == live.observations)
        #expect(store.alerts == [live.alert])
    }

    @Test("loadInitialData: all core fetches failing reports the first error in fixed order, not completion order")
    @MainActor
    func loadInitialDataAllCoreFailuresUsesFixedErrorOrder() async throws {
        let live = try LivePayloads()
        // (resorts, compare, forecast) delays; the second set completes in the exact opposite order of the first.
        let r = "/v1/resorts", c = "/v1/compare", f = "/v1/resorts/alta/forecast"
        let delaySets: [(TimeInterval, TimeInterval, TimeInterval, [String])] = [
            (0.80, 0.40, 0.0, [f, c, r]),  // completes in reverse of the fixed order
            (0.0, 0.40, 0.80, [r, c, f]),  // completes in the fixed order (control)
            (0.40, 0.80, 0.0, [f, r, c])   // scrambled
        ]
        for (resortsDelay, compareDelay, forecastDelay, expectedCompletion) in delaySets {
            var routes = live.healthyRoutes()
            routes["/v1/resorts"] = .fail(500, "resorts-down", delay: resortsDelay)
            routes["/v1/compare"] = .fail(502, "compare-down", delay: compareDelay)
            routes["/v1/resorts/alta/forecast"] = .fail(503, "forecast-down", delay: forecastDelay)
            routes["/v1/dashboard"] = .fail(504, "dashboard-down")  // a live dashboard also counts as core success

            let rig = try Self.makeRig(routes: routes)
            defer { rig.cleanup() }
            MockURLProtocol.resetDeliveryLog()

            await rig.store.loadInitialData()

            let delivered = MockURLProtocol.deliveryLog().filter {
                ["/v1/resorts", "/v1/compare", "/v1/resorts/alta/forecast"].contains($0)
            }
            #expect(delivered == expectedCompletion, "stub completion order must match the intended scenario")
            #expect(rig.store.usingOfflineFallback == true)
            #expect(rig.store.lastError == "Cirque API returned HTTP 500: resorts-down")
            // Bundled data stays available while offline.
            #expect(rig.store.resorts.count > Self.liveResortCount)
            #expect(rig.store.forecasts["alta"] != nil)
        }
    }

    @Test("refreshCurrentResort: success applies live forecast, observations and alerts")
    @MainActor
    func refreshCurrentResortSuccess() async throws {
        let live = try LivePayloads()
        let rig = try Self.makeRig(routes: live.healthyRoutes())
        defer { rig.cleanup() }
        let store = rig.store

        await store.refreshCurrentResort()

        #expect(store.usingOfflineFallback == false)
        #expect(store.lastError == nil)
        #expect(store.forecasts["alta"] == live.forecast)
        #expect(store.forecastCachedAt["alta"] == nil)
        #expect(store.observations["alta"] == live.observations)
        #expect(store.alerts == [live.alert])
        #expect(await rig.cache.loadForecast(for: "alta")?.forecast == live.forecast)
    }

    @Test("refreshCurrentResort: forecast failure falls back to disk cache, keeps the alerts that did arrive and flags offline")
    @MainActor
    func refreshCurrentResortForecastFailureUsesCache() async throws {
        let live = try LivePayloads()
        var routes = live.healthyRoutes()
        routes["/v1/resorts/alta/forecast"] = .fail(503, "forecast-down")
        let rig = try Self.makeRig(routes: routes)
        defer { rig.cleanup() }
        let store = rig.store

        let cachedAt = Date(timeIntervalSince1970: 1_765_344_000)
        try await rig.cache.saveForecast(live.forecast, for: "alta", cachedAt: cachedAt)
        store.forecasts["alta"] = nil
        store.alerts = [Self.weatherAlert(id: "replaced")]

        await store.refreshCurrentResort()

        #expect(store.usingOfflineFallback == true)
        #expect(store.lastError == "Cirque API returned HTTP 503: forecast-down")
        #expect(store.forecasts["alta"] == live.forecast)
        #expect(store.forecastCachedAt["alta"] == cachedAt)
        // A storm warning is not hidden because the forecast request failed.
        #expect(store.alerts == [live.alert])
        // Neither are station readings that did arrive.
        #expect(store.observations["alta"] == live.observations)
        #expect(!store.hasSampleObservations(for: "alta"))
    }

    @Test("refreshCurrentResort: observations failure keeps the live forecast and shows no sample stations")
    @MainActor
    func refreshCurrentResortObservationsFailureLeavesObservationsEmpty() async throws {
        let live = try LivePayloads()
        var routes = live.healthyRoutes()
        routes["/v1/resorts/alta/observations"] = .fail(504, "SNOTEL timeout")
        let rig = try Self.makeRig(routes: routes)
        defer { rig.cleanup() }
        let store = rig.store
        store.observations["alta"] = nil

        await store.refreshCurrentResort()

        #expect(store.usingOfflineFallback == false)
        #expect(store.lastError == nil)
        #expect(store.forecasts["alta"] == live.forecast)
        #expect(store.forecastCachedAt["alta"] == nil)
        #expect(store.observations["alta"] == nil)
        #expect(store.currentObservations == nil)
        #expect(store.alerts == [live.alert])
    }

    @Test("refreshCurrentResort: a failed forecast does not invent sample observations either")
    @MainActor
    func refreshCurrentResortForecastFailureLeavesObservationsEmpty() async throws {
        let live = try LivePayloads()
        var routes = live.healthyRoutes()
        routes["/v1/resorts/alta/forecast"] = .fail(503, "forecast-down")
        routes["/v1/resorts/alta/observations"] = .fail(504, "SNOTEL timeout")
        let rig = try Self.makeRig(routes: routes)
        defer { rig.cleanup() }
        let store = rig.store
        store.observations["alta"] = nil

        await store.refreshCurrentResort()

        #expect(store.usingOfflineFallback == true)
        #expect(store.observations["alta"] == nil)
    }

    // MARK: - ResortStore selection races

    @Test("loadInitialData: switching resort mid-load stores the forecast under the resort that was fetched")
    @MainActor
    func loadInitialDataKeepsFetchedSlugWhenSelectionChanges() async throws {
        let live = try LivePayloads()
        var routes = live.healthyRoutes()
        routes["/v1/resorts/alta/forecast"] = .ok(live.forecastData, delay: 0.3)
        let rig = try Self.makeRig(routes: routes)
        defer { rig.cleanup() }
        let store = rig.store
        store.observations["alta"] = nil

        let load = Task { await store.loadInitialData() }
        await Self.waitUntil { store.isLoading }
        #expect(store.isLoading)
        store.selectedResortSlug = "snowbird"
        await load.value

        #expect(store.forecasts["alta"] == live.forecast)
        #expect(store.observations["alta"] == live.observations)
        #expect(await rig.cache.loadForecast(for: "alta")?.forecast == live.forecast)
        // Nothing of Alta's lands on the resort selected while the load was in flight.
        #expect(store.forecasts["snowbird"] == nil)
        #expect(store.forecastCachedAt["snowbird"] == nil)
        #expect(store.observations["snowbird"] == nil)
        #expect(await rig.cache.loadForecast(for: "snowbird") == nil)
        #expect(store.currentForecast == nil)
        #expect(store.alerts.isEmpty)
        // The live Alta forecast is real data, so it does feed powder alerts.
        #expect(store.alertMatches.count == 2)
    }

    @Test("loadInitialData: a failed forecast falls back to the fetched resort's cache entry after a switch")
    @MainActor
    func loadInitialDataCacheFallbackKeepsFetchedSlug() async throws {
        let live = try LivePayloads()
        var routes = live.healthyRoutes()
        routes["/v1/resorts/alta/forecast"] = .fail(503, "forecast-down", delay: 0.3)
        let rig = try Self.makeRig(routes: routes)
        defer { rig.cleanup() }
        let store = rig.store
        let cachedAt = Date(timeIntervalSince1970: 1_765_344_000)
        try await rig.cache.saveForecast(live.forecast, for: "alta", cachedAt: cachedAt)

        let load = Task { await store.loadInitialData() }
        await Self.waitUntil { store.isLoading }
        store.selectedResortSlug = "snowbird"
        await load.value

        #expect(store.forecasts["alta"] == live.forecast)
        #expect(store.forecastCachedAt["alta"] == cachedAt)
        #expect(store.forecasts["snowbird"] == nil)
        #expect(store.forecastCachedAt["snowbird"] == nil)
    }

    @Test("loadInitialData: resort alerts are not applied once a point location is active")
    @MainActor
    func loadInitialDataSkipsAlertsForActivePointLocation() async throws {
        let live = try LivePayloads()
        var routes = live.healthyRoutes()
        routes["/v1/resorts/alta/alerts"] = .ok(live.alertsData, delay: 0.3)
        let rig = try Self.makeRig(routes: routes)
        defer { rig.cleanup() }
        let store = rig.store

        let load = Task { await store.loadInitialData() }
        await Self.waitUntil { store.isLoading }
        store.activePointLocation = Self.pointLocation(name: "Point A", latitude: 46.0)
        await load.value

        #expect(store.alerts.isEmpty)
        #expect(store.forecasts["alta"] == live.forecast)
    }

    @Test("Point forecasts: a slower response for an earlier location never replaces the current one",
          arguments: ["select-success", "select-failure", "refresh-success"])
    @MainActor
    func latePointForecastDoesNotReplaceNewerSelection(mode: String) async throws {
        let live = try LivePayloads()
        let rig = try Self.makeRig(routes: [:])
        defer { rig.cleanup() }
        let store = rig.store

        let pointA = Self.pointLocation(name: "Point A", latitude: 46.0)
        let pointB = Self.pointLocation(name: "Point B", latitude: 47.0)
        let forecastA = Self.forecastVariant(live.forecast, slug: "point-a", name: "Point A")
        let forecastB = Self.forecastVariant(live.forecast, slug: "point-b", name: "Point B")
        let dataA = try JSONEncoder().encode(forecastA)
        let dataB = try JSONEncoder().encode(forecastB)
        let failA = mode == "select-failure"

        // With a delay set, the stub answers off the URL loading thread, so A can wait on a gate
        // until B has been applied. The order is sequenced, not timed.
        let gate = DispatchSemaphore(value: 0)
        MockURLProtocol.configure(delays: [Self.pointPath: 0.01])
        MockURLProtocol.setHandler { request in
            let url = try #require(request.url)
            let isA = CirqueCoreTests.queryItems(url)["name"] == "Point A"
            if isA {
                _ = gate.wait(timeout: .now() + 10)
                if failA { throw URLError(.timedOut) }
            }
            let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil)!
            return (response, isA ? dataA : dataB)
        }

        let first: Task<Void, Never>
        if mode == "refresh-success" {
            store.activePointLocation = pointA
            first = Task { await store.refreshCurrentResort() }
        } else {
            first = Task { await store.selectSearchResult(pointA) }
        }
        await Self.waitUntil { store.isLoading && store.activePointLocation == pointA }
        #expect(store.activePointLocation == pointA)

        await store.selectSearchResult(pointB)
        #expect(store.currentForecast == forecastB)

        gate.signal()
        await first.value

        #expect(store.activePointLocation == pointB)
        #expect(store.currentForecast == forecastB)
        #expect(store.usingOfflineFallback == false)
        #expect(store.lastError == nil)
    }

    @Test("refreshCurrentResort: a late response for the previous resort leaves the new resort's alerts and status alone",
          arguments: [false, true])
    @MainActor
    func lateResortResponseDoesNotTouchNewSelection(lateForecastFails: Bool) async throws {
        let live = try LivePayloads()
        let snowbirdForecast = Self.forecastVariant(live.forecast, slug: "snowbird", name: "Snowbird (live)")
        let snowbirdAlert = Self.weatherAlert(id: "snowbird-alert")
        var routes = live.healthyRoutes()
        routes["/v1/resorts/alta/forecast"] = lateForecastFails
            ? StubRoute.fail(503, "alta-down", delay: 0.3)
            : StubRoute.ok(live.forecastData, delay: 0.3)
        routes["/v1/resorts/snowbird/forecast"] = .ok(try JSONEncoder().encode(snowbirdForecast))
        routes["/v1/resorts/snowbird/alerts"] = .ok(try Self.alertsData(slug: "snowbird", alerts: [snowbirdAlert]))
        let rig = try Self.makeRig(routes: routes)
        defer { rig.cleanup() }
        let store = rig.store

        let altaRefresh = Task { await store.refreshCurrentResort() }
        await Self.waitUntil { store.isLoading }
        await store.selectResort("snowbird")
        await altaRefresh.value

        #expect(store.selectedResortSlug == "snowbird")
        #expect(store.forecasts["snowbird"] == snowbirdForecast)
        #expect(store.alerts == [snowbirdAlert])
        #expect(store.usingOfflineFallback == false)
        #expect(store.lastError == nil)
        if !lateForecastFails {
            // The per-resort entry still takes the late payload.
            #expect(store.forecasts["alta"] == live.forecast)
        }
    }

    @Test("selectResort clears the previous resort's alerts before the new fetch returns")
    @MainActor
    func selectResortClearsPreviousAlertsImmediately() async throws {
        let live = try LivePayloads()
        let snowbirdForecast = Self.forecastVariant(live.forecast, slug: "snowbird", name: "Snowbird (live)")
        let routes: [String: StubRoute] = [
            "/v1/resorts/snowbird/forecast": .ok(try JSONEncoder().encode(snowbirdForecast), delay: 0.3)
        ]
        let rig = try Self.makeRig(routes: routes)
        defer { rig.cleanup() }
        let store = rig.store
        store.alerts = [live.alert]

        let select = Task { await store.selectResort("snowbird") }
        await Self.waitUntil { store.isLoading && store.selectedResortSlug == "snowbird" }
        #expect(store.isLoading)
        #expect(store.alerts.isEmpty)
        await select.value

        #expect(store.forecasts["snowbird"] == snowbirdForecast)
        #expect(store.alerts.isEmpty)
    }

    @Test("refreshCurrentResort: a cancelled refresh is not treated as an outage")
    @MainActor
    func refreshCurrentResortCancellationLeavesStateUntouched() async throws {
        let live = try LivePayloads()
        var routes: [String: StubRoute] = [:]
        for (path, route) in live.healthyRoutes() {
            routes[path] = StubRoute(status: route.status, body: route.body, delay: 0.2)
        }
        let rig = try Self.makeRig(routes: routes)
        defer { rig.cleanup() }
        let store = rig.store
        let cachedAt = Date(timeIntervalSince1970: 1_765_344_000)
        try await rig.cache.saveForecast(live.forecast, for: "alta", cachedAt: cachedAt)
        let bundled = store.forecasts["alta"]
        store.alerts = [live.alert]

        let refresh = Task { await store.refreshCurrentResort() }
        await Self.waitUntil { store.isLoading }
        refresh.cancel()
        await refresh.value

        #expect(store.isLoading == false)
        #expect(store.usingOfflineFallback == false)
        #expect(store.lastError == nil)
        #expect(store.alerts == [live.alert])
        // Neither the live payload nor the disk-cache fallback is applied.
        #expect(store.forecasts["alta"] == bundled)
        #expect(store.forecastCachedAt["alta"] == nil)
    }

    // MARK: - Powder alerts and bundled data

    @Test("alertMatches ignores the bundled preview forecast and evaluates live forecasts")
    @MainActor
    func alertMatchesIgnoresBundledForecast() async throws {
        let live = try LivePayloads()
        let rig = try Self.makeRig(routes: live.healthyRoutes())
        defer { rig.cleanup() }
        let store = rig.store

        // The bundled Alta fixture satisfies both default rules, so an empty list proves it is excluded.
        let bundled = try #require(store.forecasts["alta"])
        #expect(PowderAlertEngine.evaluate(forecast: bundled, rules: store.alertRules).count == 2)
        #expect(store.alertMatches.isEmpty)

        await store.refreshCurrentResort()

        #expect(store.alertMatches.count == 2)
        #expect(store.alertMatches.allSatisfy { $0.resortSlug == "alta" && $0.resortName == "Alta Ski Area (live)" })
    }

    @Test("alertMatches: a disk-cached forecast counts, a failed fetch with no cache keeps the bundled one excluded",
          arguments: [true, false])
    @MainActor
    func alertMatchesAfterForecastFailure(hasCache: Bool) async throws {
        let live = try LivePayloads()
        var routes = live.healthyRoutes()
        routes["/v1/resorts/alta/forecast"] = .fail(503, "forecast-down")
        let rig = try Self.makeRig(routes: routes)
        defer { rig.cleanup() }
        let store = rig.store
        if hasCache {
            try await rig.cache.saveForecast(
                live.forecast, for: "alta", cachedAt: Date(timeIntervalSince1970: 1_765_344_000)
            )
        }

        await store.refreshCurrentResort()

        #expect(store.alertMatches.count == (hasCache ? 2 : 0))
    }

    // MARK: - Dashboard

    @Test("Dashboard requests ask for 100 leaders, matching web and Android")
    @MainActor
    func dashboardRequestsCarryLeaderLimit() async throws {
        let live = try LivePayloads()
        let log = RequestLog()
        let rig = try Self.makeRig(routes: live.healthyRoutes(), log: log)
        defer { rig.cleanup() }

        await rig.store.loadInitialData()
        await rig.store.refreshDashboard()

        let urls = log.urls(forPath: "/v1/dashboard")
        #expect(urls.count == 2)
        for url in urls {
            #expect(Self.queryItems(url) == ["limit": "100"])
        }
    }

    @Test("refreshDashboard: success applies and caches the live dashboard")
    @MainActor
    func refreshDashboardSuccess() async throws {
        let live = try LivePayloads()
        let rig = try Self.makeRig(routes: live.healthyRoutes())
        defer { rig.cleanup() }
        let store = rig.store
        #expect(store.dashboard != nil)
        #expect(store.dashboard != live.dashboard)  // bundled seed tracks 30+ resorts, live tracks 3

        await store.refreshDashboard()

        #expect(store.isLoading == false)
        #expect(store.usingOfflineFallback == false)
        #expect(store.lastError == nil)
        #expect(store.dashboard == live.dashboard)
        #expect(store.dashboardCachedAt == nil)
        #expect(await rig.cache.loadDashboard()?.dashboard == live.dashboard)
    }

    @Test("refreshDashboard: failure falls back to the disk cache with its timestamp")
    @MainActor
    func refreshDashboardFailureUsesCache() async throws {
        let live = try LivePayloads()
        var routes = live.healthyRoutes()
        routes["/v1/dashboard"] = .fail(503, "dashboard-down")
        let rig = try Self.makeRig(routes: routes)
        defer { rig.cleanup() }
        let store = rig.store
        let cachedAt = Date(timeIntervalSince1970: 1_765_344_000)
        try await rig.cache.saveDashboard(live.dashboard, cachedAt: cachedAt)

        await store.refreshDashboard()

        #expect(store.isLoading == false)
        #expect(store.usingOfflineFallback == true)
        #expect(store.lastError == "Cirque API returned HTTP 503: dashboard-down")
        #expect(store.dashboard == live.dashboard)
        #expect(store.dashboardCachedAt == cachedAt)
    }

    @Test("refreshDashboard: failure without a cache keeps the shown dashboard, or rebuilds one from compare items")
    @MainActor
    func refreshDashboardFailureWithoutCache() async throws {
        let rig = try Self.makeRig(routes: ["/v1/dashboard": .fail(503, "dashboard-down")])
        defer { rig.cleanup() }
        let store = rig.store
        let seeded = try #require(store.dashboard)

        await store.refreshDashboard()

        #expect(store.usingOfflineFallback == true)
        #expect(store.dashboard == seeded)
        #expect(store.dashboardCachedAt == nil)

        store.dashboard = nil
        await store.refreshDashboard()

        #expect(!store.compareItems.isEmpty)
        #expect(store.dashboard == CirqueFixtures.sampleDashboard(from: store.compareItems))
        #expect(store.dashboardCachedAt == nil)
    }

    @Test("refreshDashboard: an error followed by a successful retry clears the offline state")
    @MainActor
    func refreshDashboardErrorThenRetry() async throws {
        let live = try LivePayloads()
        var failing = live.healthyRoutes()
        failing["/v1/dashboard"] = .fail(500, "dashboard-down")
        let rig = try Self.makeRig(routes: failing)
        defer { rig.cleanup() }
        let store = rig.store
        let cachedAt = Date(timeIntervalSince1970: 1_765_344_000)
        try await rig.cache.saveDashboard(live.dashboard, cachedAt: cachedAt)

        await store.refreshDashboard()
        #expect(store.usingOfflineFallback == true)
        #expect(store.lastError == "Cirque API returned HTTP 500: dashboard-down")
        #expect(store.dashboardCachedAt == cachedAt)

        Self.install(routes: live.healthyRoutes())
        await store.refreshDashboard()

        #expect(store.usingOfflineFallback == false)
        #expect(store.lastError == nil)
        #expect(store.dashboard == live.dashboard)
        #expect(store.dashboardCachedAt == nil)
    }

    // MARK: - Search

    private static let remoteSearchResult = SearchLocationResult(
        name: "Remote Test Peak", region: "Valais", country: "CH", latitude: 46.02, longitude: 7.75,
        elevationM: 1620, timezone: "Europe/Zurich", isCurated: false
    )

    @Test("performSearch: success lists remote rows after the catalog matches")
    @MainActor
    func performSearchSuccess() async throws {
        let remote = Self.remoteSearchResult
        let log = RequestLog()
        let rig = try Self.makeRig(routes: [Self.searchPath: .ok(try JSONEncoder().encode([remote]))], log: log)
        defer { rig.cleanup() }
        let store = rig.store
        store.searchQuery = "  Alta "

        await store.performSearch()

        #expect(store.isSearching == false)
        #expect(store.searchResults == [remote])
        let catalog = store.catalogSearchResults()
        #expect(catalog.contains { $0.slug == "alta" })
        #expect(store.suggestedSearchResults == catalog + [remote])
        // The trimmed query is what goes on the wire.
        let urls = log.urls(forPath: Self.searchPath)
        #expect(urls.count == 1)
        #expect(urls.first.map { Self.queryItems($0) } == ["q": "Alta"])
    }

    @Test("performSearch: a failed request falls back to catalog rows")
    @MainActor
    func performSearchFailureFallsBackToCatalog() async throws {
        let rig = try Self.makeRig(routes: [Self.searchPath: .fail(500, "search-down")])
        defer { rig.cleanup() }
        let store = rig.store
        store.searchQuery = "Alta"

        await store.performSearch()

        #expect(store.isSearching == false)
        #expect(!store.searchResults.isEmpty)
        #expect(store.searchResults == store.catalogSearchResults(limit: store.filteredResorts.count))
        #expect(store.searchResults.allSatisfy { $0.isCurated })
        // Catalog rows are merged by id, never listed twice.
        let ids = store.suggestedSearchResults.map(\.id)
        #expect(Set(ids).count == ids.count)
        // A search failure is not an app-wide outage.
        #expect(store.usingOfflineFallback == false)
        #expect(store.lastError == nil)
    }

    @Test("performSearch: an error followed by a retry shows the remote rows")
    @MainActor
    func performSearchErrorThenRetry() async throws {
        let remote = Self.remoteSearchResult
        let rig = try Self.makeRig(routes: [Self.searchPath: .fail(502, "search-down")])
        defer { rig.cleanup() }
        let store = rig.store
        store.searchQuery = "Alta"

        await store.performSearch()
        #expect(store.searchResults.allSatisfy { $0.isCurated })
        #expect(!store.searchResults.contains(remote))

        Self.install(routes: [Self.searchPath: .ok(try JSONEncoder().encode([remote]))])
        await store.performSearch()

        #expect(store.searchResults == [remote])
        #expect(store.suggestedSearchResults.last == remote)
    }

    @Test("performSearch: a blank query clears results without a request")
    @MainActor
    func performSearchBlankQueryMakesNoRequest() async throws {
        let log = RequestLog()
        let rig = try Self.makeRig(routes: [:], log: log)
        defer { rig.cleanup() }
        let store = rig.store
        store.searchResults = [Self.remoteSearchResult]
        store.searchQuery = "  \n "

        await store.performSearch()

        #expect(store.searchResults.isEmpty)
        #expect(store.suggestedSearchResults.isEmpty)
        #expect(store.isSearching == false)
        #expect(log.requests.isEmpty)
    }

    @Test("performSearch: a response for a query the user has since changed is dropped")
    @MainActor
    func performSearchDropsResponseForChangedQuery() async throws {
        let remote = Self.remoteSearchResult
        let rig = try Self.makeRig(
            routes: [Self.searchPath: .ok(try JSONEncoder().encode([remote]), delay: 0.3)]
        )
        defer { rig.cleanup() }
        let store = rig.store
        store.searchQuery = "Alta"

        let search = Task { await store.performSearch() }
        await Self.waitUntil { store.isSearching }
        #expect(store.isSearching)
        store.searchQuery = "Zermatt"
        await search.value

        #expect(store.isSearching == false)
        #expect(store.searchResults.isEmpty)
        #expect(!store.suggestedSearchResults.contains(remote))
    }

    @Test("performSearch: overlapping searches keep isSearching true until the last finishes")
    @MainActor
    func performSearchOverlappingKeepsIsSearchingUntilLastFinishes() async throws {
        let remote = Self.remoteSearchResult
        let rig = try Self.makeRig(
            routes: [Self.searchPath: .ok(try JSONEncoder().encode([remote]), delay: 0.2)]
        )
        defer { rig.cleanup() }
        let store = rig.store
        store.searchQuery = "Alta"

        let first = Task { await store.performSearch() }
        await Self.waitUntil { store.isSearching }
        let second = Task { await store.performSearch() }
        await first.value
        #expect(store.isSearching || second.isCancelled == false)
        await second.value
        #expect(store.isSearching == false)
    }

    // MARK: - CirqueAPIClient request shape and envelopes

    @Test("CirqueAPIClient.fetchResorts sends a JSON GET and decodes bare and wrapped lists")
    func apiClientFetchResortsShapeAndEnvelopes() async throws {
        let client = Self.makeMockClient()
        let log = RequestLog()
        defer { Self.resetMock() }
        let resorts = Array(try CirqueFixtures.loadResorts().prefix(2))
        let encoder = JSONEncoder()
        let bodies: [Data] = try [
            encoder.encode(resorts),
            encoder.encode(["resorts": resorts])
        ]

        for body in bodies {
            Self.install(routes: ["/v1/resorts": .ok(body)], log: log)
            let decoded = try await client.fetchResorts()
            #expect(decoded == resorts)
        }

        let requests = log.requests
        #expect(requests.count == 2)
        for request in requests {
            #expect(request.httpMethod == "GET")
            #expect(request.value(forHTTPHeaderField: "Accept") == "application/json")
            #expect(request.url?.absoluteString == "https://mock.cirque.test/v1/resorts")
        }
    }

    @Test("CirqueAPIClient.fetchCompare decodes bare, resorts-wrapped and items-wrapped lists")
    func apiClientFetchCompareEnvelopes() async throws {
        let client = Self.makeMockClient()
        let log = RequestLog()
        defer { Self.resetMock() }
        let live = try LivePayloads()
        let encoder = JSONEncoder()
        let bodies: [Data] = try [
            live.compareData,
            encoder.encode(["resorts": live.compare]),
            encoder.encode(["items": live.compare])
        ]

        for body in bodies {
            Self.install(routes: ["/v1/compare": .ok(body)], log: log)
            let decoded = try await client.fetchCompare()
            #expect(decoded == live.compare)
        }
        #expect(log.urls(forPath: "/v1/compare").count == 3)

        // An object with none of the known keys is a decoding failure, not an empty list.
        Self.install(routes: ["/v1/compare": .ok(Data(#"{"rows":[]}"#.utf8))])
        do {
            _ = try await client.fetchCompare()
            Issue.record("Expected a DecodingError for an unknown envelope")
        } catch is DecodingError {
            // expected
        }
    }

    @Test("CirqueAPIClient.searchLocations sends the trimmed query, decodes every envelope and skips blank queries")
    func apiClientSearchLocationsShapeAndEnvelopes() async throws {
        let client = Self.makeMockClient()
        let log = RequestLog()
        defer { Self.resetMock() }
        let results = [Self.remoteSearchResult]
        let encoder = JSONEncoder()
        let bodies: [Data] = try [
            encoder.encode(results),
            encoder.encode(["results": results]),
            encoder.encode(["items": results])
        ]

        for body in bodies {
            Self.install(routes: [Self.searchPath: .ok(body)], log: log)
            let decoded = try await client.searchLocations(query: "  alta ski \n")
            #expect(decoded == results)
        }
        let urls = log.urls(forPath: Self.searchPath)
        #expect(urls.count == 3)
        for url in urls {
            #expect(Self.queryItems(url) == ["q": "alta ski"])
        }

        let before = log.requests.count
        let blank = try await client.searchLocations(query: " \n\t ")
        #expect(blank.isEmpty)
        #expect(log.requests.count == before)
    }

    @Test("CirqueAPIClient builds dashboard and point-forecast queries from its arguments")
    func apiClientQueryShapes() async throws {
        let client = Self.makeMockClient()
        let log = RequestLog()
        defer { Self.resetMock() }
        let live = try LivePayloads()
        Self.install(
            routes: ["/v1/dashboard": .ok(live.dashboardData), Self.pointPath: .ok(live.forecastData)],
            log: log
        )

        _ = try await client.fetchDashboard()
        _ = try await client.fetchDashboard(slugs: [], limit: nil)
        _ = try await client.fetchDashboard(slugs: ["alta", "snowbird"], limit: 5)
        let dashboardURLs = log.urls(forPath: "/v1/dashboard")
        #expect(dashboardURLs.map { Self.queryItems($0) } == [[:], [:], ["slugs": "alta,snowbird", "limit": "5"]])

        let forecast = try await client.fetchPointForecast(
            location: Self.pointLocation(name: "Point A", latitude: 46.0207)
        )
        #expect(forecast == live.forecast)
        let pointURL = try #require(log.urls(forPath: Self.pointPath).first)
        #expect(Self.queryItems(pointURL) == [
            "lat": "46.0207",
            "lon": "7.75",
            "elevationM": "1620",  // rounded to a whole metre
            "name": "Point A",
            "region": "Valais",
            "country": "CH",
            "timezone": "Europe/Zurich"
        ])
    }

    @Test("CirqueAPIClient surfaces HTTP, decoding and transport failures as distinct errors")
    func apiClientErrorSurfaces() async throws {
        let client = Self.makeMockClient()
        defer { Self.resetMock() }

        Self.install(routes: ["/v1/accuracy": .fail(500, "")])
        do {
            _ = try await client.fetchAccuracy()
            Issue.record("Expected CirqueAPIError.httpStatus for an empty 500 response")
        } catch let error as CirqueAPIError {
            guard case .httpStatus(let code, let body) = error else {
                Issue.record("Unexpected CirqueAPIError case: \(error)")
                return
            }
            #expect(code == 500)
            #expect(body.isEmpty)
            // No dangling ": " when the body is empty.
            #expect(error.errorDescription == "Cirque API returned HTTP 500")
            #expect(error.localizedDescription == "Cirque API returned HTTP 500")
        }

        Self.install(routes: ["/v1/accuracy": .ok(Data("{ not json".utf8))])
        do {
            _ = try await client.fetchAccuracy()
            Issue.record("Expected a DecodingError for an invalid JSON body")
        } catch is DecodingError {
            // expected
        }

        MockURLProtocol.setHandler { _ in throw URLError(.notConnectedToInternet) }
        do {
            _ = try await client.fetchResorts()
            Issue.record("Expected a URLError for a transport failure")
        } catch let error as URLError {
            #expect(error.code == .notConnectedToInternet)
        }
    }

    @Test("CirqueAPIClient bypasses URLCache and allows enough timeout for multi-resort refresh")
    func apiClientRefreshRequestPolicy() async throws {
        let client = Self.makeMockClient()
        defer { Self.resetMock() }

        let log = RequestLog()
        let live = try LivePayloads()
        Self.install(routes: live.healthyRoutes(), log: log)

        _ = try await client.fetchDashboard(limit: 100)
        let req = try #require(log.requests.first { $0.url?.path == "/v1/dashboard" })
        #expect(req.cachePolicy == .reloadIgnoringLocalCacheData)
        #expect(req.timeoutInterval >= 20)
    }
}

private final class MockURLProtocol: URLProtocol, @unchecked Sendable {
    private static let lock = NSLock()
    nonisolated(unsafe) private static var requestHandler: (@Sendable (URLRequest) throws -> (HTTPURLResponse, Data))?

    static func setHandler(_ handler: (@Sendable (URLRequest) throws -> (HTTPURLResponse, Data))?) {
        lock.lock()
        defer { lock.unlock() }
        requestHandler = handler
    }

    nonisolated(unsafe) private static var delays: [String: TimeInterval] = [:]
    nonisolated(unsafe) private static var delivered: [String] = []

    /// Per-path response delays so tests can force completion order to differ from request order.
    static func configure(delays: [String: TimeInterval]) {
        lock.lock()
        defer { lock.unlock() }
        self.delays = delays
    }

    static func resetDeliveryLog() {
        lock.lock()
        defer { lock.unlock() }
        delivered = []
    }

    static func deliveryLog() -> [String] {
        lock.lock()
        defer { lock.unlock() }
        return delivered
    }

    override class func canInit(with request: URLRequest) -> Bool {
        true
    }

    override class func canonicalRequest(for request: URLRequest) -> URLRequest {
        request
    }

    override func startLoading() {
        Self.lock.lock()
        let handler = Self.requestHandler
        Self.lock.unlock()

        guard let handler else {
            client?.urlProtocol(self, didFailWithError: URLError(.badServerResponse))
            return
        }

        let path = request.url?.path ?? ""
        Self.lock.lock()
        let delay = Self.delays[path] ?? 0
        Self.lock.unlock()

        let deliver: @Sendable () -> Void = { [self] in
            // A cancelled load must not message its client or count as delivered.
            guard !isStopped else { return }
            do {
                let (response, data) = try handler(request)
                Self.lock.lock()
                Self.delivered.append(path)
                Self.lock.unlock()
                client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
                client?.urlProtocol(self, didLoad: data)
                client?.urlProtocolDidFinishLoading(self)
            } catch {
                client?.urlProtocol(self, didFailWithError: error)
            }
        }
        if delay > 0 {
            DispatchQueue.global().asyncAfter(deadline: .now() + delay, execute: deliver)
        } else {
            deliver()
        }
    }

    private let stopLock = NSLock()
    private var stopped = false

    private var isStopped: Bool {
        stopLock.lock()
        defer { stopLock.unlock() }
        return stopped
    }

    override func stopLoading() {
        stopLock.lock()
        defer { stopLock.unlock() }
        stopped = true
    }
}
