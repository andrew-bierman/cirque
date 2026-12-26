import CirqueCore
import Foundation
import Testing

@Suite("tvOS dashboard model")
struct TVDashboardModelTests {
    private let english = Locale(identifier: "en_US")
    private let now = Date(timeIntervalSince1970: 1_800_000_000)

    private func resort(
        _ slug: String, name: String? = nil, region: String = "Utah Wasatch", country: String = "US"
    ) -> Resort {
        func band(_ key: ElevationBandKey) -> ElevationBand {
            ElevationBand(key: key, label: key.title, elevationM: 3000, elevationFt: 9843)
        }
        return Resort(
            slug: slug, name: name ?? slug, region: region, country: country, timezone: "America/Denver",
            latitude: 40, longitude: -111, primaryAspect: "N",
            bands: ResortBands(base: band(.base), mid: band(.mid), summit: band(.summit)), stations: []
        )
    }

    private func row(_ slug: String, snow7d: Double, score: Double = 5) -> CompareResortItem {
        let range = SnowRange(p10Cm: snow7d / 2, p50Cm: snow7d, p90Cm: snow7d * 2)
        return CompareResortItem(
            slug: slug, name: "Row \(slug)", region: "Hokkaido", country: "JP", midElevationM: 1000,
            snow24h: range, snow48h: range, snow7d: range, avgSlr24h: 12, snowQuality: .dryPowder,
            powderScore: score, confidencePct: 80, currentTempC: -5, windHoldRisk: .low
        )
    }

    private func dashboard(_ leaders: [CompareResortItem], generatedAt: String = "not a date") -> DashboardResponse {
        DashboardResponse(
            generatedAt: generatedAt, engineVersion: "1.5.40", mlModelVersion: "test", leaders: leaders,
            totalResortsTracked: 40, activeStormCount: 1, maxSnow7dCm: 10, topResortSlug: nil, summaryHeadline: "Live"
        )
    }

    private func model(
        resorts: [Resort] = [], favorites: Set<String> = [], dashboard: DashboardResponse? = nil,
        cachedAt: Date? = nil, compare: [CompareResortItem] = [], bundled: Set<CompareResortItem> = []
    ) -> TVDashboardModel {
        TVDashboardModel(
            resorts: resorts, favoriteSlugs: favorites, dashboard: dashboard, dashboardCachedAt: cachedAt,
            compareItems: compare, bundledItems: bundled
        )
    }

    // MARK: Sections

    @Test("Every resort appears exactly once, however many there are")
    func allResortsPresentOnce() {
        let resorts = (0..<60).map { resort("r\($0)", region: "Region \($0 % 7)") }
        let slugs = model(resorts: resorts + [resorts[3]]).regions.flatMap(\.entries).map(\.slug)

        #expect(slugs.count == 60)
        #expect(Set(slugs) == Set(resorts.map(\.slug)))
    }

    @Test("Regions and their resorts are alphabetical, and a shared region name splits by country")
    func regionOrdering() {
        let regions = model(resorts: [
            resort("z", name: "Zeta", region: "Southern Alps", country: "NZ"),
            resort("b", name: "Beta", region: "Andes", country: "CL"),
            resort("a", name: "alpha", region: "Andes", country: "CL"),
            resort("c", name: "Gamma", region: "Andes", country: "AR")
        ]).regions

        #expect(regions.map(\.region) == ["Andes", "Andes", "Southern Alps"])
        #expect(regions.map(\.country) == ["AR", "CL", "NZ"])
        #expect(regions[1].entries.map(\.slug) == ["a", "b"])
        #expect(Set(regions.map(\.id)).count == 3)
    }

    @Test("A favorite missing from the catalog shows if a forecast names it and is skipped otherwise")
    func favoritesMissingFromCatalog() {
        let model = model(
            resorts: [resort("alta", name: "Alta")], favorites: ["alta", "niseko", "gone"],
            dashboard: dashboard([row("niseko", snow7d: 40)])
        )

        #expect(model.favorites.map(\.slug) == ["alta", "niseko"])
        #expect(model.favorites.map(\.name) == ["Alta", "Row niseko"])
        #expect(model.favorites[0].forecast == nil)
        #expect(model.favorites[1].forecast?.snow7d.p50Cm == 40)
    }

    // MARK: Leaders and provenance

    @Test("Server order is kept, without duplicates, up to the leader limit")
    func serverLeaders() {
        let rows = (0..<20).map { row("r\($0)", snow7d: Double($0)) }
        let leaders = model(dashboard: dashboard([rows[0]] + rows)).leaders

        #expect(leaders.map(\.slug) == rows.prefix(TVDashboardModel.leaderCount).map(\.slug))
    }

    @Test("Without server leaders, rows rank by 7-day snow, then powder score, then slug")
    func fallbackLeaders() {
        let rows = [
            row("low", snow7d: 5, score: 9), row("tie-b", snow7d: 20, score: 6),
            row("tie-a", snow7d: 20, score: 6), row("best-score", snow7d: 20, score: 8), row("top", snow7d: 30)
        ]

        let expected = ["top", "best-score", "tie-a", "tie-b", "low"]
        #expect(model(dashboard: dashboard([]), compare: rows).leaders.map(\.slug) == expected)
        #expect(model(compare: rows).leaders.map(\.slug) == expected)
    }

    @Test("Sample rows never fill gaps in live data")
    func samplesNeverMixWithLive() {
        let sample = row("alta", snow7d: 99)
        let sampleDashboard = CirqueFixtures.sampleDashboard(from: [sample])
        let resorts = [resort("alta")]

        let liveDashboard = model(
            resorts: resorts, favorites: ["alta"], dashboard: dashboard([]), compare: [sample], bundled: [sample]
        )
        #expect(liveDashboard.leaders.isEmpty)
        #expect(liveDashboard.favorites.map(\.forecast) == [nil])

        let liveCompare = model(
            resorts: resorts, dashboard: sampleDashboard, compare: [row("niseko", snow7d: 1)], bundled: [sample]
        )
        #expect(liveCompare.leaders.map(\.slug) == ["niseko"])
        #expect(liveCompare.summary == nil)
        #expect(liveCompare.source == .live(generatedAt: nil))
    }

    @Test("A store that has fetched nothing is a bundled preview")
    @MainActor
    func freshStoreIsBundled() throws {
        let suite = "cirque-tv-\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let store = ResortStore(defaults: defaults)
        let model = TVDashboardModel(store: store)

        #expect(model.source == .bundled)
        #expect(model.regions.flatMap(\.entries).count == store.resorts.count)
        #expect(model.status(isLoading: true, isOffline: false).text.contains("sample data"))

        let alta = TVDashboardModel.forecastStatus(store: store, slug: "alta", isLoading: false)
        #expect(alta?.text == "Couldn't refresh · Sample data")
        #expect(TVDashboardModel.forecastStatus(store: store, slug: "snowbird", isLoading: false) == nil)
    }

    // MARK: Status

    @Test("Status names live, cached, bundled and missing data")
    @MainActor
    func statusText() {
        let generated = now.addingTimeInterval(-300).formatted(.iso8601)
        let live = model(dashboard: dashboard([], generatedAt: generated))
        #expect(live.status(isLoading: false, isOffline: false, now: now).text == "Updated 5 min ago")
        #expect(live.status(isLoading: false, isOffline: true, now: now).text == "Offline · Updated 5 min ago")
        #expect(live.status(isLoading: true, isOffline: false, now: now).text == "Refreshing…")
        #expect(model(dashboard: dashboard([])).status(isLoading: false, isOffline: false, now: now).text == "Live forecasts")

        let cached = model(dashboard: dashboard([]), cachedAt: now.addingTimeInterval(-7200))
        #expect(cached.status(isLoading: false, isOffline: true, now: now).text == "Offline · Cached 2 h ago")
        #expect(cached.status(isLoading: false, isOffline: false, now: now).text == "Couldn't refresh · Cached 2 h ago")

        let bundled = model(dashboard: CirqueFixtures.sampleDashboard(from: []))
        #expect(bundled.status(isLoading: false, isOffline: true, now: now).text == "Offline · Sample data")

        let empty = model()
        #expect(empty.isEmpty)
        #expect(empty.status(isLoading: false, isOffline: true, now: now).text == "Offline · No saved forecasts")
    }

    @Test("Live data refreshes when old; anything else retries after a minute")
    func refreshPolicy() {
        let live = model(dashboard: dashboard([]))
        let minuteAgo = now.addingTimeInterval(-TVDashboardModel.retryInterval)
        let old = now.addingTimeInterval(-TVDashboardModel.refreshInterval)

        #expect(live.needsRefresh(lastAttempt: nil, isOffline: false, now: now))
        #expect(!live.needsRefresh(lastAttempt: minuteAgo, isOffline: false, now: now))
        #expect(live.needsRefresh(lastAttempt: old, isOffline: false, now: now))
        #expect(live.needsRefresh(lastAttempt: minuteAgo, isOffline: true, now: now))
        #expect(!live.needsRefresh(lastAttempt: now, isOffline: true, now: now))
        let cached = model(dashboard: dashboard([]), cachedAt: old)
        #expect(cached.needsRefresh(lastAttempt: minuteAgo, isOffline: false, now: now))
    }

    // MARK: Search

    @Test("Search matches name, region and country, ignoring case, accents and word order", arguments: [
        ("  ", ["are", "ischgl", "niseko", "val"]),
        ("ARE", ["are"]),
        ("isere val", ["val"]),
        ("hokkaido", ["niseko"]),
        ("japan", ["niseko"]),
        ("jp", ["niseko"]),
        ("alps france", ["val"]),
        ("niseko france", []),
        ("atlantis", [])
    ])
    func search(query: String, expected: [String]) {
        let model = model(resorts: [
            resort("val", name: "Val d'Isère", region: "French Alps", country: "FR"),
            resort("niseko", name: "Niseko United", region: "Hokkaido", country: "JP"),
            resort("are", name: "Åre", region: "Scandinavian Mountains", country: "SE"),
            resort("ischgl", name: "Ischgl", region: "Austrian Alps", country: "AT")
        ])
        #expect(model.search(query, locale: english).map(\.slug) == expected)
    }

    // MARK: Days and speech

    @Test("A card read aloud says when its forecast is old")
    func spokenAge() throws {
        let data = try JSONEncoder().encode(row("alta", snow7d: 10))
        var object = try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
        object["generatedAt"] = now.addingTimeInterval(-5 * 3600).formatted(.iso8601)
        object["stale"] = true
        let old = try JSONDecoder().decode(
            CompareResortItem.self, from: JSONSerialization.data(withJSONObject: object)
        )
        let entry = try #require(model(dashboard: dashboard([old])).leaders.first)
        #expect(TVDashboardModel.spokenLabel(for: entry, unit: .metric, now: now).hasSuffix(". 5 h old"))
    }

    @Test("A forecast date keeps its own weekday", arguments: [
        ("2026-12-10", "Thursday, Dec 10"),
        ("2027-01-01", "Friday, Jan 1"),
        ("2028-02-29", "Tuesday, Feb 29")
    ])
    func dayLabels(date: String, expected: String) {
        #expect(TVDashboardModel.dayLabel(date, locale: english) == expected)
    }

    @Test("Text that is not a calendar date is left alone", arguments: ["", "Thu", "2026-02-30", "2026-12"])
    func invalidDays(text: String) {
        #expect(TVDashboardModel.dayLabel(text, locale: english) == text)
    }

    @Test("Snow is spoken with whole unit names")
    func spokenSnow() {
        #expect(TVDashboardModel.spokenSnow(2.54, unit: .imperial) == "1 inch")
        #expect(TVDashboardModel.spokenSnow(14.5, unit: .metric, decimals: 1) == "14.5 centimeters")
        let range = SnowRange(p10Cm: 12.7, p50Cm: 20, p90Cm: 25.4)
        #expect(TVDashboardModel.spokenSnowRange(range, unit: .imperial) == "5 to 10 inches")
        #expect(TVDashboardModel.spokenSnowRange(SnowRange(p10Cm: 0, p50Cm: 0, p90Cm: 0), unit: .metric) == "0 centimeters")
    }
}
