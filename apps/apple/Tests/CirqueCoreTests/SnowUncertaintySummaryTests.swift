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
}
