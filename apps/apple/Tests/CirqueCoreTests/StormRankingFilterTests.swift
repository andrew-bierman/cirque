import CirqueCore
import Foundation
import Testing

@Suite("Storm ranking filter and saved resort index")
struct StormRankingFilterTests {
    private func makeItem(
        slug: String,
        name: String,
        region: String,
        country: String,
        snow24h: Double = 10,
        snow48h: Double = 20,
        snow7d: Double = 40,
        score: Double = 7.5
    ) -> CompareResortItem {
        CompareResortItem(
            slug: slug,
            name: name,
            region: region,
            country: country,
            midElevationM: 2800,
            snow24h: SnowRange(p10Cm: snow24h * 0.7, p50Cm: snow24h, p90Cm: snow24h * 1.3),
            snow48h: SnowRange(p10Cm: snow48h * 0.7, p50Cm: snow48h, p90Cm: snow48h * 1.3),
            snow7d: SnowRange(p10Cm: snow7d * 0.7, p50Cm: snow7d, p90Cm: snow7d * 1.3),
            avgSlr24h: 13.0,
            snowQuality: .dryPowder,
            powderScore: score,
            confidencePct: 82,
            currentTempC: -7.0,
            windHoldRisk: .low
        )
    }

    @Test("Region categories filter accurately across global ski regions and saved favorites")
    func regionCategories() {
        let items = [
            makeItem(slug: "alta", name: "Alta Ski Area", region: "Utah Wasatch", country: "US", snow7d: 55),
            makeItem(slug: "chamonix", name: "Chamonix", region: "French Alps", country: "FR", snow7d: 45),
            makeItem(slug: "niseko", name: "Niseko United", region: "Hokkaido", country: "JP", snow7d: 70),
            makeItem(slug: "are-sweden", name: "Åre", region: "Jämtland", country: "SE", snow7d: 30),
            makeItem(slug: "portillo", name: "Portillo", region: "Andes", country: "CL", snow7d: 25)
        ]
        let favorites: Set<String> = ["alta", "portillo"]

        #expect(StormRankingFilter.filterAndSort(items: items, region: .northAmerica, sort: .snow7d, favorites: favorites).map(\.slug) == ["alta"])
        #expect(StormRankingFilter.filterAndSort(items: items, region: .europe, sort: .snow7d, favorites: favorites).map(\.slug) == ["chamonix", "are-sweden"])
        #expect(StormRankingFilter.filterAndSort(items: items, region: .japan, sort: .snow7d, favorites: favorites).map(\.slug) == ["niseko"])
        #expect(StormRankingFilter.filterAndSort(items: items, region: .southernHemisphere, sort: .snow7d, favorites: favorites).map(\.slug) == ["portillo"])
        #expect(StormRankingFilter.filterAndSort(items: items, region: .saved, sort: .snow7d, favorites: favorites).map(\.slug) == ["alta", "portillo"])
    }

    @Test("Search query matches names, regions, and diacritics case-insensitively")
    func diacriticInsensitiveQuery() {
        let items = [
            makeItem(slug: "are-sweden", name: "Åre", region: "Jämtland", country: "SE"),
            makeItem(slug: "snowbird", name: "Snowbird", region: "Utah Wasatch", country: "US"),
            makeItem(slug: "niseko", name: "Niseko United", region: "Hokkaido", country: "JP")
        ]

        #expect(StormRankingFilter.filterAndSort(items: items, region: .all, sort: .snow7d, query: "are", favorites: []).map(\.slug) == ["are-sweden"])
        #expect(StormRankingFilter.filterAndSort(items: items, region: .all, sort: .snow7d, query: "jamtland", favorites: []).map(\.slug) == ["are-sweden"])
        #expect(StormRankingFilter.filterAndSort(items: items, region: .all, sort: .snow7d, query: "  HOKKAIDO ", favorites: []).map(\.slug) == ["niseko"])
        #expect(StormRankingFilter.filterAndSort(items: items, region: .all, sort: .snow7d, query: "utah", favorites: []).map(\.slug) == ["snowbird"])
        #expect(StormRankingFilter.filterAndSort(items: items, region: .all, sort: .snow7d, query: "missing", favorites: []).isEmpty)
    }

    @Test("Sorting supports all four metrics with deterministic tie-breaking")
    func sortOrdersAndTieBreaking() {
        let a = makeItem(slug: "alpha", name: "Alpha", region: "Utah", country: "US", snow24h: 20, snow48h: 25, snow7d: 30, score: 8.0)
        let b = makeItem(slug: "beta", name: "Beta", region: "Utah", country: "US", snow24h: 10, snow48h: 40, snow7d: 30, score: 9.2)
        let c = makeItem(slug: "gamma", name: "Gamma", region: "Utah", country: "US", snow24h: 20, snow48h: 20, snow7d: 60, score: 8.0)

        #expect(StormRankingFilter.filterAndSort(items: [b, c, a], region: .all, sort: .snow24h, favorites: []).map(\.slug) == ["alpha", "gamma", "beta"])
        #expect(StormRankingFilter.filterAndSort(items: [a, b, c], region: .all, sort: .snow48h, favorites: []).map(\.slug) == ["beta", "alpha", "gamma"])
        #expect(StormRankingFilter.filterAndSort(items: [a, b, c], region: .all, sort: .snow7d, favorites: []).map(\.slug) == ["gamma", "beta", "alpha"])
        #expect(StormRankingFilter.filterAndSort(items: [a, b, c], region: .all, sort: .powderScore, favorites: []).map(\.slug) == ["beta", "alpha", "gamma"])
    }

    @Test("Saved compare items prefer dashboard leaders and sort by 7-day snow descending")
    func savedItemsPreferLeaders() {
        let compareAlta = makeItem(slug: "alta", name: "Alta", region: "Utah", country: "US", snow7d: 25)
        let leaderAlta = makeItem(slug: "alta", name: "Alta", region: "Utah", country: "US", snow7d: 52)
        let compareNiseko = makeItem(slug: "niseko", name: "Niseko", region: "Hokkaido", country: "JP", snow7d: 64)
        let other = makeItem(slug: "vail", name: "Vail", region: "Colorado", country: "US", snow7d: 90)

        let saved = StormRankingFilter.savedCompareItems(
            dashboardLeaders: [leaderAlta, other],
            compareItems: [compareAlta, compareNiseko],
            favoriteSlugs: ["alta", "niseko"]
        )
        #expect(saved.map(\.slug) == ["niseko", "alta"])
        #expect(saved.map(\.snow7d.p50Cm) == [64, 52])
    }

    @Test("Unavailable resorts obey the active region and search filters")
    func unavailableFiltering() throws {
        let resorts = try CirqueFixtures.loadResorts()
        let japan = StormRankingFilter.filterUnavailable(
            resorts: resorts,
            region: .japan,
            query: "niseko",
            favorites: []
        )
        #expect(japan.map(\.slug) == ["niseko"])
    }
}
