import CirqueCore
import Foundation
import Testing

@Suite("Watch dashboard content")
struct WatchDashboardContentTests {
    private func item(_ slug: String, snow7d: Double, score: Double = 5) -> CompareResortItem {
        let range = SnowRange(p10Cm: 0, p50Cm: snow7d, p90Cm: snow7d * 2)
        return CompareResortItem(
            slug: slug,
            name: slug.capitalized,
            region: "Utah",
            country: "US",
            midElevationM: 2900,
            snow24h: range,
            snow48h: range,
            snow7d: range,
            avgSlr24h: 12,
            snowQuality: .dryPowder,
            powderScore: score,
            confidencePct: 80,
            currentTempC: -5,
            windHoldRisk: .low
        )
    }

    private func dashboard(_ leaders: [CompareResortItem]) -> DashboardResponse {
        DashboardResponse(
            generatedAt: "2026-12-10T05:00:00Z",
            engineVersion: "test",
            mlModelVersion: "test",
            leaders: leaders,
            totalResortsTracked: leaders.count,
            activeStormCount: 0,
            maxSnow7dCm: 0,
            topResortSlug: leaders.first?.slug,
            summaryHeadline: ""
        )
    }

    private func content(
        dashboard: DashboardResponse? = nil,
        compareItems: [CompareResortItem] = [],
        resorts: [Resort] = [],
        favorites: Set<String> = []
    ) -> WatchDashboardContent {
        WatchDashboardContent(
            dashboard: dashboard,
            compareItems: compareItems,
            resorts: resorts,
            favoriteSlugs: favorites
        )
    }

    @Test("Dashboard leaders keep server order and are capped")
    func leadersKeepServerOrder() {
        let leaders = (1...8).map { item("r\($0)", snow7d: Double($0)) }
        let result = content(dashboard: dashboard(leaders), compareItems: [item("other", snow7d: 500)])
        #expect(result.topSnow.map(\.slug) == ["r1", "r2", "r3", "r4", "r5"])
    }

    @Test("A dashboard with no leaders does not fall back to compare rows")
    func emptyLeadersDoNotFallBack() {
        let result = content(dashboard: dashboard([]), compareItems: [item("sample", snow7d: 44)])
        #expect(result.topSnow.isEmpty)
    }

    @Test("Without a dashboard, compare rows rank by 7-day snow, then score, then slug")
    func compareRowsAreRanked() {
        let rows = [
            item("low", snow7d: 1),
            item("tie-b", snow7d: 20, score: 6),
            item("tie-a", snow7d: 20, score: 6),
            item("tie-top", snow7d: 20, score: 9),
            item("high", snow7d: 40),
            item("lowest", snow7d: 0),
        ]
        #expect(content(compareItems: rows).topSnow.map(\.slug) == ["high", "tie-top", "tie-a", "tie-b", "low"])
    }

    @Test("Every catalog resort is reachable, once, in catalog order")
    func everyResortIsListed() throws {
        let resorts = try CirqueFixtures.loadResorts()
        try #require(resorts.count > 20)
        let favorites: Set<String> = [resorts[2].slug, resorts[resorts.count - 1].slug]

        let result = content(resorts: resorts, favorites: favorites)

        #expect(result.favorites == [resorts[2], resorts[resorts.count - 1]])
        #expect(result.others == resorts.filter { !favorites.contains($0.slug) })
        #expect(result.favorites.count + result.others.count == resorts.count)
    }

    @Test("A favorite missing from the catalog is skipped")
    func unknownFavoriteIsSkipped() throws {
        let resorts = Array(try CirqueFixtures.loadResorts().prefix(2))
        let result = content(resorts: resorts, favorites: ["closed-resort"])
        #expect(result.favorites.isEmpty)
        #expect(result.others == resorts)
    }

    @Test("Empty only when no section has rows")
    func emptyState() throws {
        let resort = try #require(try CirqueFixtures.loadResorts().first)
        #expect(content().isEmpty)
        #expect(content(dashboard: dashboard([])).isEmpty)
        #expect(!content(compareItems: [item("a", snow7d: 1)]).isEmpty)
        #expect(!content(resorts: [resort]).isEmpty)
        #expect(!content(resorts: [resort], favorites: [resort.slug]).isEmpty)
    }

    @Test("7-day snow lookup prefers dashboard leaders over compare items")
    func snow7dLookupPrefersDashboardLeaders() {
        let result = content(
            dashboard: dashboard([item("alta", snow7d: 55)]),
            compareItems: [item("alta", snow7d: 30), item("niseko", snow7d: 72)]
        )
        #expect(result.snow7dCm(for: "alta") == 55)
        #expect(result.snow7dCm(for: "niseko") == 72)
        #expect(result.snow7dCm(for: "unknown") == nil)
    }
}

@MainActor
@Suite("Watch data status")
struct WatchDataStatusTests {
    private let now = Date(timeIntervalSince1970: 1_765_344_000)

    @Test("Live data has no label", arguments: [true, false])
    func liveIsUnlabeled(isRefreshing: Bool) {
        #expect(WatchDataStatus.label(for: .live, isRefreshing: isRefreshing, now: now) == nil)
    }

    @Test("Sample data is labeled whether or not a refresh is running")
    func sampleIsAlwaysLabeled() {
        #expect(
            WatchDataStatus.label(for: .bundledPreview, isRefreshing: true, now: now)
                == "Sample data · Updating…"
        )
        #expect(
            WatchDataStatus.label(for: .bundledPreview, isRefreshing: false, now: now)
                == "Sample data · Not a live forecast"
        )
    }

    @Test("Cached data shows its age, and reports a failure only once the refresh ends")
    func cachedShowsAge() {
        let source = ForecastSource.cached(now.addingTimeInterval(-7200))
        #expect(WatchDataStatus.label(for: source, isRefreshing: true, now: now) == "Cached 2 h ago · Updating…")
        #expect(
            WatchDataStatus.label(for: source, isRefreshing: false, now: now)
                == "Couldn't refresh · Cached 2 h ago"
        )
    }

    @Test("A cache date ahead of the clock does not produce a negative age")
    func futureCacheDate() {
        let source = ForecastSource.cached(now.addingTimeInterval(600))
        #expect(WatchDataStatus.label(for: source, isRefreshing: true, now: now) == "Cached 1 min ago · Updating…")
    }

    @Test("Dashboard source")
    func dashboardSource() {
        #expect(WatchDataStatus.dashboardSource(hasDashboard: false, isSample: true, cachedAt: now) == nil)
        #expect(WatchDataStatus.dashboardSource(hasDashboard: true, isSample: false, cachedAt: nil) == .live)
        #expect(WatchDataStatus.dashboardSource(hasDashboard: true, isSample: false, cachedAt: now) == .cached(now))
        #expect(WatchDataStatus.dashboardSource(hasDashboard: true, isSample: true, cachedAt: nil) == .bundledPreview)
        #expect(WatchDataStatus.dashboardSource(hasDashboard: true, isSample: true, cachedAt: now) == .bundledPreview)
    }
}

@Suite("Watch detail load")
struct WatchDetailLoadTests {
    @Test("Before the first load, the screen is loading rather than failed")
    func initialState() {
        let load = WatchDetailLoad()
        #expect(!load.isRefreshing("alta"))
        #expect(!load.hasFinished("alta"))
    }

    @Test("A load refreshes, then finishes, for its own resort only")
    func beginThenEnd() {
        var load = WatchDetailLoad()
        let attempt = load.begin("alta")
        #expect(load.isRefreshing("alta"))
        #expect(!load.isRefreshing("vail"))

        load.end(attempt, cancelled: false)
        #expect(!load.isRefreshing("alta"))
        #expect(load.hasFinished("alta"))
        #expect(!load.hasFinished("vail"))
    }

    @Test("A cancelled load is not a failure")
    func cancelledLoad() {
        var load = WatchDetailLoad()
        let attempt = load.begin("alta")
        load.end(attempt, cancelled: true)
        #expect(!load.isRefreshing("alta"))
        #expect(!load.hasFinished("alta"))
    }

    @Test("Retry returns to loading, then finishes again")
    func retry() {
        var load = WatchDetailLoad()
        let first = load.begin("alta")
        load.end(first, cancelled: false)

        let second = load.begin("alta")
        #expect(load.isRefreshing("alta"))
        #expect(!load.hasFinished("alta"))

        load.end(second, cancelled: false)
        #expect(load.hasFinished("alta"))
    }

    @Test("A late end from a superseded load of the same resort is ignored", arguments: [true, false])
    func supersededSameResort(cancelled: Bool) {
        var load = WatchDetailLoad()
        let first = load.begin("alta")
        let second = load.begin("alta")

        load.end(first, cancelled: cancelled)
        #expect(load.isRefreshing("alta"))
        #expect(!load.hasFinished("alta"))

        load.end(second, cancelled: false)
        #expect(!load.isRefreshing("alta"))
        #expect(load.hasFinished("alta"))
    }

    @Test("A late end for the previous resort does not finish the current one")
    func supersededOtherResort() {
        var load = WatchDetailLoad()
        let alta = load.begin("alta")
        let vail = load.begin("vail")

        load.end(alta, cancelled: false)
        #expect(load.isRefreshing("vail"))
        #expect(!load.hasFinished("alta"))

        load.end(vail, cancelled: false)
        #expect(load.hasFinished("vail"))
    }
}

@Suite("Watch resort storm summary")
struct WatchResortStormSummaryTests {
    @Test("Formats briefing units, powder score, and weather alert severity")
    func stormSummaryFormatsUnitsAndAlerts() throws {
        let forecast = try CirqueFixtures.loadAltaForecast()
        let severe = WeatherAlert(
            id: "nws-1",
            event: "Winter Storm Warning",
            severity: .severe,
            headline: "Heavy snow above 2,400 m",
            description: "18 to 30 inches expected.",
            startsAt: "2026-12-10T05:00:00Z",
            expiresAt: "2026-12-11T12:00:00Z",
            source: "NWS"
        )
        let moderate = WeatherAlert(
            id: "nws-2",
            event: "Wind Advisory",
            severity: .moderate,
            headline: "Gusty ridge winds",
            description: "Gusts up to 50 mph.",
            startsAt: "2026-12-10T05:00:00Z",
            expiresAt: "2026-12-11T12:00:00Z",
            source: "NWS"
        )

        let summary = WatchResortStormSummary(
            forecast: forecast,
            band: .summit,
            activeAlerts: [severe],
            unitSystem: .imperial
        )
        #expect(summary.powderScoreText.hasSuffix(" / 10"))
        #expect(!summary.snowQualityText.isEmpty)
        #expect(summary.hasSevereAlert)
        #expect(summary.activeAlerts.count == 1)
        #expect(summary.formattedHeadline == CirqueUnits.formatText(forecast.briefing.headline, unit: .imperial))

        let moderateSummary = WatchResortStormSummary(
            forecast: forecast,
            band: .mid,
            activeAlerts: [moderate],
            unitSystem: .metric
        )
        #expect(!moderateSummary.hasSevereAlert)
        #expect(moderateSummary.formattedHeadline == forecast.briefing.headline)
        #expect(moderateSummary.modelAgreementPct == Int(forecast.briefing.modelAgreementPct.rounded()))
        #expect(moderateSummary.stormWaves == StormWaveAnalyzer.detectWaves(in: forecast.bands.mid.hourly))
    }
}
