import CirqueCore
import Foundation
import Testing

@Suite("Ensemble spread summary")
struct EnsembleSpreadSummaryTests {
    private static func makeModel(id: String, snow48hCm: Double) -> ModelBreakdown {
        ModelBreakdown(
            modelId: id,
            displayName: id.uppercased(),
            provider: "Test",
            resolutionKm: 3.0,
            weight: 0.25,
            snow24hCm: snow48hCm / 2,
            snow48hCm: snow48hCm,
            snow7dCm: snow48hCm,
            initializedAt: "2026-01-10T12:00:00Z"
        )
    }

    @Test("Empty ensemble yields nil badge and minimum gauge ceiling")
    func emptyModels() {
        let summary = EnsembleSpreadSummary(models: [])
        #expect(summary.modelCount == 0)
        #expect(summary.finiteCount == 0)
        #expect(summary.minSnow48hCm == nil)
        #expect(summary.maxSnow48hCm == nil)
        #expect(summary.spreadCm == nil)
        #expect(summary.maxGaugeSnowCm == 1.0)
        #expect(summary.badgeText(unit: .imperial) == nil)
        #expect(summary.badgeText(unit: .metric) == nil)
    }

    @Test("Single model reports singular label without spread")
    func singleModel() {
        let summary = EnsembleSpreadSummary(models: [Self.makeModel(id: "hrrr", snow48hCm: 25.4)])
        #expect(summary.modelCount == 1)
        #expect(summary.finiteCount == 1)
        #expect(summary.minSnow48hCm == 25.4)
        #expect(summary.maxSnow48hCm == 25.4)
        #expect(summary.spreadCm == nil)
        #expect(summary.maxGaugeSnowCm == 25.4)
        #expect(summary.badgeText(unit: .imperial) == "1 Model")
        #expect(summary.badgeText(unit: .metric) == "1 Model")
    }

    @Test("Multi-model spread formats imperial and metric ranges")
    func multiModelSpread() {
        let summary = EnsembleSpreadSummary(models: [
            Self.makeModel(id: "hrrr", snow48hCm: 25.4),
            Self.makeModel(id: "ecmwf", snow48hCm: 40.64),
            Self.makeModel(id: "gfs", snow48hCm: 30.48)
        ])
        #expect(summary.modelCount == 3)
        #expect(summary.finiteCount == 3)
        #expect(summary.minSnow48hCm == 25.4)
        #expect(summary.maxSnow48hCm == 40.64)
        #expect(summary.maxGaugeSnowCm == 40.64)
        #expect(abs((summary.spreadCm ?? 0) - 15.24) < 0.001)
        #expect(summary.badgeText(unit: .imperial) == "3 Models • 10–16\"")
        #expect(summary.badgeText(unit: .metric) == "3 Models • 25–41 cm")
    }

    @Test("Models rounding to the same whole unit show Tight consensus")
    func tightAgreement() {
        let summary = EnsembleSpreadSummary(models: [
            Self.makeModel(id: "hrrr", snow48hCm: 10.1),
            Self.makeModel(id: "nam", snow48hCm: 10.4)
        ])
        #expect(summary.badgeText(unit: .imperial) == "2 Models • Tight")
        #expect(summary.badgeText(unit: .metric) == "2 Models • Tight")
    }

    @Test("Non-finite and negative totals are handled safely")
    func nonFiniteAndNegativeValues() {
        let summary = EnsembleSpreadSummary(models: [
            Self.makeModel(id: "bad-nan", snow48hCm: .nan),
            Self.makeModel(id: "bad-inf", snow48hCm: .infinity),
            Self.makeModel(id: "neg", snow48hCm: -4.0),
            Self.makeModel(id: "real", snow48hCm: 20.0)
        ])
        #expect(summary.modelCount == 4)
        #expect(summary.finiteCount == 2)
        #expect(summary.minSnow48hCm == 0)
        #expect(summary.maxSnow48hCm == 20.0)
        #expect(summary.spreadCm == 20.0)
        #expect(summary.badgeText(unit: .metric) == "4 Models • 0–20 cm")
    }
}
