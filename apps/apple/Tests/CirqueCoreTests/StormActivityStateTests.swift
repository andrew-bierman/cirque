import CirqueCore
import Foundation
import Testing

@Suite("Storm activity state")
struct StormActivityStateTests {
    private static let fallbackDate = Date(timeIntervalSince1970: 1_700_000_000)

    private func provenance(generatedAt: String) -> Provenance {
        Provenance(
            generatedAt: generatedAt, engineVersion: "1", mlModelVersion: "1",
            modelsUsed: [], dataSources: [], cacheStatus: .live
        )
    }

    private func state(generatedAt: String) throws -> StormActivityState {
        let base = try CirqueFixtures.loadAltaForecast()
        return StormActivityState(
            forecast: ForecastResponse(
                resortSlug: base.resortSlug, resortName: base.resortName, region: base.region,
                timezone: base.timezone, briefing: base.briefing, bands: base.bands,
                models: base.models, provenance: provenance(generatedAt: generatedAt)
            ),
            band: .mid,
            unitSystem: .metric,
            fallbackDate: Self.fallbackDate
        )
    }

    @Test("Survives a Codable round trip, including fractional-second timestamps",
          arguments: ["2026-12-10T03:00:00Z", "2026-12-10T03:00:00.123Z"])
    func codableRoundTrip(generatedAt: String) throws {
        let original = try state(generatedAt: generatedAt)
        let decoded = try JSONDecoder().decode(StormActivityState.self, from: JSONEncoder().encode(original))
        #expect(decoded == original)
        #expect(original.updatedAt != Self.fallbackDate)
    }

    @Test("Goes stale three hours after the forecast was generated, not after it was drawn")
    func staleDate() throws {
        let stale = try state(generatedAt: "2026-12-10T03:00:00Z").staleDate
        #expect(stale == provenance(generatedAt: "2026-12-10T06:00:00Z").generatedDate)
    }

    @Test("Uses the fallback date only for an unreadable timestamp", arguments: ["", "yesterday", "2026-13-45T99:00:00Z"])
    func fallbackDate(generatedAt: String) throws {
        #expect(try state(generatedAt: generatedAt).updatedAt == Self.fallbackDate)
    }

    @Test("Attributes and state stay under ActivityKit's 4 KB limit for every catalog resort and band")
    func payloadLimit() throws {
        let forecast = try CirqueFixtures.loadAltaForecast()
        let encoder = JSONEncoder()
        let largestAttributes = try CirqueFixtures.loadResorts()
            .map { try encoder.encode(["resortSlug": $0.slug, "resortName": $0.name, "region": $0.region]).count }
            .max() ?? 0
        #expect(largestAttributes > 0)
        for band in ElevationBandKey.allCases {
            let state = StormActivityState(
                forecast: forecast, band: band, unitSystem: .imperial, fallbackDate: Self.fallbackDate
            )
            #expect(try encoder.encode(state).count + largestAttributes < 4096)
        }
    }
}
