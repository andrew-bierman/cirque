import Foundation

extension TrackRecordTruth {
    /// Only a station's reading may be called measured.
    public var observedLabel: String {
        self == .station ? "Measured" : "Estimated"
    }
}

extension TrackRecordDay {
    /// "Jan 9" for "2027-01-09". The day is a calendar date at the resort, so it is read in one fixed zone.
    public func shortDate(locale: Locale = .current) -> String {
        guard let parsed = CirqueTime.date(from: "\(date)T00:00:00Z") else { return date }
        return parsed.formatted(
            Date.FormatStyle(locale: locale, timeZone: .gmt).month(.abbreviated).day()
        )
    }

    /// The whole day in one sentence, for VoiceOver and the day list.
    public func summary(truth: TrackRecordTruth, unit: UnitSystem) -> String {
        let snow = { (cm: Double) in CirqueUnits.formatSnow(cm, unit: unit) }
        return "Forecast \(snow(p10Cm)) to \(snow(p90Cm)), expected \(snow(p50Cm)). "
            + "\(truth.observedLabel) \(snow(observedCm)), \(isInRange ? "in" : "outside") the forecast range."
    }
}
