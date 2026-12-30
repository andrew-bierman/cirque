import Foundation
import Testing

@testable import CirqueCore

@Suite("SharingLocalCache & stale-while-revalidate")
@MainActor
struct LocalCacheTests {
    private let savedAt = Date(timeIntervalSince1970: 1_765_344_000)

    private func tempCacheDir() -> URL {
        let cachesBase = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first!
        return cachesBase.appendingPathComponent("cirque-local-cache-tests-\(UUID().uuidString)", isDirectory: true)
    }

    private func makeDefaults() -> (suiteName: String, defaults: UserDefaults) {
        let suiteName = "cirque-local-cache-prefs-\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suiteName)!
        return (suiteName, defaults)
    }

    private func forecast(slug: String = "alta", name: String = "Alta Ski Area") throws -> ForecastResponse {
        let base = try CirqueFixtures.loadAltaForecast()
        return ForecastResponse(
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

    private func alerts(slug: String, title: String) -> CachedAlerts {
        let alert = WeatherAlert(
            id: "alert-\(slug)",
            event: title,
            severity: .severe,
            headline: title,
            description: "Heavy snow expected.",
            startsAt: "2026-12-26T00:00:00Z",
            expiresAt: "2027-12-26T00:00:00Z",
            source: "NWS"
        )
        return CachedAlerts(alerts: [alert], status: .current, checkedAt: savedAt)
    }

    // MARK: - SharingLocalCache (FileStorage.inMemory & Disk)

    @Test("In-memory cache isolates instances and round-trips saved locations, forecasts, and alerts")
    func inMemoryCacheRoundTripAndIsolation() throws {
        let cacheA = SharingLocalCache.inMemory()
        let cacheB = SharingLocalCache.inMemory()

        let resorts = try CirqueFixtures.loadResorts()
        let alta = try forecast(slug: "alta", name: "Alta Live")
        let snowbirdAlerts = alerts(slug: "snowbird", title: "Winter Storm Warning")

        cacheA.save(resorts, for: .resorts, savedAt: savedAt)
        cacheA.save(alta, for: .forecast(slug: "alta"), savedAt: savedAt)
        cacheA.save(snowbirdAlerts, for: .alerts(slug: "snowbird"), savedAt: savedAt)

        #expect(cacheA.load([Resort].self, for: .resorts) == resorts)
        let loadedForecast = try #require(cacheA.loadEntry(ForecastResponse.self, for: .forecast(slug: "alta")))
        #expect(loadedForecast.value == alta)
        #expect(loadedForecast.savedAt == savedAt)
        #expect(cacheA.load(CachedAlerts.self, for: .alerts(slug: "snowbird")) == snowbirdAlerts)

        #expect(cacheB.load([Resort].self, for: .resorts) == nil)
        #expect(cacheB.load(ForecastResponse.self, for: .forecast(slug: "alta")) == nil)

        cacheA.remove(for: .forecast(slug: "alta"))
        #expect(cacheA.load(ForecastResponse.self, for: .forecast(slug: "alta")) == nil)
        #expect(cacheA.load([Resort].self, for: .resorts) == resorts)

        cacheA.clearAll()
        #expect(cacheA.load([Resort].self, for: .resorts) == nil)
        #expect(cacheA.load(CachedAlerts.self, for: .alerts(slug: "snowbird")) == nil)
    }

    @Test("Disk cache persists across instances and scopes directories by API baseURL")
    func diskCachePersistenceAndOriginScoping() throws {
        let dir = tempCacheDir()
        defer { try? FileManager.default.removeItem(at: dir) }

        let prodDir = SharingLocalCache.defaultDirectory(root: dir, baseURL: URL(string: "https://api.cirque.ski")!)
        let stagingDir = SharingLocalCache.defaultDirectory(root: dir, baseURL: URL(string: "https://staging.cirque.ski")!)
        #expect(prodDir != stagingDir)

        let writer = SharingLocalCache(directory: prodDir)
        let alta = try forecast(slug: "alta", name: "Prod Alta")
        writer.save(alta, for: .forecast(slug: "alta"), savedAt: savedAt)

        let reader = SharingLocalCache(directory: prodDir)
        let loaded = try #require(reader.loadEntry(ForecastResponse.self, for: .forecast(slug: "alta")))
        #expect(loaded.value == alta)
        #expect(loaded.savedAt == savedAt)

        let stagingReader = SharingLocalCache(directory: stagingDir)
        #expect(stagingReader.load(ForecastResponse.self, for: .forecast(slug: "alta")) == nil)

        // Hex digest produces exact 64-char lowercase SHA-256 hex matching CryptoKit
        let expectedAltaHex = "478cc1059b7388321171a98818ed72a30efbaffce88babc25ad2853df4c7de11"
        #expect(CacheHexDigest.sha256Hex("alta") == expectedAltaHex)
        #expect(CacheKey.forecast(slug: "alta").fileName == "forecast-\(expectedAltaHex).json")
    }

    @Test("Corrupt JSON, stale schema envelopes, and fallback forecasts are ignored and evicted")
    func corruptAndStaleEnvelopesAreEvicted() throws {
        let dir = tempCacheDir()
        defer { try? FileManager.default.removeItem(at: dir) }
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)

        let cache = SharingLocalCache(directory: dir)
        let key = CacheKey.forecast(slug: "alta")
        let fileURL = dir.appending(path: key.fileName, directoryHint: .notDirectory)

        // Corrupt bytes
        try Data([0xFF, 0x00, 0xDE, 0xAD]).write(to: fileURL)
        #expect(cache.load(ForecastResponse.self, for: key) == nil)
        #expect(!FileManager.default.fileExists(atPath: fileURL.path))

        // Stale schema version envelope
        let alta = try forecast()
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .iso8601
        let staleEnvelope = CacheEnvelope(schemaVersion: SharingLocalCache.schemaVersion + 99, savedAt: savedAt, value: alta)
        try encoder.encode(staleEnvelope).write(to: fileURL)
        #expect(cache.load(ForecastResponse.self, for: key) == nil)
        #expect(!FileManager.default.fileExists(atPath: fileURL.path))

        // Synthetic fallback forecast must also be rejected and evicted
        let fallbackProvenance = Provenance(
            generatedAt: alta.provenance.generatedAt,
            engineVersion: alta.provenance.engineVersion,
            mlModelVersion: alta.provenance.mlModelVersion,
            modelsUsed: alta.provenance.modelsUsed,
            dataSources: alta.provenance.dataSources,
            cacheStatus: .fallback
        )
        let fallbackForecast = ForecastResponse(
            resortSlug: alta.resortSlug,
            resortName: alta.resortName,
            region: alta.region,
            timezone: alta.timezone,
            briefing: alta.briefing,
            bands: alta.bands,
            models: alta.models,
            provenance: fallbackProvenance
        )
        let fallbackEnvelope = CacheEnvelope(schemaVersion: SharingLocalCache.schemaVersion, savedAt: savedAt, value: fallbackForecast)
        try encoder.encode(fallbackEnvelope).write(to: fileURL)
        #expect(cache.load(ForecastResponse.self, for: key) == nil)
        #expect(!FileManager.default.fileExists(atPath: fileURL.path))

        // Subsequent valid save recovers cleanly
        cache.save(alta, for: key, savedAt: savedAt)
        #expect(cache.load(ForecastResponse.self, for: key) == alta)
    }

    // MARK: - ResortStore Cold Launch & Location Switching

    @Test("Cold launch hydrates saved locations, forecast, and alerts synchronously while refreshing in background")
    func coldLaunchHydratesSynchronouslyWithoutBlankFlash() async throws {
        let cache = SharingLocalCache.inMemory()
        let (suiteName, defaults) = makeDefaults()
        defer { defaults.removePersistentDomain(forName: suiteName) }

        defaults.set("snowbird", forKey: "cirque.selectedResortSlug")

        let resorts = try CirqueFixtures.loadResorts()
        let cachedSnowbird = try forecast(slug: "snowbird", name: "Snowbird Cached")
        let cachedAlerts = alerts(slug: "snowbird", title: "Cached Avalanche Warning")
        cache.save(resorts, for: .resorts, savedAt: savedAt)
        cache.save(cachedSnowbird, for: .forecast(slug: "snowbird"), savedAt: savedAt)
        cache.save(cachedAlerts, for: .alerts(slug: "snowbird"), savedAt: savedAt)

        let liveSnowbird = try forecast(slug: "snowbird", name: "Snowbird Live")
        let stub = try GatedStubServer(forecast: liveSnowbird, resorts: resorts)
        defer { stub.remove() }

        let store = ResortStore(
            apiClient: stub.makeClient(),
            defaults: defaults,
            diskCache: ForecastDiskCache(directoryURL: tempCacheDir()),
            localCache: cache
        )

        // Synchronously hydrated right after init, before any async load starts
        #expect(store.resorts == resorts)
        #expect(store.forecasts["snowbird"] == cachedSnowbird)
        #expect(store.forecastSource(for: "snowbird") == .cached(savedAt))
        #expect(store.alerts == cachedAlerts.alerts)
        #expect(store.alertsState == .current(checkedAt: savedAt))
        #expect(store.currentForecast?.bands.mid.hourly.isEmpty == false)
        #expect(store.currentForecast?.bands.mid.daily.isEmpty == false)

        let refreshTask = Task { await store.loadInitialData() }
        try await Task.sleep(for: .milliseconds(30))

        // While network is still pending, cached data remains visible
        #expect(store.forecasts["snowbird"] == cachedSnowbird)
        #expect(store.alerts == cachedAlerts.alerts)

        stub.openGate()
        await refreshTask.value

        #expect(store.forecasts["snowbird"] == liveSnowbird)
        #expect(store.forecastSource(for: "snowbird") == .live)
        #expect(cache.load(ForecastResponse.self, for: .forecast(slug: "snowbird")) == liveSnowbird)
    }

    @Test("Switching locations hydrates cached forecast and alerts without blank flash, and clears uncached alerts")
    func locationSwitchHydratesWithoutBlankFlash() async throws {
        let cache = SharingLocalCache.inMemory()
        let (suiteName, defaults) = makeDefaults()
        defer { defaults.removePersistentDomain(forName: suiteName) }

        let altaCached = try forecast(slug: "alta", name: "Alta Cached")
        let altaAlerts = alerts(slug: "alta", title: "Alta Storm Warning")
        let snowbirdCached = try forecast(slug: "snowbird", name: "Snowbird Cached")
        let snowbirdAlerts = alerts(slug: "snowbird", title: "Snowbird Wind Advisory")

        cache.save(altaCached, for: .forecast(slug: "alta"), savedAt: savedAt)
        cache.save(altaAlerts, for: .alerts(slug: "alta"), savedAt: savedAt)
        cache.save(snowbirdCached, for: .forecast(slug: "snowbird"), savedAt: savedAt)
        cache.save(snowbirdAlerts, for: .alerts(slug: "snowbird"), savedAt: savedAt)

        let snowbirdLive = try forecast(slug: "snowbird", name: "Snowbird Live")
        let stub = try GatedStubServer(forecast: snowbirdLive, resorts: try CirqueFixtures.loadResorts())
        defer { stub.remove() }

        let store = ResortStore(
            apiClient: stub.makeClient(),
            defaults: defaults,
            diskCache: ForecastDiskCache(directoryURL: tempCacheDir()),
            localCache: cache
        )

        #expect(store.forecasts["alta"] == altaCached)
        #expect(store.alerts == altaAlerts.alerts)

        // Switching to a cached resort hydrates immediately while the network is gated
        let switchTask = Task { await store.selectResort("snowbird") }
        try await Task.sleep(for: .milliseconds(30))

        #expect(store.selectedResortSlug == "snowbird")
        #expect(store.forecasts["snowbird"] == snowbirdCached)
        #expect(store.forecastSource(for: "snowbird") == .cached(savedAt))
        #expect(store.alerts == snowbirdAlerts.alerts)

        stub.openGate()
        await switchTask.value

        #expect(store.forecasts["snowbird"] == snowbirdLive)
        #expect(store.forecastSource(for: "snowbird") == .live)

        // Switching to an uncached resort clears previous resort's alerts immediately
        store.selectedResortSlug = "jackson-hole"
        #expect(store.alerts.isEmpty)
        #expect(store.alertsState == .loading)
    }
}

private final class GatedStubServer: @unchecked Sendable {
    private let host = "cirque-local-cache-test-\(UUID().uuidString).local"
    private let lock = NSLock()
    private var isOpen = false
    private var waiters: [CheckedContinuation<Void, Never>] = []
    private let forecastData: Data
    private let resortsData: Data

    init(forecast: ForecastResponse, resorts: [Resort]) throws {
        let encoder = JSONEncoder()
        self.forecastData = try encoder.encode(forecast)
        self.resortsData = try encoder.encode(resorts)
        GatedURLProtocol.register(host: host, server: self)
    }

    func remove() {
        openGate()
        GatedURLProtocol.unregister(host: host)
    }

    func openGate() {
        lock.withLock {
            isOpen = true
            let pending = waiters
            waiters.removeAll()
            for waiter in pending {
                waiter.resume()
            }
        }
    }

    func makeClient() -> CirqueAPIClient {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [GatedURLProtocol.self]
        return CirqueAPIClient(
            baseURL: URL(string: "https://\(host)")!,
            session: URLSession(configuration: config)
        )
    }

    fileprivate func respond(to request: URLRequest) async -> (Int, Data) {
        let alreadyOpen = lock.withLock { isOpen }
        if !alreadyOpen {
            await withCheckedContinuation { continuation in
                lock.withLock {
                    if isOpen {
                        continuation.resume()
                    } else {
                        waiters.append(continuation)
                    }
                }
            }
        }

        let path = request.url?.path ?? ""
        if path == "/v1/resorts" {
            return (200, resortsData)
        }
        if path.hasSuffix("/forecast") {
            return (200, forecastData)
        }
        return (404, Data())
    }
}

private final class GatedURLProtocol: URLProtocol, @unchecked Sendable {
    private static let registryLock = NSLock()
    nonisolated(unsafe) private static var servers: [String: GatedStubServer] = [:]

    static func register(host: String, server: GatedStubServer) {
        registryLock.withLock { servers[host] = server }
    }

    static func unregister(host: String) {
        _ = registryLock.withLock { servers.removeValue(forKey: host) }
    }

    override class func canInit(with request: URLRequest) -> Bool {
        guard let host = request.url?.host else { return false }
        return registryLock.withLock { servers[host] != nil }
    }

    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        guard let host = request.url?.host,
              let server = Self.registryLock.withLock({ Self.servers[host] }) else {
            client?.urlProtocol(self, didFailWithError: URLError(.badURL))
            return
        }
        let req = request
        Task {
            let (status, data) = await server.respond(to: req)
            let response = HTTPURLResponse(
                url: req.url!,
                statusCode: status,
                httpVersion: "HTTP/1.1",
                headerFields: ["Content-Type": "application/json"]
            )!
            self.client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            self.client?.urlProtocol(self, didLoad: data)
            self.client?.urlProtocolDidFinishLoading(self)
        }
    }

    override func stopLoading() {}
}
