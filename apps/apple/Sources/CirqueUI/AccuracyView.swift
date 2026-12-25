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
                    if let live = store.liveVerificationSummary {
                        liveVerificationCard(live)
                    }
                    mlBenchmarksCard()
                    horizonChartCard(scorecard)
                    modelTableCard(scorecard)
                    notesCard(scorecard)
                } else if let live = store.liveVerificationSummary {
                    liveVerificationCard(live)
                    mlBenchmarksCard()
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

    private func liveVerificationCard(_ live: LiveVerificationSummary) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Label("Live D1 Verification", systemImage: "waveform.path.ecg")
                    .font(.headline)
                Spacer()
                Text("\(live.sampleCount.formatted()) samples")
                    .font(.caption.weight(.semibold))
                    .padding(.horizontal, 8)
                    .padding(.vertical, 4)
                    .background(Color.cyan.opacity(0.16), in: Capsule())
                    .foregroundStyle(.cyan)
            }

            if live.source == .empty || live.models.isEmpty {
                Text("Live verification rows will appear as D1 collects daily SNOTEL matches.")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
            } else {
                if let verifiedAt = live.lastVerifiedAt {
                    Text("Last verified: \(verifiedAt)")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }

                ForEach(live.models) { model in
                    VStack(alignment: .leading, spacing: 6) {
                        HStack {
                            Text(model.displayName)
                                .font(.subheadline.weight(.semibold))
                            Spacer()
                            Text("\(model.sampleCount.formatted()) events")
                                .font(.caption2)
                                .foregroundStyle(.secondary)
                        }
                        HStack(spacing: 14) {
                            metricBadge("MAE", store.formatSnow(model.maeCm))
                            metricBadge("CRPS", store.formatSnow(model.crpsCm))
                            metricBadge(
                                "80% Cov",
                                model.coverage80pct.map { "\(Int(($0 * 100).rounded()))%" } ?? "—"
                            )
                            metricBadge("Brier 12\"", String(format: "%.3f", model.brier12in))
                        }
                    }
                    .padding(12)
                    .background(Color.primary.opacity(0.04), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                }

                if let edgeModels = live.edgeModels, !edgeModels.isEmpty {
                    liveBreakdownSection(title: "Edge Models", items: edgeModels)
                }

                if let regions = live.regions, !regions.isEmpty {
                    liveBreakdownSection(title: "Regional Breakdown", items: regions)
                }
            }
        }
        .padding(16)
        .cirqueGlassCard(cornerRadius: 18)
    }

    private func liveBreakdownSection(title: String, items: [LiveVerificationBreakdown]) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(title)
                .font(.caption.weight(.semibold))
                .foregroundStyle(.secondary)

            ForEach(items) { item in
                HStack {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(item.label)
                            .font(.caption.weight(.semibold))
                        Text("\(item.sampleCount.formatted()) events")
                            .font(.caption2)
                            .foregroundStyle(.secondary)
                    }
                    Spacer()
                    HStack(spacing: 12) {
                        metricBadge("MAE", store.formatSnow(item.maeCm))
                        metricBadge("CRPS", store.formatSnow(item.crpsCm))
                        metricBadge(
                            "80% Cov",
                            item.coverage80pct.map { "\(Int(($0 * 100).rounded()))%" } ?? "—"
                        )
                    }
                }
                .padding(.vertical, 4)
            }
        }
    }

    private func mlBenchmarksCard() -> some View {
        VStack(alignment: .leading, spacing: 12) {
            Label("Holdout ML Benchmarks", systemImage: "cpu")
                .font(.headline)

            benchmarkRow(
                title: "Cirque-3.0 CONUS",
                subtitle: "3 km HRRR + Mondrian (506-Stn 2025–26)",
                badge: "US",
                tint: .cyan,
                metrics: [
                    ("CRPS", "2.70 cm"),
                    ("MAE", "4.29 cm"),
                    ("80% Cov", "80.4%")
                ]
            )

            benchmarkRow(
                title: "Cirque-3.0 Global",
                subtitle: "286-Station ARCO-ERA5 (Global 5-Region)",
                badge: "Global",
                tint: .indigo,
                metrics: [
                    ("CRPS", "3.15 cm"),
                    ("MAE", "4.75 cm"),
                    ("80% Cov", "81.6%")
                ]
            )

            DisclosureGroup("Reading the metrics") {
                VStack(alignment: .leading, spacing: 6) {
                    Text("• CRPS & MAE: Range accuracy and average miss in cm (lower is better).")
                    Text("• 80% Cov: How often real snowfall lands inside our p10–p90 range (target 80%).")
                    Text("• Unseen 2025–26 Holdout: Cirque-3.0 CONUS scores 2.70 cm CRPS (4.29 cm MAE) vs 5.76 cm CRPS (7.19 cm MAE) for raw NOAA HRRR 3 km.")
                    Text("• Global 5-Region: Cirque-3.0 Global calibrates 286 stations across North America, Europe, Japan, and the Southern Hemisphere.")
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
        let unit = store.unitSystem
        let axisLabel = "MAE (\(CirqueUnits.snowUnitLabel(unit)))"

        return VStack(alignment: .leading, spacing: 12) {
            Label("MAE by Forecast Horizon (Lower is Better)", systemImage: "chart.bar.xaxis")
                .font(.headline)

            Chart {
                ForEach(scorecard.horizons) { horizon in
                    BarMark(
                        x: .value("Horizon", "\(horizon.horizonHours)h"),
                        y: .value("MAE", CirqueUnits.snowValue(horizon.cirqueMaeCm, unit: unit))
                    )
                    .position(by: .value("Model", "Cirque ML"))
                    .foregroundStyle(Color.cyan)

                    BarMark(
                        x: .value("Horizon", "\(horizon.horizonHours)h"),
                        y: .value("MAE", CirqueUnits.snowValue(horizon.nwsMaeCm, unit: unit))
                    )
                    .position(by: .value("Model", "NWS Blend"))
                    .foregroundStyle(Color.indigo)

                    BarMark(
                        x: .value("Horizon", "\(horizon.horizonHours)h"),
                        y: .value("MAE", CirqueUnits.snowValue(horizon.rawNwpMaeCm, unit: unit))
                    )
                    .position(by: .value("Model", "Raw NWP"))
                    .foregroundStyle(Color.secondary.opacity(0.6))
                }
            }
            .chartYAxisLabel(axisLabel)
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
                        metricBadge("MAE", store.formatSnow(model.maeCm))
                        metricBadge("RMSE", store.formatSnow(model.rmseCm))
                        metricBadge("Bias", (model.biasCm > 0 ? "+" : "") + store.formatSnow(model.biasCm))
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
