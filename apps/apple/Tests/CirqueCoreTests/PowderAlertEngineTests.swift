import CirqueCore
import Foundation
import Testing

/// The bundled Alta forecast carries: base 13.5 cm / 8.2, mid 18.2 cm / 9.1, summit 21.8 cm / 8.9
/// (24 h p50 snowfall / powder score).
@Suite("PowderAlertEngine thresholds & rule matching")
struct PowderAlertEngineTests {
    private func forecast(slug: String = "alta", name: String = "Alta Ski Area") throws -> ForecastResponse {
        let base = try CirqueFixtures.loadAltaForecast()
        return ForecastResponse(
            resortSlug: slug,
            resortName: name,
            region: base.region,
            timezone: base.timezone,
            briefing: base.briefing,
            bands: base.bands,
            models: base.models,
            provenance: base.provenance
        )
    }

    @Test("Both thresholds are inclusive")
    func thresholdsAreInclusive() throws {
        let alta = try forecast()
        #expect(alta.bands.mid.snow24h.p50Cm == 18.2)
        #expect(alta.bands.mid.powderScore == 9.1)

        let exact = PowderAlertRule(resortSlug: "alta", preferredBand: .mid, minSnow24hCm: 18.2, minPowderScore: 9.1)
        #expect(PowderAlertEngine.matches(forecast: alta, rule: exact) != nil)

        let snowJustAbove = PowderAlertRule(
            resortSlug: "alta", preferredBand: .mid, minSnow24hCm: 18.21, minPowderScore: 9.1
        )
        #expect(PowderAlertEngine.matches(forecast: alta, rule: snowJustAbove) == nil)

        let scoreJustAbove = PowderAlertRule(
            resortSlug: "alta", preferredBand: .mid, minSnow24hCm: 18.2, minPowderScore: 9.11
        )
        #expect(PowderAlertEngine.matches(forecast: alta, rule: scoreJustAbove) == nil)

        let zeroThresholds = PowderAlertRule(resortSlug: "alta", preferredBand: .base, minSnow24hCm: 0, minPowderScore: 0)
        #expect(PowderAlertEngine.matches(forecast: alta, rule: zeroThresholds) != nil)
    }

    @Test("The snowfall threshold compares the median (p50), not the optimistic p90")
    func snowThresholdUsesMedian() throws {
        let alta = try forecast()
        #expect(alta.bands.base.snow24h.p50Cm == 13.5)
        #expect(alta.bands.base.snow24h.p90Cm == 19.2)

        let betweenMedianAndP90 = PowderAlertRule(
            resortSlug: "alta", preferredBand: .base, minSnow24hCm: 15.0, minPowderScore: 0
        )
        #expect(PowderAlertEngine.matches(forecast: alta, rule: betweenMedianAndP90) == nil)
    }

    @Test("A nil or empty resort slug is a wildcard; a named slug matches only that resort")
    func wildcardAndTargetedSlugs() throws {
        let alta = try forecast()
        let snowbird = try forecast(slug: "snowbird", name: "Snowbird")
        let anyResort = PowderAlertRule(resortSlug: nil, preferredBand: .mid, minSnow24hCm: 15, minPowderScore: 8)
        let emptySlug = PowderAlertRule(resortSlug: "", preferredBand: .mid, minSnow24hCm: 15, minPowderScore: 8)
        let altaOnly = PowderAlertRule(resortSlug: "alta", preferredBand: .mid, minSnow24hCm: 15, minPowderScore: 8)

        let wildcard = PowderAlertEngine.evaluate(forecasts: [alta, snowbird], rules: [anyResort])
        #expect(wildcard.map(\.resortSlug) == ["alta", "snowbird"])
        #expect(wildcard.map(\.resortName) == ["Alta Ski Area", "Snowbird"])

        let empty = PowderAlertEngine.evaluate(forecasts: [alta, snowbird], rules: [emptySlug])
        #expect(empty.map(\.resortSlug) == ["alta", "snowbird"])

        let targeted = PowderAlertEngine.evaluate(forecasts: [alta, snowbird], rules: [altaOnly])
        #expect(targeted.map(\.resortSlug) == ["alta"])

        // Slugs compare exactly: no case folding, no prefix match.
        let wrongCase = PowderAlertRule(resortSlug: "Alta", preferredBand: .mid, minSnow24hCm: 15, minPowderScore: 8)
        #expect(PowderAlertEngine.matches(forecast: alta, rule: wrongCase) == nil)
    }

    @Test("A disabled rule never matches, whatever the forecast")
    func disabledRuleNeverMatches() throws {
        let alta = try forecast()
        let disabled = PowderAlertRule(
            resortSlug: nil, preferredBand: .summit, minSnow24hCm: 0, minPowderScore: 0, isEnabled: false
        )
        #expect(PowderAlertEngine.matches(forecast: alta, rule: disabled) == nil)
        #expect(PowderAlertEngine.evaluate(forecast: alta, rules: [disabled]).isEmpty)
        #expect(PowderAlertEngine.evaluate(forecasts: [], rules: [disabled]).isEmpty)
        #expect(PowderAlertEngine.evaluate(forecast: alta, rules: []).isEmpty)
    }

    @Test("A match reports the rule's band and the forecast's own numbers and briefing")
    func matchCarriesBandValuesAndBriefing() throws {
        let alta = try forecast()
        let summit = PowderAlertRule(resortSlug: nil, preferredBand: .summit, minSnow24hCm: 20, minPowderScore: 8.5)
        let mid = PowderAlertRule(resortSlug: "alta", preferredBand: .mid, minSnow24hCm: 15, minPowderScore: 8)

        let matches = PowderAlertEngine.evaluate(forecast: alta, rules: [summit, mid])

        // One match per satisfied rule, in rule order.
        #expect(matches.map(\.band) == [.summit, .mid])
        let first = try #require(matches.first)
        #expect(first.rule == summit)
        #expect(first.resortSlug == "alta")
        #expect(first.resortName == "Alta Ski Area")
        #expect(first.snow24hCm == 21.8)
        #expect(first.powderScore == 8.9)
        #expect(first.headline == alta.briefing.headline)
        #expect(first.bestWindow == alta.briefing.bestWindow)
        #expect(first.id == "\(summit.id.uuidString)-alta-summit")
        // Ids are unique per rule, so two rules on one resort can both be listed.
        #expect(Set(matches.map(\.id)).count == 2)
    }

    @Test("PowderAlertRule has stable defaults and survives a JSON round trip")
    func ruleDefaultsAndCoding() throws {
        let rule = PowderAlertRule()
        #expect(rule.resortSlug == nil)
        #expect(rule.preferredBand == .mid)
        #expect(rule.minSnow24hCm == 15.0)
        #expect(rule.minPowderScore == 7.5)
        #expect(rule.isEnabled == true)
        #expect(PowderAlertRule().id != rule.id)

        let rules = [
            rule,
            PowderAlertRule(resortSlug: "alta", preferredBand: .summit, minSnow24hCm: 22.5, minPowderScore: 9, isEnabled: false)
        ]
        let decoded = try JSONDecoder().decode([PowderAlertRule].self, from: JSONEncoder().encode(rules))
        #expect(decoded == rules)
    }

    @Test("Multi-forecast indexed evaluation preserves exact rule ordering across global and targeted rules")
    func multiForecastPreservesExactRuleOrder() throws {
        let alta = try forecast(slug: "alta", name: "Alta Ski Area")
        let snowbird = try forecast(slug: "snowbird", name: "Snowbird")
        let brighton = try forecast(slug: "brighton", name: "Brighton")

        let r0 = PowderAlertRule(resortSlug: "alta", preferredBand: .base, minSnow24hCm: 10, minPowderScore: 7)
        let r1 = PowderAlertRule(resortSlug: nil, preferredBand: .mid, minSnow24hCm: 15, minPowderScore: 8)
        let r2 = PowderAlertRule(resortSlug: "snowbird", preferredBand: .summit, minSnow24hCm: 20, minPowderScore: 8.5)
        let r3 = PowderAlertRule(resortSlug: "alta", preferredBand: .summit, minSnow24hCm: 20, minPowderScore: 8.5)
        let r4Disabled = PowderAlertRule(resortSlug: nil, preferredBand: .base, minSnow24hCm: 0, minPowderScore: 0, isEnabled: false)
        let r5 = PowderAlertRule(resortSlug: "", preferredBand: .summit, minSnow24hCm: 20, minPowderScore: 8.5)

        let rules = [r0, r1, r2, r3, r4Disabled, r5]
        let forecasts = [alta, snowbird, brighton]

        let batched = PowderAlertEngine.evaluate(forecasts: forecasts, rules: rules)
        let reference = forecasts.flatMap { PowderAlertEngine.evaluate(forecast: $0, rules: rules) }

        #expect(batched == reference)
        #expect(batched.filter { $0.resortSlug == "alta" }.map(\.rule.id) == [r0.id, r1.id, r3.id, r5.id])
        #expect(batched.filter { $0.resortSlug == "snowbird" }.map(\.rule.id) == [r1.id, r2.id, r5.id])
        #expect(batched.filter { $0.resortSlug == "brighton" }.map(\.rule.id) == [r1.id, r5.id])
    }
}
