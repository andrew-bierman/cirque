import Foundation
import Testing
@testable import CirqueCore

/// The bundled Alta forecast under another identity, age or snowfall.
private func makeForecast(
    slug: String = "alta",
    generatedAt: String = "2026-12-10T03:00:00Z",
    bestWindow: String? = nil,
    cacheStatus: CacheStatus = .live
) throws -> ForecastResponse {
    let base = try CirqueFixtures.loadAltaForecast()
    return ForecastResponse(
        resortSlug: slug,
        resortName: base.resortName,
        region: base.region,
        timezone: base.timezone,
        briefing: StormBriefing(
            headline: base.briefing.headline,
            powderDayAlert: base.briefing.powderDayAlert,
            bestWindow: bestWindow ?? base.briefing.bestWindow,
            snowQualityNote: base.briefing.snowQualityNote,
            windHoldRisk: base.briefing.windHoldRisk,
            modelAgreementPct: base.briefing.modelAgreementPct
        ),
        bands: base.bands,
        models: base.models,
        provenance: Provenance(
            generatedAt: generatedAt,
            engineVersion: base.provenance.engineVersion,
            mlModelVersion: base.provenance.mlModelVersion,
            modelsUsed: base.provenance.modelsUsed,
            dataSources: base.provenance.dataSources,
            cacheStatus: cacheStatus
        )
    )
}

@Suite("Storm activity planner")
struct StormActivityPlannerTests {
    private static let now = Date(timeIntervalSince1970: 1_800_000_000)

    private func running(
        _ forecast: ForecastResponse,
        band: ElevationBandKey = .summit,
        unit: UnitSystem = .imperial
    ) -> StormActivityPlanner.Running {
        .init(
            slug: forecast.resortSlug,
            state: StormActivityState(forecast: forecast, band: band, unitSystem: unit, fallbackDate: Self.now)
        )
    }

    private func initialState(
        slug: String = "alta",
        forecast: ForecastResponse?,
        isLive: Bool = true
    ) -> StormActivityState? {
        StormActivityPlanner.initialState(
            slug: slug, forecast: forecast, isLive: isLive, band: .base, unitSystem: .metric, now: Self.now
        )
    }

    @Test("Starting shows the chosen band and unit of a live forecast")
    func startsFromLiveForecast() throws {
        let forecast = try makeForecast()
        let state = try #require(initialState(forecast: forecast))
        #expect(state.band == .base)
        #expect(state.unitSystem == .metric)
        #expect(state.snow24h == forecast.bands.base.snow24h)
        #expect(state.updatedAt == forecast.provenance.generatedDate)
    }

    @Test("Nothing starts from a preview, a missing forecast or another resort's forecast")
    func refusesToStart() throws {
        let forecast = try makeForecast()
        #expect(initialState(forecast: forecast, isLive: false) == nil)
        #expect(initialState(forecast: nil) == nil)
        #expect(initialState(slug: "snowbird", forecast: forecast) == nil)
    }

    @Test("The same forecast plans no update")
    func unchangedForecastIsIgnored() throws {
        let forecast = try makeForecast()
        #expect(StormActivityPlanner.updatedState(
            for: running(forecast), forecast: forecast, isLive: true, unitSystem: .imperial
        ) == nil)
    }

    @Test("A newer forecast updates the activity's own band, even when only its age changed")
    func newerForecastKeepsBand() throws {
        let newer = try makeForecast(generatedAt: "2026-12-10T05:00:00Z")
        let state = try #require(StormActivityPlanner.updatedState(
            for: running(try makeForecast()), forecast: newer, isLive: true, unitSystem: .imperial
        ))
        #expect(state.band == .summit)
        #expect(state.snow24h == newer.bands.summit.snow24h)
        #expect(state.updatedAt == newer.provenance.generatedDate)
    }

    @Test("Older, undated, preview, missing and foreign forecasts never replace the running one")
    func rejectsUnusableForecasts() throws {
        let current = running(try makeForecast())
        let candidates: [(ForecastResponse?, Bool)] = [
            (try makeForecast(generatedAt: "2026-12-10T02:59:59Z", bestWindow: "changed"), true),
            (try makeForecast(generatedAt: "yesterday", bestWindow: "changed"), true),
            (try makeForecast(generatedAt: "2026-12-11T00:00:00Z", bestWindow: "changed"), false),
            (try makeForecast(slug: "snowbird", generatedAt: "2026-12-11T00:00:00Z"), true),
            (nil, false)
        ]
        for (forecast, isLive) in candidates {
            #expect(StormActivityPlanner.updatedState(
                for: current, forecast: forecast, isLive: isLive, unitSystem: .imperial
            ) == nil)
        }
    }

    @Test("A unit change re-renders the running numbers when the store only has an older forecast or a preview",
          arguments: [true, false])
    func unitChangeKeepsNumbers(isLive: Bool) throws {
        let current = running(try makeForecast(bestWindow: "running"))
        let older = try makeForecast(generatedAt: "2026-12-09T00:00:00Z", bestWindow: "older")
        let state = try #require(StormActivityPlanner.updatedState(
            for: current, forecast: older, isLive: isLive, unitSystem: .metric
        ))
        #expect(state.unitSystem == .metric)
        #expect(state.bestWindow == "running")
        #expect(state.updatedAt == current.state.updatedAt)
        #expect(state.band == .summit)
    }

    @Test("Applying a planned update leaves nothing more to plan")
    func updatesConverge() throws {
        let newer = try makeForecast(generatedAt: "2026-12-10T05:00:00.250Z")
        let state = try #require(StormActivityPlanner.updatedState(
            for: running(try makeForecast()), forecast: newer, isLive: true, unitSystem: .metric
        ))
        #expect(StormActivityPlanner.updatedState(
            for: .init(slug: "alta", state: state), forecast: newer, isLive: true, unitSystem: .metric
        ) == nil)
    }

    @Test("Refetches once the forecast reaches the refetch interval")
    func refetchThreshold() throws {
        let current = running(try makeForecast())
        let due = current.state.updatedAt.addingTimeInterval(StormActivityPlanner.refetchInterval)
        #expect(StormActivityPlanner.needsRefetch(current, now: due))
        #expect(!StormActivityPlanner.needsRefetch(current, now: due.addingTimeInterval(-1)))
    }
}

@Suite("ResortStore support for storm activities")
@MainActor
struct ResortStoreStormActivityTests {
    /// Each test registers its own host, so tests can run in parallel with each other.
    private final class HostStub: URLProtocol, @unchecked Sendable {
        private static let lock = NSLock()
        nonisolated(unsafe) private static var bodies: [String: Data] = [:]

        static func setForecast(_ body: Data?, host: String) {
            lock.withLock { bodies[host] = body }
        }

        override class func canInit(with request: URLRequest) -> Bool { true }
        override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
        override func stopLoading() {}

        override func startLoading() {
            let url = request.url!
            let body = url.path.hasSuffix("/forecast") ? Self.lock.withLock { Self.bodies[url.host ?? ""] } : nil
            let response = HTTPURLResponse(
                url: url, statusCode: body == nil ? 503 : 200, httpVersion: nil, headerFields: nil
            )!
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: body ?? Data())
            client?.urlProtocolDidFinishLoading(self)
        }
    }

    private struct Rig {
        let store: ResortStore
        let cache: ForecastDiskCache
        let host: String
        let suiteName: String
        let directory: URL

        @MainActor
        init(serving forecast: ForecastResponse? = nil) throws {
            let id = UUID().uuidString.lowercased()
            host = "\(id).cirque.test"
            suiteName = "cirque-storm-\(id)"
            directory = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first!
                .appendingPathComponent(suiteName, isDirectory: true)
            cache = ForecastDiskCache(directoryURL: directory)
            let config = URLSessionConfiguration.ephemeral
            config.protocolClasses = [HostStub.self]
            store = ResortStore(
                apiClient: CirqueAPIClient(
                    baseURL: try #require(URL(string: "https://\(host)")),
                    session: URLSession(configuration: config)
                ),
                defaults: try #require(UserDefaults(suiteName: suiteName)),
                diskCache: cache
            )
            HostStub.setForecast(try forecast.map { try JSONEncoder().encode($0) }, host: host)
        }

        func cleanup() {
            HostStub.setForecast(nil, host: host)
            UserDefaults(suiteName: suiteName)?.removePersistentDomain(forName: suiteName)
            try? FileManager.default.removeItem(at: directory)
        }
    }

    @Test("The bundled Alta preview is not live until a real forecast replaces it")
    func previewBecomesLive() async throws {
        let rig = try Rig(serving: makeForecast())
        defer { rig.cleanup() }
        #expect(rig.store.forecasts["alta"] != nil)
        #expect(!rig.store.hasLiveForecast(for: "alta"))
        #expect(!rig.store.hasLiveForecast(for: "snowbird"))

        await rig.store.refreshForecast(for: "alta")
        #expect(rig.store.hasLiveForecast(for: "alta"))
    }

    @Test("A disk-cached forecast counts as real after the network fails")
    func diskCacheIsReal() async throws {
        let rig = try Rig()
        defer { rig.cleanup() }
        try await rig.cache.saveForecast(makeForecast(), for: "alta")
        await rig.store.refreshCurrentResort()
        #expect(rig.store.forecastCachedAt["alta"] != nil)
        #expect(rig.store.hasLiveForecast(for: "alta"))
    }

    @Test("Synthetic climatology from the API is never shown and does not replace a real forecast")
    func syntheticFallbackIsNotLive() async throws {
        let synthetic = try makeForecast(generatedAt: "2026-12-11T00:00:00Z", cacheStatus: .fallback)
        let rig = try Rig(serving: synthetic)
        defer { rig.cleanup() }
        await rig.store.refreshCurrentResort()
        #expect(rig.store.forecasts["alta"] != synthetic)
        #expect(rig.store.forecastSource(for: "alta") == .bundledPreview)
        #expect(!rig.store.hasLiveForecast(for: "alta"))

        let real = try makeForecast()
        rig.store.forecasts["alta"] = real
        await rig.store.refreshForecast(for: "alta")
        #expect(rig.store.forecasts["alta"] == real)
    }

    @Test("refreshForecast stores and caches one resort without touching what is on screen")
    func refreshForecastIsNarrow() async throws {
        let snowbird = try makeForecast(slug: "snowbird")
        let rig = try Rig(serving: snowbird)
        defer { rig.cleanup() }
        let store = rig.store
        store.usingOfflineFallback = true
        store.lastError = "earlier"
        store.isLoading = true
        store.forecastCachedAt["snowbird"] = Date()
        let shown = store.currentForecast

        await store.refreshForecast(for: "snowbird")

        #expect(store.forecasts["snowbird"] == snowbird)
        #expect(store.forecastCachedAt["snowbird"] == nil)
        #expect(await rig.cache.loadForecast(for: "snowbird")?.forecast == snowbird)
        #expect(store.selectedResortSlug == "alta")
        #expect(store.currentForecast == shown)
        #expect(store.usingOfflineFallback)
        #expect(store.lastError == "earlier")
        #expect(store.isLoading)
    }

    @Test("A failed refreshForecast keeps the held forecast and does not report an outage")
    func refreshForecastFailure() async throws {
        let rig = try Rig()
        defer { rig.cleanup() }
        let held = try makeForecast(slug: "snowbird")
        rig.store.forecasts["snowbird"] = held
        await rig.store.refreshForecast(for: "snowbird")
        #expect(rig.store.forecasts["snowbird"] == held)
        #expect(!rig.store.usingOfflineFallback)
        #expect(rig.store.lastError == nil)
    }

    @Test("Only a catalog resort on screen can be followed")
    func followableResort() throws {
        let rig = try Rig()
        defer { rig.cleanup() }
        let store = rig.store
        #expect(store.followableResort?.slug == "alta")

        store.selectedResortSlug = "not-in-catalog"
        #expect(store.followableResort == nil)

        store.selectedResortSlug = "alta"
        store.activePointLocation = SearchLocationResult(
            name: "Somewhere", region: "Valais", country: "CH", latitude: 46, longitude: 7,
            elevationM: 2000, timezone: "Europe/Zurich", isCurated: false
        )
        #expect(store.followableResort == nil)
    }
}
