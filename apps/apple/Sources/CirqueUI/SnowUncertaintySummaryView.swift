import CirqueCore
import SwiftUI

struct SnowUncertaintySummaryView: View, Equatable {
    let range: SnowRange
    let modelAgreementPct: Double
    let unitSystem: UnitSystem
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    nonisolated static func == (lhs: Self, rhs: Self) -> Bool {
        lhs.range == rhs.range && lhs.modelAgreementPct == rhs.modelAgreementPct && lhs.unitSystem == rhs.unitSystem
    }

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

        // Side by side, the chips break words a few letters at a time at accessibility sizes.
        let layout = dynamicTypeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 6))
            : AnyLayout(HStackLayout(spacing: 8))

        CirqueGlassContainer(spacing: 6) {
            layout {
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

                if !dynamicTypeSize.isAccessibilitySize { Spacer(minLength: 0) }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("snow-uncertainty")
    }
}
