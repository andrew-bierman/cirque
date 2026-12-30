import Foundation

/// Everything the storm Live Activity displays, as plain values, so wording and edge cases can
/// be tested without ActivityKit.
public struct StormActivityPresentation: Sendable, Equatable {
    /// One forecast period: a p50 headline with its p10–p90 range.
    public struct Snowfall: Sendable, Equatable {
        /// Whole units ("12\"", "30 cm"), "<1\"" for a trace, or "–" when the value is unusable.
        public let headline: String
        /// Nil when both ends round to the same number or the range is unusable.
        public let range: String?
        /// Spelled out for VoiceOver, for example "12 inches, likely range 8 to 14 inches".
        public let accessibilityText: String
    }

    public static let unavailableText = "–"
    private static let maximumScore = 10.0
    /// Larger totals are bad data, and would overflow the Dynamic Island.
    private static let plausibleSnowCm = 0.0..<999.5

    public let resortName: String
    /// The name without generic suffixes, for the Dynamic Island and Watch.
    public let shortResortName: String
    public let bandTitle: String
    public let snow24h: Snowfall
    public let snow48h: Snowfall
    /// "9.1", or "–" when the score is not a number.
    public let scoreText: String
    /// 0...1, or nil when the score is not a number.
    public let scoreFraction: Double?
    public let bestWindow: String?
    /// Temperature and snow quality summary (e.g. "18°F • Blower Powder").
    public let conditionsSummary: String
    /// Nil when the risk is low.
    public let windHoldWarning: String?
    /// Nil while the forecast is current.
    public let staleNotice: String?
    public let updatedAt: Date

    /// Marks the compact and minimal presentations, which have no room for a stale notice.
    public let statusSymbol: String
    public let windHoldSymbol = "wind"
    public let staleSymbol = "clock.badge.exclamationmark"

    /// The whole activity except its age, which the view keeps current itself.
    public let accessibilityLabel: String
    public let compactAccessibilityLabel: String

    public init(state: StormActivityState, resortName: String, isStale: Bool) {
        let name = resortName.trimmingCharacters(in: .whitespacesAndNewlines)
        let snow24h = Self.snowfall(state.snow24h, unit: state.unitSystem)
        let snow48h = Self.snowfall(state.snow48h, unit: state.unitSystem)
        let score = state.powderScore.isFinite
            ? min(Self.maximumScore, max(0, state.powderScore))
            : nil
        let window = state.bestWindow.trimmingCharacters(in: .whitespacesAndNewlines)
        let windHoldWarning: String? = switch state.windHoldRisk {
        case .low: nil
        case .moderate, .high: "Wind hold: \(state.windHoldRisk.displayName)"
        }
        let staleNotice = isStale ? "Forecast is out of date" : nil

        self.resortName = name
        self.shortResortName = Self.shortName(name)
        self.bandTitle = state.band.title
        self.snow24h = snow24h
        self.snow48h = snow48h
        self.scoreText = score.map { String(format: "%.1f", $0) } ?? Self.unavailableText
        self.scoreFraction = score.map { $0 / Self.maximumScore }
        self.bestWindow = window.isEmpty ? nil : window
        if state.currentTempC.isFinite {
            let temp = CirqueUnits.formatTemp(state.currentTempC, unit: state.unitSystem)
            self.conditionsSummary = "\(temp) • \(state.snowQuality.displayName)"
        } else {
            self.conditionsSummary = state.snowQuality.displayName
        }
        self.windHoldWarning = windHoldWarning
        self.staleNotice = staleNotice
        self.updatedAt = state.updatedAt
        self.statusSymbol = isStale ? staleSymbol : "snowflake"

        let sentences: [String?] = [
            "\(name), \(state.band.title) band",
            staleNotice,
            "24-hour snowfall: \(snow24h.accessibilityText)",
            "48-hour snowfall: \(snow48h.accessibilityText)",
            score.map { "Powder score \(String(format: "%.1f", $0)) out of 10" }
                ?? "Powder score unavailable",
            window.isEmpty ? nil : "Best window: \(window)",
            windHoldWarning.map { _ in "\(state.windHoldRisk.displayName) risk of wind holds" }
        ]
        accessibilityLabel = sentences.compactMap { $0 }.joined(separator: ". ")
        compactAccessibilityLabel = [
            name,
            staleNotice,
            "24-hour snowfall: \(snow24h.accessibilityText)"
        ].compactMap { $0 }.joined(separator: ". ")
    }

    // MARK: - Snow

    private static func snowfall(_ range: SnowRange, unit: UnitSystem) -> Snowfall {
        guard let median = usable(range.p50Cm) else {
            return Snowfall(headline: unavailableText, range: nil, accessibilityText: "unavailable")
        }
        let medianUnits = wholeUnits(median, unit: unit)
        let isTrace = median > 0 && medianUnits == 0
        let headline = isTrace
            ? "<" + formatWhole(1, unit: unit)
            : formatWhole(medianUnits, unit: unit)

        var rangeText: String?
        var spoken: String
        if isTrace {
            spoken = "less than \(spokenAmount(1, unit: unit))"
        } else {
            spoken = medianUnits == 0 ? "none expected" : spokenAmount(medianUnits, unit: unit)
        }

        if let p10 = usable(range.p10Cm), let p90 = usable(range.p90Cm) {
            let low = min(p10, median, p90)
            let high = max(p10, median, p90)
            let lowUnits = wholeUnits(low, unit: unit)
            let highUnits = wholeUnits(high, unit: unit)
            if lowUnits != highUnits {
                rangeText = CirqueUnits.formatSnowRange(
                    SnowRange(p10Cm: low, p50Cm: median, p90Cm: high),
                    unit: unit
                )
                spoken += ", likely range \(Int(lowUnits)) to \(spokenAmount(highUnits, unit: unit))"
            }
        }
        return Snowfall(headline: headline, range: rangeText, accessibilityText: spoken)
    }

    /// Nil for values no forecast could mean; small negatives from upstream rounding become zero.
    private static func usable(_ cm: Double) -> Double? {
        guard cm.isFinite else { return nil }
        let clamped = max(0, cm)
        return plausibleSnowCm.contains(clamped) ? clamped : nil
    }

    private static func wholeUnits(_ cm: Double, unit: UnitSystem) -> Double {
        CirqueUnits.snowValue(cm, unit: unit).rounded()
    }

    /// Takes units that are already rounded: `formatSnow` alone rounds halves to even, which can
    /// put the headline outside the range printed beside it.
    private static func formatWhole(_ units: Double, unit: UnitSystem) -> String {
        let cm = switch unit {
        case .imperial: CirqueUnits.inchesToCm(units)
        case .metric: units
        }
        return CirqueUnits.formatSnow(cm, unit: unit, decimals: 0)
    }

    private static func spokenAmount(_ units: Double, unit: UnitSystem) -> String {
        let noun = switch unit {
        case .imperial: units == 1 ? "inch" : "inches"
        case .metric: units == 1 ? "centimeter" : "centimeters"
        }
        return "\(Int(units)) \(noun)"
    }

    // MARK: - Names

    private static func shortName(_ name: String) -> String {
        var short = name
        if let parenthesis = short.firstIndex(of: "("), parenthesis != short.startIndex {
            short = String(short[..<parenthesis]).trimmingCharacters(in: .whitespaces)
        }
        for suffix in [" Mountain Resort", " Ski Resort", " Ski Area", " Resort"]
        where short.hasSuffix(suffix) {
            return String(short.dropLast(suffix.count))
        }
        return short
    }
}
