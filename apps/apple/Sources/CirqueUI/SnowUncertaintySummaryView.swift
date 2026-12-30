import CirqueCore
import SwiftUI

struct SnowUncertaintySummaryView: View, Equatable {
    let range: SnowRange
    let modelAgreementPct: Double
    let unitSystem: UnitSystem

    init(
        range: SnowRange,
        modelAgreementPct: Double,
        unitSystem: UnitSystem = .imperial
    ) {
        self.range = range
        self.modelAgreementPct = modelAgreementPct
        self.unitSystem = unitSystem
    }

    private func tierColor(for tier: ConfidenceTier) -> Color {
        switch tier {
        case .high: .green
        case .moderate: .orange
        case .low: .secondary
        }
    }

    var body: some View {
        let summary = SnowUncertaintySummary(range: range, modelAgreementPct: modelAgreementPct)
        let color = tierColor(for: summary.confidenceTier)
        let badges = summary.exceedanceBadges(unit: unitSystem)

        CirqueGlassContainer(spacing: 6) {
            HStack(spacing: 8) {
                Label(summary.confidenceTier.label, systemImage: "chart.bar.xaxis")
                    .font(.caption.weight(.medium))
                    .foregroundStyle(color)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 3)
                    .cirqueGlassSurface(in: Capsule(), tint: color)

                ForEach(badges, id: \.self) { badge in
                    Text(badge)
                        .font(.caption.weight(.medium).monospacedDigit())
                        .foregroundStyle(.secondary)
                        .padding(.horizontal, 7)
                        .padding(.vertical, 3)
                        .cirqueGlassSurface(in: Capsule())
                }

                Spacer(minLength: 0)
            }
        }
        .accessibilityElement(children: .combine)
    }
}
