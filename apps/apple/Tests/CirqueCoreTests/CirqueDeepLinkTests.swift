import CirqueCore
import Foundation
import Testing

@Suite("Cirque deep links")
struct CirqueDeepLinkTests {
    @Test("Every catalog resort round trips through its link")
    func roundTrip() throws {
        for resort in try CirqueFixtures.loadResorts() {
            let link = CirqueDeepLink.resort(slug: resort.slug)
            let url = try #require(link.url)
            #expect(CirqueDeepLink(url: url) == link)
        }
    }

    @Test("Accepts harmless variations", arguments: [
        "CIRQUE://RESORT/alta", "cirque://resort/alta/", "cirque://resort/alta?utm=x#top"
    ])
    func accepts(raw: String) throws {
        #expect(CirqueDeepLink(url: try #require(URL(string: raw))) == .resort(slug: "alta"))
    }

    @Test("Rejects anything that is not one plain resort slug", arguments: [
        "https://resort/alta",
        "cirque://alta",
        "cirque:resort/alta",
        "cirque://resort",
        "cirque://resort/",
        "cirque://settings/alta",
        "cirque://resort/alta/extra",
        "cirque://resort/../alta",
        "cirque://resort/%2e%2e%2fv1%2fdashboard",
        "cirque://resort/alta%2Fforecast",
        "cirque://resort/alta%00",
        "cirque://resort/alta%0A",
        "cirque://resort/Alta",
        "cirque://resort/%D0%B0lta"
    ])
    func rejects(raw: String) throws {
        #expect(CirqueDeepLink(url: try #require(URL(string: raw))) == nil)
    }

    @Test("A slug that would not parse back has no URL", arguments: ["", "Alta", "a/b", "a b", "../x", "älta", "a?b"])
    func invalidSlugHasNoURL(slug: String) {
        #expect(CirqueDeepLink.resort(slug: slug).url == nil)
    }
}
