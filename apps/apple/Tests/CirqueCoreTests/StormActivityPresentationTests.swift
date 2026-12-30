import CirqueCore
import Foundation
import Testing

@Suite("Storm Live Activity presentation")
struct StormActivityPresentationTests {
    private static let storm24h = SnowRange(p10Cm: 20, p50Cm: 30, p90Cm: 36)
    private static let dry = SnowRange(p10Cm: 0, p50Cm: 0, p90Cm: 0)

    private func present(
        snow24h: SnowRange = storm24h,
        snow48h: SnowRange = SnowRange(p10Cm: 32, p50Cm: 48, p90Cm: 61),
        score: Double = 9.14,
        risk: WindHoldRisk = .low,
        bestWindow: String = "Thu 05:00 – 11:00 MST",
        unit: UnitSystem = .imperial,
        name: String = "Alta Ski Area",
        isStale: Bool = false
    ) -> StormActivityPresentation {
        StormActivityPresentation(
            state: StormActivityState(
                band: .mid,
                snow24h: snow24h,
                snow48h: snow48h,
                powderScore: score,
                snowQuality: .blower,
                windHoldRisk: risk,
                currentTempC: -8,
                bestWindow: bestWindow,
                unitSystem: unit,
                updatedAt: Date(timeIntervalSince1970: 1_765_351_200)
            ),
            resortName: name,
            isStale: isStale
        )
    }

    @Test("Headline is the p50 and the range is p10 to p90, in both unit systems")
    func snowInBothUnits() {
        let imperial = present()
        #expect(imperial.snow24h.headline == "12\"")
        #expect(imperial.snow24h.range == "8–14\"")
        #expect(imperial.snow48h.headline == "19\"")
        #expect(imperial.snow48h.range == "13–24\"")

        let metric = present(unit: .metric)
        #expect(metric.snow24h.headline == "30 cm")
        #expect(metric.snow24h.range == "20–36 cm")
        #expect(metric.snow48h.headline == "48 cm")
        #expect(metric.snow48h.range == "32–61 cm")
    }

    @Test("Zero snow reads as zero with no range")
    func zeroSnow() {
        let imperial = present(snow24h: Self.dry)
        #expect(imperial.snow24h.headline == "0\"")
        #expect(imperial.snow24h.range == nil)
        #expect(imperial.snow24h.accessibilityText == "none expected")
        #expect(present(snow24h: Self.dry, unit: .metric).snow24h.headline == "0 cm")
    }

    @Test("A zero median still shows the upside of its range")
    func zeroMedianWithUpside() {
        let snow = present(snow24h: SnowRange(p10Cm: 0, p50Cm: 0, p90Cm: 5), unit: .metric).snow24h
        #expect(snow.headline == "0 cm")
        #expect(snow.range == "0–5 cm")
        #expect(snow.accessibilityText == "none expected, likely range 0 to 5 centimeters")
    }

    @Test("A trace is not rounded down to zero")
    func traceSnow() {
        let trace = SnowRange(p10Cm: 0.1, p50Cm: 0.4, p90Cm: 0.45)
        let metric = present(snow24h: trace, unit: .metric).snow24h
        #expect(metric.headline == "<1 cm")
        #expect(metric.range == nil)
        #expect(metric.accessibilityText == "less than 1 centimeter")
        let imperial = present(snow24h: trace).snow24h
        #expect(imperial.headline == "<1\"")
        #expect(imperial.accessibilityText == "less than 1 inch")
    }

    @Test("A range that rounds to one number is dropped")
    func collapsedRange() {
        let narrow = SnowRange(p10Cm: 9.8, p50Cm: 10, p90Cm: 10.3)
        for unit in UnitSystem.allCases {
            #expect(present(snow24h: narrow, unit: unit).snow24h.range == nil)
        }
        #expect(present(snow24h: narrow).snow24h.accessibilityText == "4 inches")
    }

    @Test("The headline never falls outside its range")
    func headlineStaysInsideRange() {
        let half = present(snow24h: SnowRange(p10Cm: 2.5, p50Cm: 2.5, p90Cm: 4), unit: .metric).snow24h
        #expect(half.headline == "3 cm")
        #expect(half.range == "3–4 cm")

        let reversed = present(snow24h: SnowRange(p10Cm: 36, p50Cm: 30, p90Cm: 20), unit: .metric).snow24h
        #expect(reversed.range == "20–36 cm")

        let medianAbove = present(snow24h: SnowRange(p10Cm: 5, p50Cm: 12, p90Cm: 9), unit: .metric).snow24h
        #expect(medianAbove.range == "5–12 cm")
    }

    @Test("Unusable snow totals say so instead of inventing a number", arguments: [
        Double.nan, .infinity, -.infinity, 1e300, 1_000
    ])
    func unusableSnow(value: Double) {
        let badMedian = present(snow24h: SnowRange(p10Cm: 1, p50Cm: value, p90Cm: 9)).snow24h
        #expect(badMedian.headline == StormActivityPresentation.unavailableText)
        #expect(badMedian.range == nil)
        #expect(badMedian.accessibilityText == "unavailable")

        let badEnd = present(snow24h: SnowRange(p10Cm: 1, p50Cm: 10, p90Cm: value), unit: .metric).snow24h
        #expect(badEnd.headline == "10 cm")
        #expect(badEnd.range == nil)
    }

    @Test("Negative totals clamp to zero")
    func negativeSnow() {
        let snow = present(snow24h: SnowRange(p10Cm: -3, p50Cm: -0.2, p90Cm: 2), unit: .metric).snow24h
        #expect(snow.headline == "0 cm")
        #expect(snow.range == "0–2 cm")
    }

    @Test("Scores clamp to 0...10", arguments: [
        (9.14, "9.1", 0.914),
        (0, "0.0", 0),
        (10, "10.0", 1),
        (-2, "0.0", 0),
        (42, "10.0", 1)
    ])
    func scoreClamping(score: Double, text: String, fraction: Double) throws {
        let presentation = present(score: score)
        #expect(presentation.scoreText == text)
        let actual = try #require(presentation.scoreFraction)
        #expect(abs(actual - fraction) < 0.000_001)
    }

    @Test("Non-finite scores have no gauge", arguments: [Double.nan, .infinity, -.infinity])
    func nonFiniteScore(score: Double) {
        let presentation = present(score: score)
        #expect(presentation.scoreText == StormActivityPresentation.unavailableText)
        #expect(presentation.scoreFraction == nil)
        #expect(presentation.accessibilityLabel.contains("Powder score unavailable"))
    }

    @Test("Wind holds are flagged only at moderate or high risk")
    func windHoldLevels() {
        let low = present(risk: .low)
        #expect(low.windHoldWarning == nil)
        #expect(!low.accessibilityLabel.contains("wind holds"))

        let moderate = present(risk: .moderate)
        #expect(moderate.windHoldWarning == "Wind hold: Moderate")
        #expect(moderate.accessibilityLabel.contains("Moderate risk of wind holds"))

        let high = present(risk: .high)
        #expect(high.windHoldWarning == "Wind hold: High")
        #expect(high.accessibilityLabel.contains("High risk of wind holds"))
    }

    @Test("A stale forecast is announced everywhere and changes the compact symbol")
    func staleForecast() {
        let current = present()
        #expect(current.staleNotice == nil)
        #expect(current.statusSymbol == "snowflake")
        #expect(!current.accessibilityLabel.contains("out of date"))

        let stale = present(isStale: true)
        #expect(stale.staleNotice == "Forecast is out of date")
        #expect(stale.statusSymbol == stale.staleSymbol)
        #expect(stale.accessibilityLabel.contains("Forecast is out of date"))
        #expect(stale.compactAccessibilityLabel.contains("Forecast is out of date"))
        #expect(stale.snow24h == current.snow24h)
    }

    @Test("Accessibility text spells out units and covers every visible value")
    func accessibilityText() {
        let label = present(risk: .high).accessibilityLabel
        #expect(label == "Alta Ski Area, Mid band. "
            + "24-hour snowfall: 12 inches, likely range 8 to 14 inches. "
            + "48-hour snowfall: 19 inches, likely range 13 to 24 inches. "
            + "Powder score 9.1 out of 10. "
            + "Best window: Thu 05:00 – 11:00 MST. "
            + "High risk of wind holds")
        #expect(present(unit: .metric).compactAccessibilityLabel
            == "Alta Ski Area. 24-hour snowfall: 30 centimeters, likely range 20 to 36 centimeters")

        let oneInch = present(snow24h: SnowRange(p10Cm: 2.5, p50Cm: 2.54, p90Cm: 2.6))
        #expect(oneInch.snow24h.accessibilityText == "1 inch")
    }

    @Test("A blank best window is left out")
    func blankBestWindow() {
        let presentation = present(bestWindow: "  ")
        #expect(presentation.bestWindow == nil)
        #expect(!presentation.accessibilityLabel.contains("Best window"))
    }

    @Test("Short names drop generic endings and keep distinctive ones", arguments: [
        ("Alta Ski Area", "Alta"),
        ("Big Sky Resort", "Big Sky"),
        ("Powder Mountain", "Powder Mountain"),
        ("Tuckerman Ravine (Mt. Washington)", "Tuckerman Ravine"),
        ("I-80 Donner Summit (Kingvale–Donner Lake)", "I-80 Donner Summit"),
        ("  Snowbird  ", "Snowbird"),
        ("(Unnamed)", "(Unnamed)")
    ])
    func shortNames(name: String, expected: String) {
        let presentation = present(name: name)
        #expect(presentation.shortResortName == expected)
        #expect(presentation.resortName == name.trimmingCharacters(in: .whitespaces))
    }

    @Test("Compact text stays within six characters for any total", arguments: UnitSystem.allCases)
    func compactTextFits(unit: UnitSystem) {
        for cm in [0, 0.3, 2.54, 30, 99.6, 254, 999.4, 999.5, 5_000] {
            let snow = present(snow24h: SnowRange(p10Cm: 0, p50Cm: cm, p90Cm: cm), unit: unit).snow24h
            #expect(snow.headline.count <= 6, "\(cm) cm")
        }
    }

    @Test("Conditions summary formats temperature and snow quality in both unit systems")
    func conditionsSummaryFormatting() {
        let imperial = present(unit: .imperial)
        #expect(imperial.conditionsSummary == "18°F • Blower Powder")

        let metric = present(unit: .metric)
        #expect(metric.conditionsSummary == "-8°C • Blower Powder")

        let nonFiniteTemp = StormActivityPresentation(
            state: StormActivityState(
                band: .mid,
                snow24h: Self.storm24h,
                snow48h: Self.storm24h,
                powderScore: 8.5,
                snowQuality: .dryPowder,
                windHoldRisk: .low,
                currentTempC: .nan,
                bestWindow: "",
                unitSystem: .imperial,
                updatedAt: Date(timeIntervalSince1970: 1_765_351_200)
            ),
            resortName: "Alta Ski Area",
            isStale: false
        )
        #expect(nonFiniteTemp.conditionsSummary == "Dry Powder")
    }
}
