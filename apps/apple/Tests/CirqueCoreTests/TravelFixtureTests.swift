import CirqueCore
import Foundation
import Testing

@Suite("Bundled travel fixtures & agency link safety")
struct TravelFixtureTests {
    private func loadCorridor(_ name: String) throws -> TravelCorridorResponse {
        let data = try CirqueFixtures.loadData(named: name)
        return try JSONDecoder().decode(TravelCorridorResponse.self, from: data)
    }

    private func response(road: String, closure: String, alerts: String, traction: String) -> TravelCorridorResponse {
        TravelCorridorResponse(
            corridor: TravelCorridorInfo(id: "test-corridor", name: "Test Corridor", provider: "test", roadway: "T-1"),
            checkedAt: "2026-12-15T12:00:00Z",
            road: TravelCorridorRoad(status: .unknown, observations: [], source: TravelCorridorSource(url: road)),
            traction: TravelCorridorTraction(status: .unknown, source: TravelCorridorSource(url: traction)),
            closure: TravelCorridorClosure(status: .unknown, events: [], source: TravelCorridorSource(url: closure)),
            alerts: TravelCorridorAlerts(status: .unknown, items: [], source: TravelCorridorSource(url: alerts))
        )
    }

    @Test("Decodes bundled travel-corridor-donner.json (Caltrans chain-control checkpoints only)")
    func decodesDonnerFixture() throws {
        let donner = try loadCorridor("travel-corridor-donner")

        #expect(donner.corridor.id == "donner-pass-i80")
        #expect(donner.corridor.provider == "caltrans")
        #expect(donner.corridor.roadway == "I-80")
        #expect(donner.checkedAt == "2026-12-19T15:30:00.000Z")

        #expect(donner.road.status == .unknown)
        #expect(donner.road.observations.isEmpty)
        #expect(donner.road.reason == "not_covered_by_chain_control_feed")
        #expect(donner.road.source.updatedAt == nil)

        #expect(donner.traction.status == .required)
        #expect(donner.traction.scope == .sampledCheckpointsOnly)
        #expect(donner.traction.publishedOrder == nil)
        #expect(donner.traction.reason == nil)
        #expect(donner.traction.checkpoints?.count == 1)
        let checkpoint = try #require(donner.traction.checkpoints?.first)
        #expect(checkpoint.id == "3-PLA-80-69.22-E-190")
        #expect(checkpoint.name == "Kingvale")
        #expect(checkpoint.direction == "East")
        #expect(checkpoint.milepost == 170.57)
        #expect(checkpoint.code == "R-2")
        #expect(checkpoint.statusChangedAt == "2026-12-19T14:10:00.000Z")
        #expect(checkpoint.fresh == true)

        #expect(donner.closure.status == .unknown)
        #expect(donner.closure.events.isEmpty)
        #expect(donner.alerts.status == .unknown)
        #expect(donner.alerts.items.isEmpty)

        // Traction alone is verified data; its timestamp is the only agency timestamp present.
        #expect(TravelVisibility.hasVerifiedTravelData(donner) == true)
        #expect(TravelVisibility.latestUpdatedTimestamp(in: donner) == "2026-12-19T15:28:00.000Z")
        #expect(TravelVisibility.agencyURL(in: donner)?.absoluteString == "https://quickmap.dot.ca.gov/")
        #expect(TravelVisibility.corridorId(forResort: "palisades-tahoe") == donner.corridor.id)
    }

    @Test("Decodes bundled travel-corridor-lcc.json (UDOT road observations and alerts)")
    func decodesLittleCottonwoodFixture() throws {
        let lcc = try loadCorridor("travel-corridor-lcc")

        #expect(lcc.corridor.id == "little-cottonwood-canyon")
        #expect(lcc.corridor.name == "Little Cottonwood Canyon")
        #expect(lcc.corridor.provider == "udot")
        #expect(lcc.corridor.roadway == "SR-210")

        #expect(lcc.road.status == .reported)
        #expect(lcc.road.reason == nil)
        #expect(lcc.road.observations.count == 1)
        let observation = try #require(lcc.road.observations.first)
        #expect(observation.segment == "SR-210 Up Canyon")
        #expect(observation.condition == "18 min (free flow 14 min)")
        #expect(observation.weather == nil)
        #expect(observation.restriction == nil)
        #expect(observation.updatedAt == "2026-12-19T15:15:00.000Z")

        #expect(lcc.traction.status == .unknown)
        #expect(lcc.traction.publishedOrder == nil)
        #expect(lcc.traction.scope == nil)
        #expect(lcc.traction.checkpoints == nil)
        #expect(lcc.traction.reason == "no_active_traction_order_reported")

        #expect(lcc.closure.status == .unknown)
        #expect(lcc.closure.reason == "no_active_closure_reported")

        #expect(lcc.alerts.status == .reported)
        #expect(lcc.alerts.items.count == 1)
        #expect(lcc.alerts.items.first?.id == 1)
        #expect(lcc.alerts.items.first?.updatedAt == "2026-12-19T15:00:00.000Z")
        #expect(lcc.alerts.source.url == "https://api.weather.gov/alerts/active?zone=UTZ111")

        #expect(TravelVisibility.hasVerifiedTravelData(lcc) == true)
        #expect(TravelVisibility.latestUpdatedTimestamp(in: lcc) == "2026-12-19T15:15:00.000Z")
        #expect(
            TravelVisibility.agencyURL(in: lcc)?.absoluteString
                == "https://cottonwoodcanyons.udot.utah.gov/road-information/"
        )
        #expect(TravelVisibility.corridorId(forResort: "alta") == lcc.corridor.id)
    }

    @Test("agencyURL rejects every non-web scheme")
    func agencyURLRejectsNonWebSchemes() {
        let hostile = response(
            road: "javascript:alert(1)",
            closure: "tel:+18005551212",
            alerts: "cirque://forecast/alta",
            traction: "file:///etc/passwd"
        )
        #expect(TravelVisibility.agencyURL(in: hostile) == nil)

        let lookalikes = response(
            road: "httpsx://example.org/road",
            closure: "ftp://example.org/closures",
            alerts: "data:text/html,hello",
            traction: "mailto:roads@example.org"
        )
        #expect(TravelVisibility.agencyURL(in: lookalikes) == nil)
    }

    @Test("agencyURL skips rejected candidates and returns the next web link in section order")
    func agencyURLFallsThroughToNextValidCandidate() {
        let closureWins = response(
            road: "javascript:alert(1)",
            closure: "https://example.org/closures",
            alerts: "https://example.org/alerts",
            traction: "https://example.org/traction"
        )
        #expect(TravelVisibility.agencyURL(in: closureWins)?.absoluteString == "https://example.org/closures")

        let tractionWins = response(
            road: "",
            closure: "example.org/closures",
            alerts: "//example.org/alerts",
            traction: "http://example.org/traction"
        )
        #expect(TravelVisibility.agencyURL(in: tractionWins)?.absoluteString == "http://example.org/traction")

        let roadWins = response(
            road: "https://example.org/road",
            closure: "https://example.org/closures",
            alerts: "https://example.org/alerts",
            traction: "https://example.org/traction"
        )
        #expect(TravelVisibility.agencyURL(in: roadWins)?.absoluteString == "https://example.org/road")
    }

    @Test("agencyURL accepts http and https in any letter case")
    func agencyURLSchemeIsCaseInsensitive() {
        let upper = response(
            road: "HTTPS://example.org/road",
            closure: "tel:1",
            alerts: "tel:1",
            traction: "tel:1"
        )
        #expect(TravelVisibility.agencyURL(in: upper)?.absoluteString == "HTTPS://example.org/road")

        let mixed = response(
            road: "tel:1",
            closure: "Http://example.org/closures",
            alerts: "tel:1",
            traction: "tel:1"
        )
        #expect(TravelVisibility.agencyURL(in: mixed)?.absoluteString == "Http://example.org/closures")
    }
}
