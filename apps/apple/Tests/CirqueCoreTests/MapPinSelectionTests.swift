import CirqueCore
import Testing

@Suite("Map pin selection")
struct MapPinSelectionTests {
    private let candidates = [
        MapPinCandidate(slug: "alta", snowCm: 30),
        MapPinCandidate(slug: "snowbird", snowCm: 28),
        MapPinCandidate(slug: "no-data", snowCm: nil),
        MapPinCandidate(slug: "other-no-data", snowCm: nil),
    ]

    @Test("Resorts without snow data produce no pin")
    func hidesResortsWithoutData() {
        let slugs = MapPinSelection.visibleSlugs(candidates: candidates, selectedSlug: nil)
        #expect(slugs == ["alta", "snowbird"])
    }

    @Test("Selected resort is kept even without snow data")
    func keepsSelectedWithoutData() {
        let slugs = MapPinSelection.visibleSlugs(candidates: candidates, selectedSlug: "no-data")
        #expect(slugs == ["alta", "snowbird", "no-data"])
    }

    @Test("Selected resort with data appears once")
    func selectedWithDataNotDuplicated() {
        let slugs = MapPinSelection.visibleSlugs(candidates: candidates, selectedSlug: "alta")
        #expect(slugs == ["alta", "snowbird"])
    }

    @Test("Unknown selected slug adds nothing")
    func unknownSelected() {
        let slugs = MapPinSelection.visibleSlugs(candidates: candidates, selectedSlug: "nope")
        #expect(slugs == ["alta", "snowbird"])
    }

    @Test("Pins go compact when zoomed out, full when zoomed in")
    func compactThreshold() {
        #expect(MapPinSelection.usesCompactPins(latitudeDelta: 26))
        #expect(MapPinSelection.usesCompactPins(latitudeDelta: 1.5))
        #expect(!MapPinSelection.usesCompactPins(latitudeDelta: 0.18))
    }

    @Test("Unavailable when only the selected resort could be shown")
    func unavailableWhenNoData() {
        let none = [MapPinCandidate(slug: "alta", snowCm: nil), MapPinCandidate(slug: "snowbird", snowCm: nil)]
        #expect(MapPinSelection.isSnowDataUnavailable(candidates: none, selectedSlug: "alta"))
        #expect(MapPinSelection.isSnowDataUnavailable(candidates: [], selectedSlug: nil))
    }

    @Test("Selected resort's own data does not count as available")
    func selectedOnlyDataIsUnavailable() {
        let only = [MapPinCandidate(slug: "alta", snowCm: 30), MapPinCandidate(slug: "snowbird", snowCm: nil)]
        #expect(MapPinSelection.isSnowDataUnavailable(candidates: only, selectedSlug: "alta"))
    }

    @Test("Available once any other resort has data")
    func availableWithOtherData() {
        #expect(!MapPinSelection.isSnowDataUnavailable(candidates: candidates, selectedSlug: "alta"))
        #expect(!MapPinSelection.isSnowDataUnavailable(candidates: candidates, selectedSlug: nil))
    }

    @Test("Top storm slugs rank positive finite snowfall descending with deterministic tie-breaking")
    func topStormSlugsRanking() {
        let mixed = [
            MapPinCandidate(slug: "zero", snowCm: 0),
            MapPinCandidate(slug: "nil-resort", snowCm: nil),
            MapPinCandidate(slug: "nan-resort", snowCm: .nan),
            MapPinCandidate(slug: "tie-b", snowCm: 35),
            MapPinCandidate(slug: "tie-a", snowCm: 35),
            MapPinCandidate(slug: "deepest", snowCm: 52),
            MapPinCandidate(slug: "fourth", snowCm: 12)
        ]

        #expect(MapPinSelection.topStormSlugs(candidates: mixed, limit: 3) == ["deepest", "tie-a", "tie-b"])
        #expect(MapPinSelection.topStormSlugs(candidates: mixed, limit: 0).isEmpty)
        #expect(MapPinSelection.topStormSlugs(candidates: [MapPinCandidate(slug: "dry", snowCm: 0)]).isEmpty)
    }
}
