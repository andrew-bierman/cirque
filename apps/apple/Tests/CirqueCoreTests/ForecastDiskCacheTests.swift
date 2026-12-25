import CirqueCore
import Foundation
import Testing

@Suite("ForecastDiskCache corruption & key handling")
struct ForecastDiskCacheTests {
    /// A cache directory nested inside a test-owned folder, so the parent can be checked for escaped files.
    private struct Sandbox {
        let root: URL
        let directory: URL
        let cache: ForecastDiskCache

        init() {
            let cachesBase = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first!
            root = cachesBase.appendingPathComponent("cirque-disk-cache-test-\(UUID().uuidString)", isDirectory: true)
            directory = root.appendingPathComponent("cache", isDirectory: true)
            cache = ForecastDiskCache(directoryURL: directory)
        }

        func remove() {
            try? FileManager.default.removeItem(at: root)
        }

        func createDirectory() throws {
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        }

        func file(_ name: String) -> URL {
            directory.appendingPathComponent(name, isDirectory: false)
        }

        func fileNames(in url: URL) -> [String] {
            ((try? FileManager.default.contentsOfDirectory(atPath: url.path)) ?? []).sorted()
        }
    }

    // Whole seconds: the cache writes `.iso8601` dates.
    private let cachedAt = Date(timeIntervalSince1970: 1_765_344_000)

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

    private func dashboard(from forecast: ForecastResponse, resortCount: Int) throws -> DashboardResponse {
        let resorts = Array(try CirqueFixtures.loadResorts().prefix(resortCount))
        return CirqueFixtures.sampleDashboard(
            from: CirqueFixtures.sampleCompareItems(resorts: resorts, altaForecast: forecast)
        )
    }

    @Test("Garbage bytes read as a miss, and the next save recovers the entry")
    func garbageBytesThenSaveRecovers() async throws {
        let box = Sandbox()
        defer { box.remove() }
        try box.createDirectory()
        let garbage = Data([0xFF, 0x00, 0x13, 0x37])
        try garbage.write(to: box.file("forecast-alta.json"))
        try garbage.write(to: box.file("dashboard-default.json"))

        #expect(await box.cache.loadForecast(for: "alta") == nil)
        #expect(await box.cache.loadDashboard() == nil)

        let alta = try forecast()
        let board = try dashboard(from: alta, resortCount: 3)
        try await box.cache.saveForecast(alta, for: "alta", cachedAt: cachedAt)
        try await box.cache.saveDashboard(board, cachedAt: cachedAt)

        let loadedForecast = await box.cache.loadForecast(for: "alta")
        #expect(loadedForecast?.forecast == alta)
        #expect(loadedForecast?.cachedAt == cachedAt)
        let loadedDashboard = await box.cache.loadDashboard()
        #expect(loadedDashboard?.dashboard == board)
        #expect(loadedDashboard?.cachedAt == cachedAt)
    }

    @Test("A truncated entry reads as a miss")
    func truncatedEntryIsAMiss() async throws {
        let box = Sandbox()
        defer { box.remove() }
        try await box.cache.saveForecast(try forecast(), for: "alta", cachedAt: cachedAt)
        let url = box.file("forecast-alta.json")
        let whole = try Data(contentsOf: url)
        try whole.prefix(whole.count / 2).write(to: url)

        #expect(await box.cache.loadForecast(for: "alta") == nil)
    }

    @Test("Valid JSON without the cachedAt wrapper reads as a miss")
    func unwrappedPayloadIsAMiss() async throws {
        let box = Sandbox()
        defer { box.remove() }
        try box.createDirectory()
        let alta = try forecast()

        // A bare ForecastResponse, as the API returns it.
        try JSONEncoder().encode(alta).write(to: box.file("forecast-alta.json"))
        #expect(await box.cache.loadForecast(for: "alta") == nil)

        // The right wrapper with a numeric date instead of an ISO 8601 string.
        let numericDate = try JSONEncoder().encode(CachedForecastEntry(forecast: alta, cachedAt: cachedAt))
        try numericDate.write(to: box.file("forecast-alta.json"))
        #expect(await box.cache.loadForecast(for: "alta") == nil)
    }

    @Test("Saving again for the same key keeps only the latest entry")
    func overwriteKeepsLatest() async throws {
        let box = Sandbox()
        defer { box.remove() }
        let first = try forecast(name: "First Save")
        let second = try forecast(name: "Second Save")
        let later = cachedAt.addingTimeInterval(3600)

        try await box.cache.saveForecast(first, for: "alta", cachedAt: cachedAt)
        try await box.cache.saveForecast(second, for: "alta", cachedAt: later)

        let loaded = await box.cache.loadForecast(for: "alta")
        #expect(loaded?.forecast == second)
        #expect(loaded?.cachedAt == later)
        #expect(box.fileNames(in: box.directory) == ["forecast-alta.json"])
    }

    @Test("Forecast slugs and dashboard keys are stored independently")
    func keysAreIsolated() async throws {
        let box = Sandbox()
        defer { box.remove() }
        let alta = try forecast()
        let snowbird = try forecast(slug: "snowbird", name: "Snowbird")
        let defaultBoard = try dashboard(from: alta, resortCount: 3)
        let favoritesBoard = try dashboard(from: alta, resortCount: 5)
        #expect(defaultBoard != favoritesBoard)

        try await box.cache.saveForecast(alta, for: "alta", cachedAt: cachedAt)
        try await box.cache.saveForecast(snowbird, for: "snowbird", cachedAt: cachedAt)
        try await box.cache.saveDashboard(defaultBoard, cachedAt: cachedAt)
        try await box.cache.saveDashboard(favoritesBoard, key: "favorites", cachedAt: cachedAt)

        #expect(await box.cache.loadForecast(for: "alta")?.forecast == alta)
        #expect(await box.cache.loadForecast(for: "snowbird")?.forecast == snowbird)
        #expect(await box.cache.loadForecast(for: "brighton") == nil)
        #expect(await box.cache.loadDashboard()?.dashboard == defaultBoard)
        #expect(await box.cache.loadDashboard(key: "favorites")?.dashboard == favoritesBoard)
        #expect(await box.cache.loadDashboard(key: "other") == nil)
        // A dashboard key never reads a forecast file of the same name, or the reverse.
        #expect(await box.cache.loadDashboard(key: "alta") == nil)
        #expect(await box.cache.loadForecast(for: "default") == nil)
        #expect(box.fileNames(in: box.directory) == [
            "dashboard-default.json", "dashboard-favorites.json", "forecast-alta.json", "forecast-snowbird.json"
        ])
    }

    @Test("A path-traversal slug stays inside the cache directory")
    func traversalSlugStaysInsideDirectory() async throws {
        let box = Sandbox()
        defer { box.remove() }
        let evil = try forecast(slug: "../evil", name: "Evil")

        try await box.cache.saveForecast(evil, for: "../evil", cachedAt: cachedAt)

        #expect(box.fileNames(in: box.root) == ["cache"])
        #expect(box.fileNames(in: box.directory) == ["forecast-___evil.json"])
        #expect(await box.cache.loadForecast(for: "../evil")?.forecast == evil)

        // Pinned behaviour: keys that sanitise to the same name share one file.
        #expect(await box.cache.loadForecast(for: "___evil")?.forecast == evil)

        // An empty key falls back to "default" instead of producing "forecast-.json".
        try await box.cache.saveForecast(evil, for: "", cachedAt: cachedAt)
        #expect(box.fileNames(in: box.directory) == ["forecast-___evil.json", "forecast-default.json"])
    }

    @Test("clearAll on a directory that was never created does not throw, and the cache still works after it")
    func clearAllOnMissingDirectory() async throws {
        let box = Sandbox()
        defer { box.remove() }
        #expect(!FileManager.default.fileExists(atPath: box.directory.path))

        try await box.cache.clearAll()
        try await box.cache.clearAll()
        #expect(await box.cache.loadForecast(for: "alta") == nil)
        #expect(await box.cache.loadDashboard() == nil)

        let alta = try forecast()
        try await box.cache.saveForecast(alta, for: "alta", cachedAt: cachedAt)
        #expect(await box.cache.loadForecast(for: "alta")?.forecast == alta)

        try await box.cache.clearAll()
        #expect(!FileManager.default.fileExists(atPath: box.directory.path))
        #expect(await box.cache.loadForecast(for: "alta") == nil)
    }

    @Test("cachedAt is stored to whole seconds")
    func cachedAtDropsFractionalSeconds() async throws {
        let box = Sandbox()
        defer { box.remove() }
        // Pinned behaviour: `.iso8601` has no fractional seconds, so a reloaded timestamp loses its sub-second part.
        try await box.cache.saveForecast(try forecast(), for: "alta", cachedAt: cachedAt.addingTimeInterval(0.25))

        #expect(await box.cache.loadForecast(for: "alta")?.cachedAt == cachedAt)
    }
}
