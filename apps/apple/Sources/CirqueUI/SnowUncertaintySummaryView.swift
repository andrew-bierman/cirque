import CirqueCore
import SwiftUI

struct SnowUncertaintySummaryView: View {
    let range: SnowRange
    let modelAgreementPct: Double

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
        HStack(spacing: 8) {
            Label(summary.confidenceTier.label, systemImage: "chart.bar.xaxis")
                .font(.caption.weight(.medium))
                .foregroundStyle(tierColor)

            if summary.prob6InPct >= 10 {
                Text("6\"+ \(summary.prob6InPct)%")
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .monospacedDigit()
            }

            if summary.prob12InPct >= 10 {
                Text("12\"+ \(summary.prob12InPct)%")
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .monospacedDigit()
            }

            Spacer(minLength: 0)
        }
        .accessibilityElement(children: .combine)
    }
}
