import CirqueCore
import Foundation
import Testing

/// What the store shows while answers are late, missing or old.
@Suite("Honest loading")
@MainActor
struct HonestLoadingTests {
    private static let forecastPath = "/v1/resorts/alta/forecast"
    private static let alertsPath = "/v1/resorts/alta/alerts"
    private static let trackRecordPath = "/v1/resorts/alta/track-record"

    private func waitUntil(_ condition: () -> Bool) async throws {
        for _ in 0 ..< 2000 where !condition() {
            try await Task.sleep(for: .milliseconds(5))
        }
        #expect(condition())
    }

    private static func forecast(
        _ base: ForecastResponse, slug: String = "alta", cacheStatus: CacheStatus
    ) -> ForecastResponse {
        ForecastResponse(
            resortSlug: slug, resortName: slug, region: base.region, timezone: base.timezone,
            briefing: base.briefing, bands: base.bands, models: base.models,
            provenance: Provenance(
                generatedAt: base.provenance.generatedAt, engineVersion: "1", mlModelVersion: "1",
                modelsUsed: [], dataSources: [], cacheStatus: cacheStatus
            )
        )
    }

    @Test("Requests that never answer do not hold up the forecast", arguments: [true, false])
    func stalledOptionalRequests(initialLoad: Bool) async throws {
        let rig = try PipelineRig()
        defer { rig.cleanup() }
        for path in [Self.alertsPath, Self.trackRecordPath, "/v1/resorts/alta/observations"] {
            rig.stub.set(path, .hang)
        }

        let load = Task {
            if initialLoad { await rig.store.loadInitialData() } else { await rig.store.refreshCurrentResort() }
        }
        try await waitUntil { rig.store.forecastSource(for: "alta") == .live }

        #expect(rig.store.forecasts["alta"] == rig.live.forecast)
        // Nothing is said about alerts that have not been checked.
        #expect(rig.store.currentAlertsState() == .loading)
        load.cancel()
        await load.value
    }

    @Test("A saved forecast shows while the live one loads, then gives way to it")
    func savedForecastFirst() async throws {
        let rig = try PipelineRig()
        defer { rig.cleanup() }
        let saved = Self.forecast(rig.live.forecast, cacheStatus: .live)
        try await rig.cache.saveForecast(saved, for: "alta", cachedAt: Date(timeIntervalSinceNow: -7200))
        rig.stub.set(Self.forecastPath, .hang)

        let load = Task { await rig.store.selectResort("alta") }
        try await waitUntil { rig.store.forecasts["alta"] == saved }
        let status = try #require(rig.store.currentForecastStatus())
        #expect(status.state == .old)
        #expect(status.warning == "Saved forecast, updating now.")
        load.cancel()
        await load.value

        rig.goOnline()
        await rig.store.refreshCurrentResort()
        #expect(rig.store.forecasts["alta"] == rig.live.forecast)
        #expect(rig.store.forecastSource(for: "alta") == .live)
    }

    @Test("A stale answer is shown as an old forecast")
    func staleAnswer() async throws {
        let rig = try PipelineRig()
        defer { rig.cleanup() }
        let stale = Self.forecast(rig.live.forecast, cacheStatus: .stale)
        rig.stub.set(Self.forecastPath, .body(try JSONEncoder().encode(stale)))

        await rig.store.refreshCurrentResort()

        #expect(rig.store.forecastSource(for: "alta") == .stale)
        let status = try #require(rig.store.currentForecastStatus())
        #expect(status.state == .old)
        #expect(status.warning == "Weather models could not be reached.")
    }

    @Test("An API without a current forecast is not called offline, and the sample stays labeled")
    func modelsDown() async throws {
        let rig = try PipelineRig()
        defer { rig.cleanup() }
        rig.stub.set(Self.forecastPath, .unavailable("No current forecast."))

        await rig.store.refreshCurrentResort()

        #expect(!rig.store.usingOfflineFallback)
        #expect(rig.store.forecastSource(for: "alta") == .bundledPreview)
        #expect(
            rig.store.currentForecastStatus()?.bannerText
                == "Weather models could not be reached. Sample data, not a forecast."
        )
    }

    @Test("An invented forecast from an older API is never shown or saved")
    func inventedForecastIsRefused() async throws {
        let rig = try PipelineRig()
        defer { rig.cleanup() }
        let invented = Self.forecast(rig.live.forecast, cacheStatus: .fallback)
        rig.stub.set(Self.forecastPath, .body(try JSONEncoder().encode(invented)))

        await rig.store.refreshCurrentResort()

        #expect(rig.store.forecasts["alta"] != invented)
        #expect(rig.store.forecastSource(for: "alta") == .bundledPreview)
        #expect(await rig.cache.loadForecast(for: "alta") == nil)

        // A copy saved by an earlier version of the app counts as missing too.
        try await rig.cache.saveForecast(invented, for: "alta", cachedAt: Date())
        #expect(await rig.cache.loadForecast(for: "alta") == nil)
    }

    @Test("Sample stations are never offered as readings")
    func sampleStations() throws {
        let rig = try PipelineRig()
        defer { rig.cleanup() }
        #expect(rig.store.hasSampleObservations(for: "alta"))
        #expect(rig.store.stationReadings(for: "alta") == nil)
    }

    @Test("Switching mountains drops the first one's alerts, also when its answer comes late")
    func switchingClearsAlerts() async throws {
        let rig = try PipelineRig()
        defer { rig.cleanup() }
        let alert = WeatherAlert(
            id: "alta-only", event: "Winter Storm Warning", severity: .severe, headline: "h", description: "d",
            startsAt: Date(timeIntervalSinceNow: -3600).formatted(.iso8601),
            expiresAt: Date(timeIntervalSinceNow: 3600).formatted(.iso8601), source: "NWS"
        )
        let answer = AlertsResponse(
            resortSlug: "alta", resortName: "Alta", alerts: [alert], updatedAt: Date().formatted(.iso8601)
        )
        rig.stub.set(Self.alertsPath, .body(try JSONEncoder().encode(answer)))
        await rig.store.refreshCurrentResort()
        #expect(rig.store.activeAlerts() == [alert])

        let other = Self.forecast(rig.live.forecast, slug: "snowbird", cacheStatus: .live)
        rig.stub.set("/v1/resorts/snowbird/forecast", .body(try JSONEncoder().encode(other)))
        rig.stub.set("/v1/resorts/snowbird/alerts", .hang)
        let late = Task { await rig.store.refreshCurrentResort() }
        let load = Task { await rig.store.selectResort("snowbird") }
        try await waitUntil { rig.store.currentForecast == other }
        await late.value

        #expect(rig.store.activeAlerts().isEmpty)
        #expect(rig.store.currentAlertsState() == .loading)
        load.cancel()
        await load.value
    }

    @Test("The track record loads on its own and can be retried")
    func trackRecord() async throws {
        let rig = try PipelineRig()
        defer { rig.cleanup() }
        rig.stub.set(Self.trackRecordPath, .status(500))
        await rig.store.refreshCurrentResort()
        #expect(rig.store.forecastSource(for: "alta") == .live)
        #expect(rig.store.trackRecords["alta"] == .unavailable)

        let record = try CirqueFixtures.loadTrackRecord()
        rig.stub.set(Self.trackRecordPath, .body(try JSONEncoder().encode(record)))
        await rig.store.refreshTrackRecord(for: "alta")
        #expect(rig.store.trackRecords["alta"] == .loaded(record))
    }

    @Test("Resorts left out of the rankings are listed as having no current forecast")
    func rankingsNameMissingResorts() async throws {
        let rig = try PipelineRig()
        defer { rig.cleanup() }
        let missing = try #require(rig.live.resorts.last)
        rig.stub.set("/v1/compare", .body(
            try JSONEncoder().encode(rig.live.compare.filter { $0.slug != missing.slug }),
            headers: ["X-Cirque-Unavailable-Slugs": missing.slug]
        ))
        #expect(rig.store.isCompareSample)

        await rig.store.loadInitialData()

        #expect(!rig.store.isCompareSample)
        #expect(rig.store.resortsWithoutForecast.map(\.slug) == [missing.slug])
    }
}
