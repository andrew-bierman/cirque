import Foundation

/// Single-pass 48-hour spread summary across weather models in an ensemble forecast.
public struct EnsembleSpreadSummary: Sendable, Equatable {
    public let modelCount: Int
    public let finiteCount: Int
    public let minSnow48hCm: Double?
    public let maxSnow48hCm: Double?

    public init(models: [ModelBreakdown]) {
        self.modelCount = models.count
        var finite = 0
        var minCm = Double.greatestFiniteMagnitude
        var maxCm = -Double.greatestFiniteMagnitude

        for model in models {
            guard model.snow48hCm.isFinite else { continue }
            let clamped = max(0, model.snow48hCm)
            finite += 1
            if clamped < minCm { minCm = clamped }
            if clamped > maxCm { maxCm = clamped }
        }

        self.finiteCount = finite
        if finite > 0 {
            self.minSnow48hCm = minCm
            self.maxSnow48hCm = maxCm
        } else {
            self.minSnow48hCm = nil
            self.maxSnow48hCm = nil
        }
    }

    /// Upper bound for linear ensemble comparison gauges (minimum 1 cm so 0 cm rows stay valid).
    public var maxGaugeSnowCm: Double {
        max(1.0, maxSnow48hCm ?? 0)
    }

    /// Total 48-hour spread between the lowest and highest finite model totals.
    public var spreadCm: Double? {
        guard finiteCount >= 2, let minCm = minSnow48hCm, let maxCm = maxSnow48hCm else {
            return nil
        }
        return max(0, maxCm - minCm)
    }

    /// Compact header pill label summarizing model count and 48h snowfall spread.
    public func badgeText(unit: UnitSystem) -> String? {
        guard modelCount > 0 else { return nil }
        let countLabel = modelCount == 1 ? "1 Model" : "\(modelCount) Models"
        guard finiteCount >= 2, let minCm = minSnow48hCm, let maxCm = maxSnow48hCm else {
            return countLabel
        }
        guard let low = Int(exactly: CirqueUnits.snowValue(minCm, unit: unit).rounded()),
              let high = Int(exactly: CirqueUnits.snowValue(maxCm, unit: unit).rounded()) else {
            return countLabel
        }
        if low == high {
            return "\(countLabel) • Tight"
        }
        let range = CirqueUnits.formatSnowRange(
            SnowRange(p10Cm: minCm, p50Cm: (minCm + maxCm) / 2, p90Cm: maxCm),
            unit: unit
        )
        return "\(countLabel) • \(range)"
    }
}
