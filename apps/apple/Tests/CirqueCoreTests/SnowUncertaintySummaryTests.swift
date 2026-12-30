import CirqueCore
import Testing

@Suite("SnowUncertaintySummary")
struct SnowUncertaintySummaryTests {
    @Test("Classifies tight high-agreement intervals as high confidence")
    func highConfidenceClassification() {
        let summary = SnowUncertaintySummary(
            range: SnowRange(p10Cm: 14, p50Cm: 18, p90Cm: 22),
            modelAgreementPct: 84
        )
        #expect(summary.confidenceTier == .high)
        #expect(summary.spreadCm == 8)
        #expect(summary.prob6InPct >= 70)
        #expect(summary.prob12InPct < 10)
    }

    @Test("Classifies wide low-agreement intervals as low confidence")
    func lowConfidenceClassification() {
        let summary = SnowUncertaintySummary(
            range: SnowRange(p10Cm: 4, p50Cm: 16, p90Cm: 34),
            modelAgreementPct: 45
        )
        #expect(summary.confidenceTier == .low)
        #expect(summary.spreadCm == 30)
        #expect(summary.prob12InPct >= 10)
    }

    @Test("Exceedance badges adapt threshold labels between imperial and metric units")
    func exceedanceBadgesUnitFormatting() {
        let bigStorm = SnowUncertaintySummary(
            range: SnowRange(p10Cm: 18, p50Cm: 28, p90Cm: 42),
            modelAgreementPct: 80
        )
        let imperial = bigStorm.exceedanceBadges(unit: .imperial)
        let metric = bigStorm.exceedanceBadges(unit: .metric)
        #expect(imperial.count == 2)
        #expect(metric.count == 2)
        #expect(imperial[0].hasPrefix("6\"+ "))
        #expect(imperial[1].hasPrefix("12\"+ "))
        #expect(metric[0].hasPrefix("15 cm+ "))
        #expect(metric[1].hasPrefix("30 cm+ "))

        let dryDay = SnowUncertaintySummary(
            range: SnowRange(p10Cm: 0, p50Cm: 1, p90Cm: 3),
            modelAgreementPct: 90
        )
        #expect(dryDay.exceedanceBadges(unit: .imperial).isEmpty)
        #expect(dryDay.exceedanceBadges(unit: .metric).isEmpty)
    }
}
