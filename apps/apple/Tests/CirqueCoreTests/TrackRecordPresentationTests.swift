import CirqueCore
import Foundation
import Testing

@Suite("Track record accuracy metrics & day presentation")
struct TrackRecordPresentationTests {
    private func makeDay(
        date: String,
        p10: Double,
        p50: Double,
        p90: Double,
        observed: Double,
        inRange: Bool,
        snowDay: Bool = true
    ) -> TrackRecordDay {
        TrackRecordDay(
            date: date,
            issuedAt: "\(date)T12:00:00Z",
            p10Cm: p10,
            p50Cm: p50,
            p90Cm: p90,
            observedCm: observed,
            isInRange: inRange,
            isSnowDay: snowDay
        )
    }

    @Test("TrackRecordMetrics returns nil for empty days")
    func emptyDaysReturnsNil() {
        #expect(TrackRecordMetrics(days: []) == nil)
    }

    @Test("TrackRecordMetrics computes hit rate, snow days, MAE, and unit badges accurately")
    func metricsAndSummaryBadges() throws {
        let days = [
            makeDay(date: "2027-01-09", p10: 10, p50: 15, p90: 20, observed: 17, inRange: true, snowDay: true),
            makeDay(date: "2027-01-08", p10: 5, p50: 10, p90: 15, observed: 8, inRange: true, snowDay: true),
            makeDay(date: "2027-01-07", p10: 0, p50: 2, p90: 5, observed: 10, inRange: false, snowDay: true),
            makeDay(date: "2027-01-06", p10: 0, p50: 0, p90: 2, observed: 0, inRange: true, snowDay: false)
        ]
        // Errors: |17-15|=2, |8-10|=2, |10-2|=8, |0-0|=0 => MAE = 12/4 = 3.0 cm
        let metrics = try #require(TrackRecordMetrics(days: days))
        #expect(metrics.totalDays == 4)
        #expect(metrics.inRangeDays == 3)
        #expect(metrics.snowDays == 3)
        #expect(metrics.hitRatePct == 75)
        #expect(abs(metrics.meanAbsErrorCm - 3.0) < 0.000_001)

        let metricBadge = metrics.summaryBadge(unit: .metric)
        #expect(metricBadge == "3/4 in range (75%) • MAE 3.0 cm")
        let imperialBadge = metrics.summaryBadge(unit: .imperial)
        #expect(imperialBadge == "3/4 in range (75%) • MAE 1.2\"")
    }
}
