import Charts
import CirqueCore
import SwiftUI

public struct AccuracyView: View {
    @Bindable private var store: ResortStore

    public init(store: ResortStore) {
        self.store = store
    }

    public var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                if let scorecard = store.accuracyScorecard {
                    headerCard(scorecard)
                    horizonChartCard(scorecard)
                    modelTableCard(scorecard)
                    notesCard(scorecard)
                } else {
                    ContentUnavailableView(
                        "No Verification Data",
                        systemImage: "chart.line.uptrend.xyaxis",
                        description: Text("Accuracy metrics will appear once the scorecard is loaded.")
                    )
                }
            }
            .padding()
        }
        .navigationTitle("Verification & Accuracy")
        #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        #endif
        .refreshable {
            await store.loadInitialData()
        }
    }

    private func headerCard(_ scorecard: AccuracyScorecard) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text(scorecard.benchmarkName)
                    .font(.headline)
                Spacer()
                if scorecard.powderBenchCompatible {
                    Label("PowderBench", systemImage: "checkmark.seal.fill")
                        .font(.caption.weight(.semibold))
                        .padding(.horizontal, 8)
                        .padding(.vertical, 4)
                        .background(Color.green.opacity(0.16), in: Capsule())
                        .foregroundStyle(.green)
                }
            }
            Text(scorecard.evaluationPeriod)
                .font(.subheadline)
                .foregroundStyle(.secondary)
            Text("Reference: \(scorecard.referenceStation)")
                .font(.caption)
                .foregroundStyle(.secondary)
        }
        .padding(16)
        .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
    }

    private func horizonChartCard(_ scorecard: AccuracyScorecard) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            Label("MAE by Forecast Horizon (Lower is Better)", systemImage: "chart.bar.xaxis")
                .font(.headline)

            Chart {
                ForEach(scorecard.horizons) { horizon in
                    BarMark(
                        x: .value("Horizon", "\(horizon.horizonHours)h"),
                        y: .value("MAE (cm)", horizon.cirqueMaeCm)
                    )
                    .position(by: .value("Model", "Cirque ML"))
                    .foregroundStyle(Color.cyan)

                    BarMark(
                        x: .value("Horizon", "\(horizon.horizonHours)h"),
                        y: .value("MAE (cm)", horizon.nwsMaeCm)
                    )
                    .position(by: .value("Model", "NWS Blend"))
                    .foregroundStyle(Color.indigo)

                    BarMark(
                        x: .value("Horizon", "\(horizon.horizonHours)h"),
                        y: .value("MAE (cm)", horizon.rawNwpMaeCm)
                    )
                    .position(by: .value("Model", "Raw NWP"))
                    .foregroundStyle(Color.secondary.opacity(0.6))
                }
            }
            .chartYAxisLabel("MAE (cm)")
            .frame(height: 210)
        }
        .padding(16)
        .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
    }

    private func modelTableCard(_ scorecard: AccuracyScorecard) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            Label("Model Verification Metrics", systemImage: "list.bullet.rectangle")
                .font(.headline)

            ForEach(scorecard.models) { model in
                VStack(alignment: .leading, spacing: 6) {
                    HStack {
                        Text(model.displayName)
                            .font(.subheadline.weight(.semibold))
                        Spacer()
                        Text(model.category.displayName)
                            .font(.caption2.weight(.semibold))
                            .padding(.horizontal, 8)
                            .padding(.vertical, 3)
                            .background(
                                (model.category == .cirqueML ? Color.cyan : Color.secondary).opacity(0.16),
                                in: Capsule()
                            )
                    }

                    HStack(spacing: 14) {
                        metricBadge("MAE", String(format: "%.1f cm", model.maeCm))
                        metricBadge("RMSE", String(format: "%.1f cm", model.rmseCm))
                        metricBadge("Bias", String(format: "%+.1f cm", model.biasCm))
                        metricBadge("SLR MAE", String(format: "%.1f", model.slrMae))
                        metricBadge("Skill", String(format: "%+.0f%%", model.skillScoreVsRaw * 100))
                    }
                }
                .padding(12)
                .background(Color.primary.opacity(0.04), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            }
        }
        .padding(16)
        .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
    }

    private func metricBadge(_ label: String, _ value: String) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(label)
                .font(.caption2)
                .foregroundStyle(.secondary)
            Text(value)
                .font(.caption.weight(.semibold))
        }
    }

    private func notesCard(_ scorecard: AccuracyScorecard) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Label("Methodology Notes", systemImage: "doc.text")
                .font(.headline)

            ForEach(scorecard.notes, id: \.self) { note in
                Text("• \(note)")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
        }
        .padding(16)
        .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
    }
}
