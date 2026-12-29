import CirqueCore
import Foundation
import Testing

/// Network stub -> `CirqueAPIClient` -> `ResortStore` -> `ForecastDiskCache`, end to end.
/// Each rig uses its own host, defaults suite and cache folder, so these tests can run in parallel.
@Suite("Forecast pipeline")
@MainActor
struct ForecastPipelineTests {
    private static let forecastPath = "/v1/resorts/alta/forecast"
    private static let observationsPath = "/v1/resorts/alta/observations"
    private static let dashboardPath = "/v1/dashboard"

    // MARK: - Provenance

    @Test("A new store reports its seeded data as bundled samples")
    func seededStoreIsSample() throws {
        let rig = try PipelineRig()
        defer { rig.cleanup() }

        #expect(rig.store.forecastSource(for: "alta") == .bundledPreview)
        #expect(rig.store.forecastSource(for: "snowbird") == nil)
        #expect(rig.store.hasSampleObservations(for: "alta"))
        #expect(!rig.store.hasSampleObservations(for: "snowbird"))
        #expect(rig.store.isDashboardSample)
    }

    @Test("Live data survives an app restart during an outage, as cached data")
    func liveThenOutageWithFreshStore() async throws {
        let rig = try PipelineRig()
        defer { rig.cleanup() }
        let before = Date()
        await rig.store.loadInitialData()

        #expect(rig.store.forecasts["alta"] == rig.live.forecast)
        #expect(rig.store.forecastSource(for: "alta") == .live)
        #expect(rig.store.observations["alta"] == rig.live.observations)
        #expect(!rig.store.hasSampleObservations(for: "alta"))
        #expect(rig.store.dashboard == rig.live.dashboard)
        #expect(!rig.store.isDashboardSample)

        rig.goOffline()
        let restarted = rig.makeStore()
        let initialCachedAt = try #require(restarted.forecastCachedAt["alta"])
        #expect(restarted.forecastSource(for: "alta") == .cached(initialCachedAt))
        await restarted.loadInitialData()

        #expect(restarted.usingOfflineFallback)
        #expect(restarted.lastError != nil)
        #expect(restarted.forecasts["alta"] == rig.live.forecast)
        let cachedAt = try #require(restarted.forecastCachedAt["alta"])
        #expect(restarted.forecastSource(for: "alta") == .cached(cachedAt))
        // The age counts from the fetch, not from the restart. Disk dates are whole seconds.
        #expect(cachedAt >= before.addingTimeInterval(-1) && cachedAt <= Date())
        #expect(restarted.dashboard == rig.live.dashboard)
        #expect(!restarted.isDashboardSample)
        // Real observations from the previous live fetch are hydrated from cache; sample ones are not.
        #expect(restarted.observations["alta"] == rig.live.observations)
        #expect(!restarted.hasSampleObservations(for: "alta"))

        rig.goOnline()
        await restarted.refreshCurrentResort()
        #expect(restarted.forecastSource(for: "alta") == .live)
        #expect(!restarted.usingOfflineFallback)
    }

    @Test("Sample stations are dropped when the live forecast arrives without observations", arguments: [true, false])
    func sampleObservationsNeverJoinLiveForecast(initialLoad: Bool) async throws {
        let rig = try PipelineRig()
        defer { rig.cleanup() }
        rig.stub.set(Self.observationsPath, .status(504))

        if initialLoad {
            await rig.store.loadInitialData()
        } else {
            await rig.store.refreshCurrentResort()
        }

        #expect(rig.store.forecastSource(for: "alta") == .live)
        #expect(rig.store.observations["alta"] == nil)
    }

    @Test("Real stations stay when a later observations fetch fails")
    func liveObservationsSurviveFailedRefresh() async throws {
        let rig = try PipelineRig()
        defer { rig.cleanup() }
        await rig.store.refreshCurrentResort()
        rig.stub.set(Self.observationsPath, .status(504))

        await rig.store.refreshCurrentResort()

        #expect(rig.store.observations["alta"] == rig.live.observations)
        #expect(!rig.store.hasSampleObservations(for: "alta"))
    }

    /// Endpoints `loadInitialData()` requests besides the forecast.
    @Test("Initial load keeps the live forecast when one other endpoint fails", arguments: [
        "/v1/resorts", "/v1/compare", "/v1/resorts/alta/observations", "/v1/dashboard",
    ])
    func initialLoadSurvivesOneFailedEndpoint(failing: String) async throws {
        let rig = try PipelineRig()
        defer { rig.cleanup() }
        rig.stub.set(failing, .status(500))

        await rig.store.loadInitialData()

        #expect(rig.stub.requestedPaths.contains(failing))
        #expect(rig.store.forecastSource(for: "alta") == .live)
        #expect(rig.store.forecasts["alta"] == rig.live.forecast)
    }

    /// `refreshCurrentResort()` requests only the forecast, observations, alerts and travel corridor.
    @Test("Refresh keeps the live forecast when alerts fail")
    func refreshSurvivesFailedAlerts() async throws {
        let rig = try PipelineRig()
        defer { rig.cleanup() }
        let alertsPath = "/v1/resorts/alta/alerts"
        rig.stub.set(alertsPath, .status(500))

        await rig.store.refreshCurrentResort()

        #expect(rig.stub.requestedPaths.contains(alertsPath))
        #expect(!rig.stub.requestedPaths.contains("/v1/compare"))
        #expect(rig.store.forecastSource(for: "alta") == .live)
        #expect(rig.store.forecasts["alta"] == rig.live.forecast)
    }

    @Test("A failing forecast does not discard live resorts and compare rows")
    func failedForecastKeepsLiveLists() async throws {
        let rig = try PipelineRig()
        defer { rig.cleanup() }
        rig.stub.set(Self.forecastPath, .status(500))

        await rig.store.loadInitialData()

        #expect(rig.stub.requestedPaths.contains(Self.forecastPath))
        #expect(rig.store.resorts == rig.live.resorts)
        #expect(rig.store.compareItems == rig.live.compare)
    }

    @Test("A dashboard rebuilt from live compare rows is not a sample")
    func dashboardFromLiveCompareIsNotSample() async throws {
        let rig = try PipelineRig()
        defer { rig.cleanup() }
        rig.stub.set(Self.dashboardPath, .status(500))

        await rig.store.loadInitialData()

        #expect(rig.store.compareItems == rig.live.compare)
        #expect(rig.store.dashboard?.totalResortsTracked == rig.live.compare.count)
        #expect(!rig.store.isDashboardSample)
    }

    // MARK: - Bad responses and a bad cache

    @Test("A bad response with a corrupt cache keeps the bundled preview, labelled as such",
          arguments: [PipelineReply.status(500), .body(Data("{ not json".utf8)), .body(Data())])
    func badResponseAndCorruptCache(reply: PipelineReply) async throws {
        let rig = try PipelineRig()
        defer { rig.cleanup() }
        try FileManager.default.createDirectory(at: rig.directory, withIntermediateDirectories: true)
        try Data([0xFF, 0x00]).write(to: rig.directory.appendingPathComponent("forecast-alta.json"))
        rig.stub.set(Self.forecastPath, reply)

        await rig.store.refreshCurrentResort()

        #expect(rig.store.usingOfflineFallback)
        #expect(rig.store.lastError != nil)
        #expect(rig.store.forecastSource(for: "alta") == .bundledPreview)

        // The next live result repairs the cache file.
        rig.goOnline()
        await rig.store.refreshCurrentResort()
        #expect(await rig.cache.loadForecast(for: "alta")?.forecast == rig.live.forecast)
    }

    @Test("A bad response falls back to the cached forecast",
          arguments: [PipelineReply.status(500), .body(Data("{ not json".utf8))])
    func badResponseUsesCache(reply: PipelineReply) async throws {
        let rig = try PipelineRig()
        defer { rig.cleanup() }
        let cachedAt = Date(timeIntervalSince1970: 1_765_344_000)
        try await rig.cache.saveForecast(rig.live.forecast, for: "alta", cachedAt: cachedAt)
        rig.stub.set(Self.forecastPath, reply)

        await rig.store.refreshCurrentResort()

        #expect(rig.store.forecasts["alta"] == rig.live.forecast)
        #expect(rig.store.forecastSource(for: "alta") == .cached(cachedAt))
    }

    @Test("A failed refresh keeps the in-memory forecast over an older, future-dated or missing disk copy",
          arguments: [-7200.0, 86_400.0, nil] as [TimeInterval?])
    func memoryBeatsUntrustworthyDisk(diskOffset: TimeInterval?) async throws {
        let rig = try PipelineRig()
        defer { rig.cleanup() }
        let before = Date()
        await rig.store.refreshCurrentResort()
        await rig.store.refreshDashboard()

        try await rig.cache.clearAll()
        if let diskOffset {
            let date = Date().addingTimeInterval(diskOffset)
            let other = try CirqueFixtures.loadAltaForecast()
            #expect(other != rig.live.forecast)
            try await rig.cache.saveForecast(other, for: "alta", cachedAt: date)
            try await rig.cache.saveDashboard(try CirqueFixtures.loadDashboard(), cachedAt: date)
        }
        rig.goOffline()
        await rig.store.refreshCurrentResort()
        await rig.store.refreshDashboard()

        #expect(rig.store.forecasts["alta"] == rig.live.forecast)
        let cachedAt = try #require(rig.store.forecastCachedAt["alta"])
        #expect(cachedAt >= before && cachedAt <= Date())
        #expect(rig.store.forecastSource(for: "alta") == .cached(cachedAt))
        #expect(rig.store.dashboard == rig.live.dashboard)
        #expect(rig.store.dashboardCachedAt != nil)
    }

    @Test("Re-seeding an emptied resort list does not replace live data with samples")
    func reseedKeepsLiveForecast() async throws {
        let rig = try PipelineRig()
        defer { rig.cleanup() }
        await rig.store.loadInitialData()
        rig.store.resorts = []
        rig.goOffline()

        await rig.store.loadInitialData()

        #expect(!rig.store.resorts.isEmpty)
        #expect(rig.store.forecasts["alta"] == rig.live.forecast)
        #expect(rig.store.forecastSource(for: "alta") != .bundledPreview)
        #expect(!rig.store.hasSampleObservations(for: "alta"))
    }

    // MARK: - Cancellation and overlapping loads

    @Test("A cancelled initial load is not an outage and keeps showing the saved copies")
    func cancelledInitialLoad() async throws {
        let rig = try PipelineRig()
        defer { rig.cleanup() }
        let cachedAt = Date(timeIntervalSince1970: 1_765_344_000)
        try await rig.cache.saveForecast(rig.live.forecast, for: "alta", cachedAt: cachedAt)
        try await rig.cache.saveDashboard(rig.live.dashboard, cachedAt: cachedAt)
        rig.stub.setAll(.hang)
        let alert = WeatherAlert(
            id: "shown", event: "Winter Storm Warning", severity: .unknown, headline: "h", description: "d",
            startsAt: "2026-12-10T00:00:00Z", expiresAt: "2026-12-11T00:00:00Z", source: "test"
        )
        rig.store.alerts = [alert]

        let load = Task { await rig.store.loadInitialData() }
        try await rig.stub.waitForRequest(Self.forecastPath)
        load.cancel()
        await load.value

        #expect(!rig.store.isLoading)
        #expect(!rig.store.usingOfflineFallback)
        #expect(rig.store.lastError == nil)
        #expect(rig.store.forecasts["alta"] == rig.live.forecast)
        #expect(rig.store.forecastSource(for: "alta") == .cached(cachedAt))
        #expect(rig.store.dashboard == rig.live.dashboard)
        #expect(!rig.store.isDashboardSample)
        #expect(rig.store.alerts == [alert])
    }

    @Test("A slow failure does not undo a newer live result for the same resort")
    func supersededFailureIsIgnored() async throws {
        let rig = try PipelineRig()
        defer { rig.cleanup() }
        rig.stub.set(Self.forecastPath, .status(503, delay: 0.5))
        let slow = Task { await rig.store.refreshCurrentResort() }
        try await rig.stub.waitForRequest(Self.forecastPath)
        rig.goOnline()

        await rig.store.refreshCurrentResort()
        await slow.value

        #expect(rig.store.forecasts["alta"] == rig.live.forecast)
        #expect(rig.store.forecastSource(for: "alta") == .live)
        #expect(!rig.store.usingOfflineFallback)
        #expect(rig.store.lastError == nil)
    }

    @Test("isLoading stays on until the last overlapping load ends")
    func overlappingLoadsShareLoadingFlag() async throws {
        let rig = try PipelineRig()
        defer { rig.cleanup() }
        rig.stub.set(Self.forecastPath, .hang)
        let hanging = Task { await rig.store.refreshCurrentResort() }
        try await rig.stub.waitForRequest(Self.forecastPath)

        await rig.store.refreshDashboard()
        #expect(rig.store.isLoading)

        hanging.cancel()
        await hanging.value
        #expect(!rig.store.isLoading)
    }

    // MARK: - Client and formatting edges

    @Test("A slug is sent as one encoded path segment")
    func slugEncoding() async throws {
        let rig = try PipelineRig()
        defer { rig.cleanup() }
        let client = rig.stub.makeClient()

        _ = try? await client.fetchForecast(slug: "a/b?c#d e")
        #expect(rig.stub.requestedPaths == ["/v1/resorts/a%2Fb%3Fc%23d%20e/forecast"])

        for slug in ["", ".", ".."] {
            await #expect(throws: CirqueAPIError.self) { try await client.fetchForecast(slug: slug) }
        }
        #expect(rig.stub.requestedPaths.count == 1)
    }

    @Test("An unusable elevation throws instead of trapping", arguments: [Double.nan, .infinity, 1e300])
    func unusableElevation(elevationM: Double) async throws {
        let rig = try PipelineRig()
        defer { rig.cleanup() }
        let client = rig.stub.makeClient()
        let location = SearchLocationResult(
            name: "Peak", region: "Valais", country: "CH", latitude: 46, longitude: 7,
            elevationM: elevationM, timezone: "Europe/Zurich", isCurated: false
        )

        await #expect(throws: CirqueAPIError.self) { try await client.fetchPointForecast(location: location) }
    }

    @Test("Values that are not displayable numbers format as a dash", arguments: UnitSystem.allCases)
    func unavailableValues(unit: UnitSystem) {
        for value in [Double.nan, .infinity, -.infinity] {
            #expect(CirqueUnits.formatSnow(value, unit: unit) == "—")
        }
        for value in [Double.nan, .infinity, -.infinity, 1e300] {
            #expect(CirqueUnits.formatTemp(value, unit: unit) == "—")
            #expect(CirqueUnits.formatWind(value, unit: unit) == "—")
            #expect(CirqueUnits.formatElevation(value, unit: unit) == "—")
            #expect(CirqueUnits.formatSnowRange(SnowRange(p10Cm: 1, p50Cm: 2, p90Cm: value), unit: unit) == "—")
        }
    }
}

// MARK: - Harness

/// Live payloads that differ from the bundled seed, so "live applied" and "sample still shown" are distinct.
struct PipelinePayloads {
    let resorts: [Resort]
    let compare: [CompareResortItem]
    let forecast: ForecastResponse
    let observations: ObservationsResponse
    let dashboard: DashboardResponse

    init() throws {
        let base = try CirqueFixtures.loadAltaForecast()
        resorts = Array(try CirqueFixtures.loadResorts().prefix(3))
        forecast = ForecastResponse(
            resortSlug: "alta", resortName: "Alta (live)", region: base.region, timezone: base.timezone,
            briefing: base.briefing, bands: base.bands, models: base.models, provenance: base.provenance
        )
        compare = CirqueFixtures.sampleCompareItems(resorts: resorts, altaForecast: forecast)
        observations = ObservationsResponse(
            resortSlug: "alta", resortName: "Alta (live)", stations: [], updatedAt: "LIVE"
        )
        dashboard = CirqueFixtures.sampleDashboard(from: compare)
    }

    func routes() throws -> [String: PipelineReply] {
        let encoder = JSONEncoder()
        return [
            "/v1/resorts": .body(try encoder.encode(resorts)),
            "/v1/compare": .body(try encoder.encode(compare)),
            "/v1/dashboard": .body(try encoder.encode(dashboard)),
            "/v1/resorts/alta/forecast": .body(try encoder.encode(forecast)),
            "/v1/resorts/alta/observations": .body(try encoder.encode(observations))
        ]
    }
}

@MainActor
struct PipelineRig {
    let live: PipelinePayloads
    let stub = PipelineStub()
    let directory: URL
    let cache: ForecastDiskCache
    let store: ResortStore
    private let liveRoutes: [String: PipelineReply]
    private let suiteName: String

    init() throws {
        live = try PipelinePayloads()
        liveRoutes = try live.routes()
        directory = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first!
            .appendingPathComponent("cirque-pipeline-test-\(UUID().uuidString)", isDirectory: true)
        suiteName = "cirque-pipeline-\(UUID().uuidString)"
        cache = ForecastDiskCache(directoryURL: directory)
        stub.replace(routes: liveRoutes)
        store = ResortStore(
            apiClient: stub.makeClient(), defaults: UserDefaults(suiteName: suiteName)!, diskCache: cache
        )
    }

    /// A second store over the same disk and defaults, as after an app restart.
    func makeStore() -> ResortStore {
        ResortStore(
            apiClient: stub.makeClient(),
            defaults: UserDefaults(suiteName: suiteName)!,
            diskCache: ForecastDiskCache(directoryURL: directory)
        )
    }

    func goOffline() { stub.setAll(.unreachable) }
    func goOnline() { stub.replace(routes: liveRoutes) }

    func cleanup() {
        stub.remove()
        UserDefaults(suiteName: suiteName)?.removePersistentDomain(forName: suiteName)
        try? FileManager.default.removeItem(at: directory)
    }
}

enum PipelineReply: Sendable {
    case body(Data, headers: [String: String] = [:])
    case status(Int, delay: TimeInterval = 0)
    /// A 503 whose body says what is unavailable, as the API sends when it is up but a source is not.
    case unavailable(String)
    case unreachable
    /// Never answers; the request ends only by cancellation.
    case hang
}

/// Routes for one unique host, so parallel tests never see each other's replies.
final class PipelineStub: Sendable {
    let host = "\(UUID().uuidString.lowercased()).cirque.test"

    func makeClient() -> CirqueAPIClient {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [PipelineURLProtocol.self]
        return CirqueAPIClient(baseURL: URL(string: "https://\(host)")!, session: URLSession(configuration: config))
    }

    /// Unlisted paths answer 404.
    func replace(routes: [String: PipelineReply]) {
        PipelineURLProtocol.update(host) { $0.routes = routes; $0.fallback = .status(404) }
    }

    func set(_ path: String, _ reply: PipelineReply) {
        PipelineURLProtocol.update(host) { $0.routes[path] = reply }
    }

    func setAll(_ reply: PipelineReply) {
        PipelineURLProtocol.update(host) { $0.routes = [:]; $0.fallback = reply }
    }

    func remove() {
        PipelineURLProtocol.removeHost(host)
    }

    var requestedPaths: [String] {
        PipelineURLProtocol.requestedPaths(host)
    }

    func waitForRequest(_ path: String) async throws {
        for _ in 0 ..< 2000 {
            if requestedPaths.contains(path) { return }
            try await Task.sleep(for: .milliseconds(5))
        }
        Issue.record("No request for \(path)")
    }
}

private final class PipelineURLProtocol: URLProtocol, @unchecked Sendable {
    struct HostState {
        var routes: [String: PipelineReply] = [:]
        var fallback = PipelineReply.status(404)
        var requested: [String] = []
    }

    private static let lock = NSLock()
    nonisolated(unsafe) private static var hosts: [String: HostState] = [:]

    static func update(_ host: String, _ change: (inout HostState) -> Void) {
        lock.withLock { change(&hosts[host, default: HostState()]) }
    }

    static func removeHost(_ host: String) {
        lock.withLock { hosts[host] = nil }
    }

    static func requestedPaths(_ host: String) -> [String] {
        lock.withLock { hosts[host]?.requested ?? [] }
    }

    private let stopLock = NSLock()
    private var stopped = false

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        guard let url = request.url, let host = url.host() else { return }
        let path = url.path(percentEncoded: true)
        // The reply is fixed when the request arrives, so later route changes affect only later requests.
        let reply = Self.lock.withLock { () -> PipelineReply in
            hostsRecord(host, path)
        }
        switch reply {
        case .body(let data, let headers):
            respond(url: url, status: 200, body: data, headers: headers)
        case .status(let code, let delay) where delay > 0:
            DispatchQueue.global().asyncAfter(deadline: .now() + delay) { [self] in
                guard !stopLock.withLock({ stopped }) else { return }
                respond(url: url, status: code, body: Data())
            }
        case .status(let code, _):
            respond(url: url, status: code, body: Data())
        case .unavailable(let message):
            let body = Data(#"{"error":"unavailable","message":"\#(message)"}"#.utf8)
            respond(url: url, status: 503, body: body)
        case .unreachable:
            client?.urlProtocol(self, didFailWithError: URLError(.notConnectedToInternet))
        case .hang:
            break
        }
    }

    override func stopLoading() {
        stopLock.withLock { stopped = true }
    }

    /// Call with `lock` held.
    private func hostsRecord(_ host: String, _ path: String) -> PipelineReply {
        guard var state = Self.hosts[host] else { return .status(404) }
        state.requested.append(path)
        Self.hosts[host] = state
        return state.routes[path] ?? state.fallback
    }

    private func respond(url: URL, status: Int, body: Data, headers: [String: String] = [:]) {
        let response = HTTPURLResponse(url: url, statusCode: status, httpVersion: nil, headerFields: headers)!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: body)
        client?.urlProtocolDidFinishLoading(self)
    }
}
