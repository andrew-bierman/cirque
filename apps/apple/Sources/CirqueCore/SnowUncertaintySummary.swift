import Foundation

public enum ConfidenceTier: String, Sendable, Equatable {
    case high
    case moderate
    case low

    public var label: String {
        switch self {
        case .high: "High confidence"
        case .moderate: "Moderate spread"
        case .low: "Wide spread"
        }
    }
}

public struct SnowUncertaintySummary: Sendable, Equatable {
    public let p10Cm: Double
    public let p50Cm: Double
    public let p90Cm: Double
    public let spreadCm: Double
    public let confidenceTier: ConfidenceTier
    public let prob6InPct: Int
    public let prob12InPct: Int

    public init(range: SnowRange, modelAgreementPct: Double) {
        let safeP50 = range.p50Cm.isFinite ? max(0, range.p50Cm) : 0
        let safeP10 = range.p10Cm.isFinite ? max(0, min(range.p10Cm, safeP50)) : safeP50
        let safeP90 = range.p90Cm.isFinite ? max(safeP50, range.p90Cm) : safeP50
        let spread = ((max(0, safeP90 - safeP10)) * 10).rounded() / 10
        let agreement = modelAgreementPct.isFinite ? modelAgreementPct : 0

        self.p10Cm = safeP10
        self.p50Cm = safeP50
        self.p90Cm = safeP90
        self.spreadCm = spread

        if (agreement >= 75 && spread <= 12) || (safeP50 < 2 && spread <= 5 && agreement >= 60) {
            self.confidenceTier = .high
        } else if agreement >= 55 && spread <= 25 {
            self.confidenceTier = .moderate
        } else {
            self.confidenceTier = .low
        }

        self.prob6InPct = Int((Self.estimateExceedanceProbability(threshold: 15.24, p10: safeP10, p50: safeP50, p90: safeP90) * 100).rounded())
        self.prob12InPct = Int((Self.estimateExceedanceProbability(threshold: 30.48, p10: safeP10, p50: safeP50, p90: safeP90) * 100).rounded())
    }

    /// Unit-aware probability pills for significant (6" / 15 cm) and deep (12" / 30 cm) snow thresholds.
    public func exceedanceBadges(unit: UnitSystem) -> [String] {
        var badges: [String] = []
        if prob6InPct >= 10 {
            badges.append(unit == .imperial ? "6\"+ \(prob6InPct)%" : "15 cm+ \(prob6InPct)%")
        }
        if prob12InPct >= 10 {
            badges.append(unit == .imperial ? "12\"+ \(prob12InPct)%" : "30 cm+ \(prob12InPct)%")
        }
        return badges
    }

    public static func estimateExceedanceProbability(threshold: Double, p10: Double, p50: Double, p90: Double) -> Double {
        guard threshold.isFinite, p50.isFinite else { return 0 }
        let safeP50 = max(0, p50)
        let safeP10 = p10.isFinite ? min(max(0, p10), safeP50) : safeP50
        let safeP90 = p90.isFinite ? max(safeP50, p90) : safeP50

        if threshold <= 0 { return 1 }
        if safeP90 <= 0 { return 0 }

        if threshold <= safeP10 {
            if threshold == safeP10 { return 0.9 }
            let lowerScale = max(2, safeP50 - safeP10)
            return min(1, max(0.9, 1 - 0.1 * exp(-(safeP10 - threshold) / lowerScale)))
        }
        if threshold <= safeP50 {
            let span = safeP50 - safeP10
            if span <= 1e-9 { return 0.5 }
            return min(0.9, max(0.5, 0.9 - 0.4 * ((threshold - safeP10) / span)))
        }
        if threshold <= safeP90 {
            let span = safeP90 - safeP50
            if span <= 1e-9 { return 0.1 }
            return min(0.5, max(0.1, 0.5 - 0.4 * ((threshold - safeP50) / span)))
        }
        let upperScale = max(2, safeP90 - safeP50)
        return min(0.1, max(0, 0.1 * exp(-(threshold - safeP90) / upperScale)))
    }
}
