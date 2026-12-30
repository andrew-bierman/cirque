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

    private var summary: SnowUncertaintySummary {
        SnowUncertaintySummary(range: range, modelAgreementPct: modelAgreementPct)
    }

    private var tierColor: Color {
        switch summary.confidenceTier {
        case .high: .green
        case .moderate: .orange
        case .low: .secondary
        }
    }

    var body: some View {
        let badges = summary.exceedanceBadges(unit: unitSystem)

        CirqueGlassContainer(spacing: 6) {
            HStack(spacing: 8) {
                Label(summary.confidenceTier.label, systemImage: "chart.bar.xaxis")
                    .font(.caption.weight(.medium))
                    .foregroundStyle(tierColor)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 3)
                    .cirqueGlassSurface(in: Capsule(), tint: tierColor)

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
