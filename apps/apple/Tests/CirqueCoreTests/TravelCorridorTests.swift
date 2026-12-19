import CirqueCore
import Foundation
import Testing

@Suite("TravelCorridor Contract & Fail-Closed Visibility Tests")
struct TravelCorridorTests {
    private let source = TravelCorridorSource(
        url: "https://cottonwoodcanyons.udot.utah.gov/",
        updatedAt: nil
    )

    private func baseUnknownResponse() -> TravelCorridorResponse {
        TravelCorridorResponse(
            corridor: TravelCorridorInfo(
                id: "little-cottonwood-canyon",
                name: "Little Cottonwood Canyon",
                provider: "udot",
                roadway: "SR-210"
            ),
            checkedAt: "2026-12-15T12:00:00Z",
            road: TravelCorridorRoad(
                status: .unknown,
                observations: [],
                source: source,
                reason: "no_qualified_keyless_feed"
            ),
            traction: TravelCorridorTraction(
                status: .unknown,
                publishedOrder: nil,
                source: source,
                reason: "no_qualified_keyless_feed"
            ),
            closure: TravelCorridorClosure(
                status: .unknown,
                events: [],
                source: source,
                reason: "no_qualified_keyless_feed"
            ),
            alerts: TravelCorridorAlerts(
                status: .unknown,
                items: [],
                source: source,
                reason: "no_qualified_keyless_feed"
            )
        )
    }

    @Test("Maps supported ski resorts to corridor IDs and returns nil for unsupported resorts")
    func mapsSupportedResorts() {
        #expect(TravelVisibility.corridorId(forResort: "alta") == "little-cottonwood-canyon")
        #expect(TravelVisibility.corridorId(forResort: "snowbird") == "little-cottonwood-canyon")
        #expect(TravelVisibility.corridorId(forResort: "brighton") == "big-cottonwood-canyon")
        #expect(TravelVisibility.corridorId(forResort: "solitude") == "big-cottonwood-canyon")
        #expect(TravelVisibility.corridorId(forResort: "palisades-tahoe") == "donner-pass-i80")
        #expect(TravelVisibility.corridorId(forResort: "stowe") == nil)
        #expect(TravelVisibility.corridorId(forResort: "whistler-blackcomb") == nil)
    }

    @Test("Hides unknown-only and empty reported feeds (fail-closed)")
    func hidesUnknownAndEmptyReported() {
        let unknown = baseUnknownResponse()
        #expect(TravelVisibility.hasVerifiedTravelData(unknown) == false)

        let emptyReported = TravelCorridorResponse(
            corridor: unknown.corridor,
            checkedAt: unknown.checkedAt,
            road: TravelCorridorRoad(status: .reported, observations: [], source: source),
            traction: unknown.traction,
            closure: unknown.closure,
            alerts: TravelCorridorAlerts(status: .reported, items: [], source: source)
        )
        #expect(TravelVisibility.hasVerifiedTravelData(emptyReported) == false)
    }

    @Test("Shows card when any section carries verified agency data")
    func showsCardWhenAnySectionVerified() {
        let base = baseUnknownResponse()

        let withRoad = TravelCorridorResponse(
            corridor: base.corridor,
            checkedAt: base.checkedAt,
            road: TravelCorridorRoad(
                status: .reported,
                observations: [
                    TravelCorridorObservation(
                        segment: "Up: SR-210",
                        condition: "Snow Packed",
                        weather: "Snowing",
                        restriction: "Traction Law",
                        updatedAt: "2026-12-15T11:55:00Z"
                    )
                ],
                source: TravelCorridorSource(
                    url: source.url,
                    updatedAt: "2026-12-15T11:55:00Z"
                )
            ),
            traction: base.traction,
            closure: base.closure,
            alerts: base.alerts
        )
        #expect(TravelVisibility.hasVerifiedTravelData(withRoad) == true)

        let withTraction = TravelCorridorResponse(
            corridor: base.corridor,
            checkedAt: base.checkedAt,
            road: base.road,
            traction: TravelCorridorTraction(status: .required, source: source),
            closure: base.closure,
            alerts: base.alerts
        )
        #expect(TravelVisibility.hasVerifiedTravelData(withTraction) == true)

        let withClosure = TravelCorridorResponse(
            corridor: base.corridor,
            checkedAt: base.checkedAt,
            road: base.road,
            traction: base.traction,
            closure: TravelCorridorClosure(status: .directional, events: [], source: source),
            alerts: base.alerts
        )
        #expect(TravelVisibility.hasVerifiedTravelData(withClosure) == true)

        let withAlerts = TravelCorridorResponse(
            corridor: base.corridor,
            checkedAt: base.checkedAt,
            road: base.road,
            traction: base.traction,
            closure: base.closure,
            alerts: TravelCorridorAlerts(
                status: .reported,
                items: [
                    TravelAlertItem(
                        id: 42,
                        message: "Intermittent avalanche control.",
                        updatedAt: "2026-12-15T11:50:00Z"
                    )
                ],
                source: source
            )
        )
        #expect(TravelVisibility.hasVerifiedTravelData(withAlerts) == true)
    }

    @Test("Decodes full directional UDOT travel corridor payload and agency updatedAt")
    func decodesDirectionalCorridorPayload() throws {
        let json = """
        {
          "corridor": {
            "id": "little-cottonwood-canyon",
            "name": "Little Cottonwood Canyon",
            "provider": "udot",
            "roadway": "SR-210"
          },
          "checkedAt": "2026-12-15T12:00:00Z",
          "road": {
            "status": "reported",
            "observations": [
              {
                "segment": "Up: SR-210",
                "condition": "Snow Packed",
                "weather": "Snowing",
                "restriction": "Traction Law",
                "updatedAt": "2026-12-15T11:55:00Z"
              },
              {
                "segment": "Down: SR-210",
                "condition": "Wet",
                "weather": null,
                "restriction": null,
                "updatedAt": "2026-12-15T11:54:00Z"
              }
            ],
            "source": {
              "url": "https://cottonwoodcanyons.udot.utah.gov/",
              "updatedAt": "2026-12-15T11:55:00Z"
            }
          },
          "traction": {
            "status": "required",
            "publishedOrder": {
              "devicesRequired": true,
              "type": "All Vehicles",
              "direction": "Both Directions"
            },
            "scope": "sampled_checkpoints_only",
            "checkpoints": [
              {
                "id": "3-PLA-80-69.22-E-190",
                "name": "Kingvale",
                "direction": "East",
                "milepost": 170.57,
                "code": "R2",
                "updatedAt": "2026-12-15T11:52:00Z",
                "statusChangedAt": "2026-12-15T10:00:00Z",
                "fresh": true
              }
            ],
            "source": {
              "url": "https://cottonwoodcanyons.udot.utah.gov/",
              "updatedAt": "2026-12-15T11:52:00Z"
            }
          },
          "closure": {
            "status": "directional",
            "events": [
              {
                "id": 101,
                "scope": "directional",
                "direction": "Up",
                "updatedAt": "2026-12-15T11:45:00Z"
              }
            ],
            "source": {
              "url": "https://cottonwoodcanyons.udot.utah.gov/",
              "updatedAt": "2026-12-15T11:45:00Z"
            }
          },
          "alerts": {
            "status": "reported",
            "items": [
              {
                "id": 7,
                "message": "Expect uphill delays due to traction checks.",
                "updatedAt": "2026-12-15T11:40:00Z"
              }
            ],
            "source": {
              "url": "https://cottonwoodcanyons.udot.utah.gov/",
              "updatedAt": "2026-12-15T11:40:00Z"
            }
          }
        }
        """

        let decoded = try JSONDecoder().decode(TravelCorridorResponse.self, from: Data(json.utf8))
        #expect(decoded.corridor.id == "little-cottonwood-canyon")
        #expect(decoded.corridor.roadway == "SR-210")
        #expect(decoded.road.status == .reported)
        #expect(decoded.road.observations.count == 2)
        #expect(decoded.road.observations[0].segment == "Up: SR-210")
        #expect(decoded.road.observations[1].segment == "Down: SR-210")
        #expect(decoded.traction.status == .required)
        #expect(decoded.traction.publishedOrder?.devicesRequired == true)
        #expect(decoded.traction.scope == .sampledCheckpointsOnly)
        #expect(decoded.traction.checkpoints?.first?.fresh == true)
        #expect(decoded.closure.status == .directional)
        #expect(decoded.closure.events.first?.scope == .directional)
        #expect(decoded.alerts.status == .reported)
        #expect(decoded.alerts.items.first?.id == 7)
        #expect(TravelVisibility.hasVerifiedTravelData(decoded) == true)
        #expect(TravelVisibility.latestUpdatedTimestamp(in: decoded) == "2026-12-15T11:55:00Z")
        #expect(TravelVisibility.agencyURL(in: decoded)?.absoluteString == "https://cottonwoodcanyons.udot.utah.gov/")
    }

    @Test("Unknown status strings decode to fail-closed .unknown")
    func unrecognizedStatusesFailClosed() throws {
        let json = """
        {
          "corridor": {
            "id": "i-70-vail-pass",
            "name": "I-70 Vail Pass",
            "provider": "cdot",
            "roadway": "I-70"
          },
          "checkedAt": "2026-12-15T12:00:00Z",
          "road": {
            "status": "unexpected_status",
            "observations": [],
            "source": { "url": "https://www.cotrip.org/list/conditions", "updatedAt": null },
            "reason": "no_qualified_keyless_feed"
          },
          "traction": {
            "status": "unexpected_status",
            "publishedOrder": null,
            "source": { "url": "https://www.cotrip.org/list/chain-laws", "updatedAt": null },
            "reason": "no_qualified_keyless_feed"
          },
          "closure": {
            "status": "unexpected_status",
            "events": [],
            "source": { "url": "https://www.cotrip.org/list/closures", "updatedAt": null },
            "reason": "no_qualified_keyless_feed"
          },
          "alerts": {
            "status": "unexpected_status",
            "items": [],
            "source": { "url": "https://www.cotrip.org/list/alerts", "updatedAt": null },
            "reason": "no_qualified_keyless_feed"
          }
        }
        """

        let decoded = try JSONDecoder().decode(TravelCorridorResponse.self, from: Data(json.utf8))
        #expect(decoded.road.status == .unknown)
        #expect(decoded.traction.status == .unknown)
        #expect(decoded.closure.status == .unknown)
        #expect(decoded.alerts.status == .unknown)
        #expect(TravelVisibility.hasVerifiedTravelData(decoded) == false)
        #expect(TravelVisibility.latestUpdatedTimestamp(in: decoded) == "2026-12-15T12:00:00Z")
    }
}
