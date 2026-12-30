import Foundation
import Testing
@testable import CirqueCore

@Suite("ResortStore hot-path indexing, search bounds, and fixture caching")
@MainActor
struct ResortStoreHotPathTests {
    private static func makeIsolatedStore() -> (ResortStore, String) {
        let suite = "cirque.hotpath.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suite)!
        defaults.removePersistentDomain(forName: suite)
        let dir = FileManager.default.temporaryDirectory
            .appendingPathComponent("cirque-hotpath-\(UUID().uuidString)", isDirectory: true)
        let store = ResortStore(
            defaults: defaults,
            diskCache: ForecastDiskCache(directoryURL: dir),
            localCache: NoOpLocalCache()
        )
        return (store, suite)
    }

    @Test("resort(for:), selectedResort, and followableResort stay indexed across catalog mutations")
    func indexedResortLookupTracksCatalogMutations() throws {
        let (store, suite) = Self.makeIsolatedStore()
        defer { UserDefaults(suiteName: suite)?.removePersistentDomain(forName: suite) }

        let allResorts = try CirqueFixtures.loadResorts()
        #expect(allResorts.count >= 2)
        let first = allResorts[0]
        let second = allResorts[1]

        store.resorts = [first, second]
        store.selectedResortSlug = second.slug

        #expect(store.resort(for: first.slug) == first)
        #expect(store.resort(for: second.slug) == second)
        #expect(store.resort(for: "missing-slug") == nil)
        #expect(store.selectedResort == second)
        #expect(store.followableResort == second)

        // Unknown slug falls back to first resort for selectedResort, but never for followableResort.
        store.selectedResortSlug = "nonexistent-peak"
        #expect(store.selectedResort == first)
        #expect(store.followableResort == nil)

        // Clearing catalog empties the index.
        store.resorts = []
        #expect(store.resort(for: first.slug) == nil)
        #expect(store.selectedResort == nil)
        #expect(store.followableResort == nil)
    }

    @Test("catalogSearchResults respects limit and empty/whitespace queries")
    func catalogSearchResultsRespectLimit() throws {
        let (store, suite) = Self.makeIsolatedStore()
        defer { UserDefaults(suiteName: suite)?.removePersistentDomain(forName: suite) }

        store.searchQuery = "   "
        #expect(store.catalogSearchResults(limit: 5).isEmpty)
        #expect(store.suggestedSearchResults.isEmpty)

        store.searchQuery = "US"
        let limited = store.catalogSearchResults(limit: 2)
        #expect(limited.count == 2)
        #expect(store.catalogSearchResults(limit: 0).isEmpty)
        #expect(limited.allSatisfy { $0.isCurated })
    }

    @Test("compareResortsWithoutForecast and dashboardResortsWithoutForecast exclude present rows")
    func unavailableResortsFilterPresentRows() throws {
        let (store, suite) = Self.makeIsolatedStore()
        defer { UserDefaults(suiteName: suite)?.removePersistentDomain(forName: suite) }

        let allResorts = try CirqueFixtures.loadResorts()
        let first = allResorts[0]
        let second = allResorts[1]
        let sampleItems = CirqueFixtures.sampleCompareItems(
            resorts: [first],
            altaForecast: try CirqueFixtures.loadAltaForecast()
        )

        store.resorts = [first, second]
        store.compareItems = sampleItems
        store.compareUnavailableSlugs = []
        #expect(store.compareResortsWithoutForecast.isEmpty)

        store.compareUnavailableSlugs = [first.slug, second.slug]
        let missing = store.compareResortsWithoutForecast
        #expect(missing.map(\.slug) == [second.slug])
    }

    @Test("alertMatches short-circuits disabled rules and preserves deterministic slug order")
    func alertMatchesFastPathsAndOrdering() throws {
        let (store, suite) = Self.makeIsolatedStore()
        defer { UserDefaults(suiteName: suite)?.removePersistentDomain(forName: suite) }

        let alta = try CirqueFixtures.loadAltaForecast()
        let snowbird = ForecastResponse(
            resortSlug: "snowbird",
            resortName: "Snowbird",
            region: alta.region,
            timezone: alta.timezone,
            briefing: alta.briefing,
            bands: alta.bands,
            models: alta.models,
            provenance: alta.provenance
        )
        store.forecasts = ["snowbird": snowbird, "alta": alta]
        store.bundledForecastSlugs = []

        // Disabled rules short-circuit immediately.
        store.alertRules = [
            PowderAlertRule(resortSlug: nil, preferredBand: .mid, minSnow24hCm: 5, minPowderScore: 5, isEnabled: false)
        ]
        #expect(store.alertMatches.isEmpty)

        // Matching count evaluates rule as enabled and respects resortSlug scoping.
        #expect(store.matchingForecastCount(for: store.alertRules[0]) == 2)
        let altaOnly = PowderAlertRule(
            resortSlug: "alta",
            preferredBand: .mid,
            minSnow24hCm: 5,
            minPowderScore: 5,
            isEnabled: true
        )
        #expect(store.matchingForecastCount(for: altaOnly) == 1)

        // Enabled wildcard rule returns deterministic slug-sorted matches.
        store.alertRules = [
            PowderAlertRule(resortSlug: nil, preferredBand: .mid, minSnow24hCm: 5, minPowderScore: 5, isEnabled: true)
        ]
        #expect(store.alertMatches.map(\.resortSlug) == ["alta", "snowbird"])
    }

    @Test("CirqueFixtures returns consistent cached decoded values")
    func cachedFixturesReturnConsistentValues() throws {
        let resortsA = try CirqueFixtures.loadResorts()
        let resortsB = try CirqueFixtures.loadResorts()
        #expect(!resortsA.isEmpty)
        #expect(resortsA == resortsB)

        let forecastA = try CirqueFixtures.loadAltaForecast()
        let forecastB = try CirqueFixtures.loadAltaForecast()
        #expect(forecastA == forecastB)

        let dashboardA = try CirqueFixtures.loadDashboard()
        let dashboardB = try CirqueFixtures.loadDashboard()
        #expect(dashboardA == dashboardB)

        let scorecardA = try CirqueFixtures.loadAccuracyScorecard()
        let scorecardB = try CirqueFixtures.loadAccuracyScorecard()
        #expect(scorecardA == scorecardB)
    }

    @Test("CirqueUnits.formatSnow handles 0, 1, 2, and custom decimal precisions")
    func formatSnowPrecisionBranches() {
        #expect(CirqueUnits.formatSnow(25.4, unit: .imperial, decimals: 0) == "10\"")
        #expect(CirqueUnits.formatSnow(25.4, unit: .imperial, decimals: 1) == "10.0\"")
        #expect(CirqueUnits.formatSnow(25.4, unit: .imperial, decimals: 2) == "10.00\"")
        #expect(CirqueUnits.formatSnow(25.4, unit: .metric, decimals: 1) == "25.4 cm")
        #expect(CirqueUnits.formatSnow(25.4, unit: .metric, decimals: 3) == "25.400 cm")
        #expect(CirqueUnits.formatSnow(.nan, unit: .imperial) == "—")
    }
}
