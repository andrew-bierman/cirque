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
                    plainEnglishCard(scorecard)
                    mlBenchmarksCard()
                    horizonChartCard(scorecard)
                    modelTableCard(scorecard)
                    notesCard(scorecard)
                } else {
                    ContentUnavailableView(
                        "No Verification Data",
                        systemImage: "chart.line.uptrend.xyaxis",
                        description: Text("Accuracy metrics appear once the scorecard loads.")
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
                    Label("SNOTEL Verified", systemImage: "checkmark.seal.fill")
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
        .cirqueGlassCard(cornerRadius: 18)
    }

    private func plainEnglishCard(_ scorecard: AccuracyScorecard) -> some View {
        let cirqueModel = scorecard.models.first { $0.category == .cirqueML } ?? scorecard.models.first
        let h24 = scorecard.horizons.first { $0.horizonHours == 24 } ?? scorecard.horizons.first

        return VStack(alignment: .leading, spacing: 10) {
            Label("How Cirque Measures Up", systemImage: "checkmark.seal")
                .font(.headline)

            if let cirqueModel {
                let typicalError = CirqueUnits.formatSnow(cirqueModel.maeCm, unit: store.unitSystem)
                Text(
                    "Raw weather models miss mountain storms because their grids flatten steep peaks and assume a flat 10:1 snow ratio. Cirque's ML ensemble learns from real SNOTEL snow stakes—keeping typical forecast error within \(typicalError) across \(cirqueModel.sampleCount.formatted()) verified events."
                )
                .font(.subheadline)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
            } else {
                Text(
                    "Cirque calibrates raw weather models against real SNOTEL snow stakes so mountain snowfall totals and snow quality match what actually falls on the hill."
                )
                .font(.subheadline)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
            }

            VStack(alignment: .leading, spacing: 6) {
                if let h24 {
                    plainEnglishBullet(
                        icon: "target",
                        text: "\(Int(h24.improvementPct.rounded()))% lower 24h snowfall error than raw global weather models."
                    )
                }
                plainEnglishBullet(
                    icon: "snowflake",
                    text: "Predicts snow density (SLR) so you know if a storm is light blower powder or wet cement."
                )
                plainEnglishBullet(
                    icon: "chart.bar.doc.horizontal",
                    text: "Full technical scorecard, horizon breakdown, and SNOTEL metrics follow below."
                )
            }
        }
        .padding(16)
        .cirqueGlassCard(cornerRadius: 18)
    }

    private func plainEnglishBullet(icon: String, text: String) -> some View {
        HStack(alignment: .top, spacing: 8) {
            Image(systemName: icon)
                .font(.caption.weight(.semibold))
                .foregroundStyle(.cyan)
                .frame(width: 16, alignment: .center)
                .padding(.top, 2)
            Text(text)
                .font(.caption)
                .foregroundStyle(.primary.opacity(0.88))
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    private func mlBenchmarksCard() -> some View {
        VStack(alignment: .leading, spacing: 12) {
            Label("Holdout ML Benchmarks", systemImage: "cpu")
                .font(.headline)

            benchmarkRow(
                title: "CONUS v5 (Cirque-2.0)",
                subtitle: "3 km HRRR + Mondrian (2025/2026)",
                badge: "US",
                tint: .cyan,
                metrics: [
                    ("24h CRPS", "2.61 / 2.71 cm"),
                    ("MAE", "4.13 / 4.31 cm"),
                    ("80% Cov", "80.6%")
                ]
            )

            benchmarkRow(
                title: "Global v7 (Cirque-2.0)",
                subtitle: "5-Region ERA5 + Mondrian (24–72h)",
                badge: "Global",
                tint: .indigo,
                metrics: [
                    ("CRPS", "4.15 cm"),
                    ("MAE", "6.07 cm"),
                    ("80% Cov", "80.6%")
                ]
            )

            DisclosureGroup("Reading the metrics") {
                VStack(alignment: .leading, spacing: 6) {
                    Text("• CRPS & MAE: Range accuracy and average miss in cm (lower is better).")
                    Text("• 80% Cov: How often real snowfall lands inside our p10–p90 range (target 80%).")
                    Text("• Unseen 2025–26 & NOAA NBM: Cirque-2.0 scores 2.71 cm CRPS (11,654 storms) and beats operational NOAA NBM 2.5 km (3.22 vs 7.32 cm CRPS, p=7.4e-11) on 15 major storm days.")
                    Text("• Baselines: Beats Censored-Normal EMOS (2.79 / 3.00 cm) & LQR (2.66 / 2.85 cm) on date-clustered DM tests.")
                    Text("• SNOTEL QC (WTEQ vs SNWD): Snow pillows verify liquid mass separately from ultrasonic depth (median 8.57:1 SLR).")
                    Text("• 700 hPa DGZ: ~10,000 ft storm layer (-12°C to -18°C) that grows light flakes.")
                }
                .font(.caption)
                .foregroundStyle(.secondary)
                .padding(.top, 4)
            }
            .font(.caption.weight(.semibold))
        }
        .padding(16)
        .cirqueGlassCard(cornerRadius: 18)
    }

    private func benchmarkRow(
        title: String,
        subtitle: String,
        badge: String,
        tint: Color,
        metrics: [(String, String)]
    ) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .firstTextBaseline) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(title)
                        .font(.subheadline.weight(.semibold))
                    Text(subtitle)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
                Spacer()
                Text(badge)
                    .font(.caption2.weight(.semibold))
                    .padding(.horizontal, 8)
                    .padding(.vertical, 3)
                    .background(tint.opacity(0.16), in: Capsule())
                    .foregroundStyle(tint)
            }

            HStack(spacing: 16) {
                ForEach(metrics, id: \.0) { label, value in
                    metricBadge(label, value)
                }
            }
        }
        .padding(12)
        .background(Color.primary.opacity(0.04), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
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
        .cirqueGlassCard(cornerRadius: 18)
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
        .cirqueGlassCard(cornerRadius: 18)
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
        .cirqueGlassCard(cornerRadius: 18)
    }
}
