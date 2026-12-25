import CirqueCore
import Foundation
import Testing

/// Same vectors as packages/contracts/tests/powder-alerts.test.ts.
@Suite("PowderAlertContract parity with packages/contracts")
struct PowderAlertContractTests {
    private func item(_ slug: String, _ p50Cm: Double, _ powderScore: Double) -> CompareResortItem {
        CompareResortItem(
            slug: slug, name: slug, region: "Test", country: "US", midElevationM: 2900,
            snow24h: SnowRange(p10Cm: 0, p50Cm: p50Cm, p90Cm: 60),
            snow48h: SnowRange(p10Cm: 0, p50Cm: 0, p90Cm: 0),
            snow7d: SnowRange(p10Cm: 0, p50Cm: 0, p90Cm: 0),
            avgSlr24h: 12, snowQuality: .dryPowder, powderScore: powderScore,
            confidencePct: 80, currentTempC: -5, windHoldRisk: .low
        )
    }

    private func rule(
        id: String = "any",
        resortSlug: String? = nil,
        minPowderScore: Double = 7.5,
        isEnabled: Bool = true
    ) -> PowderAlertContractRule {
        PowderAlertContractRule(
            id: id, resortSlug: resortSlug, minSnow24hCm: 15,
            minPowderScore: minPowderScore, isEnabled: isEnabled
        )
    }

    private var items: [CompareResortItem] {
        [item("at-threshold", 15, 7.5), item("deep", 30, 9), item("deep-but-poor", 40, 7.4), item("great-but-thin", 14.9, 9.5)]
    }

    private func slugs(_ rules: PowderAlertContractRule...) -> [String] {
        PowderAlertContract.evaluate(items: items, rules: rules).map(\.slug)
    }

    @Test("requires both thresholds inclusively and sorts snowiest first")
    func thresholdsAndOrder() {
        #expect(slugs(rule()) == ["deep", "at-threshold"])
    }

    @Test("respects resort scope and enabled state")
    func scopeAndEnabled() {
        #expect(slugs(rule(resortSlug: "deep")) == ["deep"])
        #expect(slugs(rule(isEnabled: false)).isEmpty)
        #expect(slugs().isEmpty)
    }

    @Test("lists a resort once when several rules match")
    func dedupes() {
        #expect(slugs(rule(), rule(id: "deep", resortSlug: "deep")) == ["deep", "at-threshold"])
    }

    @Test("encodes a wildcard resort as explicit null and round-trips")
    func wireFormat() throws {
        let data = try JSONEncoder().encode(rule())
        let json = try #require(try JSONSerialization.jsonObject(with: data) as? [String: Any])
        #expect(json["resortSlug"] is NSNull)
        #expect(try JSONDecoder().decode(PowderAlertContractRule.self, from: data) == rule())
    }

    @Test("accepts user state saved before alerts existed")
    func oldUserState() {
        let old = Data(#"{"schemaVersion":1,"preferences":{"selectedResortSlug":"alta"}}"#.utf8)
        #expect(PowderAlertContract.decodeRules(inUserStateJSON: old).isEmpty)
    }

    @Test("drops only corrupt rules and keeps the rest")
    func dropsCorrupt() {
        let json = Data("""
        {"powderAlertRules":[
          {"id":"ok","resortSlug":null,"minSnow24hCm":15,"minPowderScore":7.5,"isEnabled":true},
          {"id":"bad","resortSlug":null,"minSnow24hCm":15,"minPowderScore":99,"isEnabled":true},
          null,
          {"id":"scoped","resortSlug":"alta","minSnow24hCm":10,"minPowderScore":6,"isEnabled":false}
        ]}
        """.utf8)
        let rules = PowderAlertContract.decodeRules(inUserStateJSON: json)
        #expect(rules.map(\.id) == ["ok", "scoped"])
        #expect(rules.last?.resortSlug == "alta")
    }

    @Test("converts to and from the in-app rule; non-mid bands are not representable")
    func appRuleConversion() throws {
        let id = UUID()
        let wire = PowderAlertContractRule(id: id.uuidString, resortSlug: "alta", minSnow24hCm: 20, minPowderScore: 8, isEnabled: true)
        let app = PowderAlertRule(contract: wire)
        #expect(app.id == id)
        #expect(app.preferredBand == .mid)
        #expect(app.contractRule == wire)
        #expect(PowderAlertRule(resortSlug: nil, preferredBand: .summit).contractRule == nil)
    }
}
