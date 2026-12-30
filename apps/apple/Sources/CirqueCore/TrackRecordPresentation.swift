import Foundation

/// Single-pass accuracy metrics summarized from a resort's recent track record days.
public struct TrackRecordMetrics: Sendable, Equatable {
    public let totalDays: Int
    public let inRangeDays: Int
    public let snowDays: Int
    public let hitRatePct: Int
    public let meanAbsErrorCm: Double

    public init?(days: [TrackRecordDay]) {
        guard !days.isEmpty else { return nil }
        var inRange = 0
        var snow = 0
        var absErrorSum = 0.0
        for day in days {
            if day.isInRange { inRange += 1 }
            if day.isSnowDay { snow += 1 }
            absErrorSum += abs(day.observedCm - day.p50Cm)
        }
        self.totalDays = days.count
        self.inRangeDays = inRange
        self.snowDays = snow
        self.hitRatePct = Int((Double(inRange) / Double(days.count) * 100.0).rounded())
        self.meanAbsErrorCm = absErrorSum / Double(days.count)
    }

    public func summaryBadge(unit: UnitSystem) -> String {
        "\(inRangeDays)/\(totalDays) in range (\(hitRatePct)%) • MAE \(CirqueUnits.formatSnow(meanAbsErrorCm, unit: unit))"
    }
}

extension TrackRecordTruth {
    /// Only a station's reading may be called measured.
    public var observedLabel: String {
        self == .station ? "Measured" : "Estimated"
    }
}

extension TrackRecordDay {
    /// "Jan 9" for "2027-01-09". The day is a calendar date at the resort, so it is read in one fixed zone.
    ///
    /// A day that does not exist is shown as it arrived rather than rolled into
    /// another month, the way the web and Android apps show it.
    public func shortDate(locale: Locale = .current) -> String {
        guard let parsed = CalendarDay.date(from: date) else { return date }
        return parsed.formatted(
            Date.FormatStyle(
                locale: locale,
                calendar: CalendarDay.calendar,
                timeZone: .gmt
            ).month(.abbreviated).day()
        )
    }

    /// The whole day in one sentence, for VoiceOver and the day list.
    public func summary(truth: TrackRecordTruth, unit: UnitSystem) -> String {
        let snow = { (cm: Double) in CirqueUnits.formatSnow(cm, unit: unit) }
        return "Forecast \(snow(p10Cm)) to \(snow(p90Cm)), expected \(snow(p50Cm)). "
            + "\(truth.observedLabel) \(snow(observedCm)), \(isInRange ? "in" : "outside") the forecast range."
    }
}
