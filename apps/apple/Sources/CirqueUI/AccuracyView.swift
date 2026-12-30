import Charts
import CirqueCore
import SwiftUI

public struct AccuracyView: View {
    @Bindable private var store: ResortStore
    @State private var showMetricGlossary = false

    public init(store: ResortStore) {
        self.store = store
    }

    public var body: some View {
        List {
            if store.isAccuracySample || store.isLiveVerificationSample {
                Section {
                    Label("Sample data, not current results", systemImage: "exclamationmark.triangle")
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                }
            }
            if let scorecard = store.accuracyScorecard {
                overviewSection(scorecard)
                plainEnglishSection(scorecard)
                if let live = store.liveVerificationSummary {
                    liveVerificationSections(live)
                }
                mlBenchmarksSection
                horizonChartSection(scorecard)
                modelMetricsSection(scorecard)
                notesSection(scorecard)
            } else if let live = store.liveVerificationSummary {
                liveVerificationSections(live)
                mlBenchmarksSection
            }
        }
        #if os(iOS)
        .listStyle(.insetGrouped)
        #else
        .listStyle(.inset)
        #endif
        .overlay {
            if store.accuracyScorecard == nil, store.liveVerificationSummary == nil {
                ContentUnavailableView(
                    "No Verification Data",
                    systemImage: "chart.line.uptrend.xyaxis",
                    description: Text("Accuracy metrics appear once the scorecard loads.")
                )
            }
        }
        .navigationTitle("Verification & Accuracy")
        #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        #endif
        .refreshable {
            await store.loadInitialData()
        }
    }

    private func overviewSection(_ scorecard: AccuracyScorecard) -> some View {
        Section {
            VStack(alignment: .leading, spacing: 4) {
                Text(scorecard.benchmarkName)
                    .font(.headline)
                Text(scorecard.evaluationPeriod)
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
            }
            LabeledContent("Reference", value: scorecard.referenceStation)
            if scorecard.powderBenchCompatible {
                Label("SNOTEL Verified", systemImage: "checkmark.seal.fill")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(.green)
                    .padding(.horizontal, 9)
                    .padding(.vertical, 4)
                    .cirqueGlassSurface(in: Capsule(), tint: .green)
            }
        }
    }

    private func plainEnglishSection(_ scorecard: AccuracyScorecard) -> some View {
        let cirqueModel = scorecard.models.first { $0.category == .cirqueML } ?? scorecard.models.first
        let h24 = scorecard.horizons.first { $0.horizonHours == 24 } ?? scorecard.horizons.first

        return Section("How Cirque Measures Up") {
            if let cirqueModel {
                let typicalError = CirqueUnits.formatSnow(cirqueModel.maeCm, unit: store.unitSystem)
                Text(
                    "Raw weather models miss mountain storms because their grids flatten steep peaks and assume a flat 10:1 snow ratio. Cirque's ML ensemble learns from real SNOTEL and station observations—keeping typical forecast error within \(typicalError) across \(cirqueModel.sampleCount.formatted()) verified events."
                )
            } else {
                Text(
                    "Cirque calibrates raw weather models against real SNOTEL and station observations so mountain snowfall totals and snow quality match what actually falls on the hill."
                )
            }

            if let h24 {
                Label(
                    "\(Int(h24.improvementPct.rounded()))% lower 24h snowfall error than raw global weather models.",
                    systemImage: "target"
                )
            }
            Label(
                "Predicts snow density (SLR) so you know if a storm is light blower powder or wet cement.",
                systemImage: "snowflake"
            )
            Label(
                "Full technical scorecard, horizon breakdown, and station metrics follow below.",
                systemImage: "chart.bar.doc.horizontal"
            )
        }
    }

    @ViewBuilder
    private func liveVerificationSections(_ live: LiveVerificationSummary) -> some View {
        let hasRows = live.source != .empty && !live.models.isEmpty

        Section("Live D1 Verification") {
            LabeledContent("Samples", value: live.sampleCount.formatted())

            if hasRows {
                if let verifiedAt = live.lastVerifiedAt {
                    LabeledContent("Last verified", value: VerificationTimestamp.display(verifiedAt))
                }
                ForEach(live.models) { model in
                    AccuracyMetricsRow(
                        title: model.displayName,
                        subtitle: nil,
                        detail: "\(model.sampleCount.formatted()) events",
                        metrics: [
                            Metric(label: "MAE", value: store.formatSnow(model.maeCm)),
                            Metric(label: "CRPS", value: store.formatSnow(model.crpsCm)),
                            Metric(label: "80% Cov", value: coverageText(model.coverage80pct)),
                            Metric(label: "Brier 12\"", value: String(format: "%.3f", model.brier12in))
                        ]
                    )
                    .equatable()
                }
            } else {
                Text("Live verification rows will appear as D1 collects daily SNOTEL and station matches.")
                    .foregroundStyle(.secondary)
            }
        }

        if hasRows {
            if let edgeModels = live.edgeModels, !edgeModels.isEmpty {
                breakdownSection(title: "Edge Models", items: edgeModels)
            }
            if let regions = live.regions, !regions.isEmpty {
                breakdownSection(title: "Regional Breakdown", items: regions)
            }
        }
    }

    private func breakdownSection(title: String, items: [LiveVerificationBreakdown]) -> some View {
        Section(title) {
            ForEach(items) { item in
                AccuracyMetricsRow(
                    title: item.label,
                    subtitle: nil,
                    detail: "\(item.sampleCount.formatted()) events",
                    metrics: [
                        Metric(label: "MAE", value: store.formatSnow(item.maeCm)),
                        Metric(label: "CRPS", value: store.formatSnow(item.crpsCm)),
                        Metric(label: "80% Cov", value: coverageText(item.coverage80pct))
                    ]
                )
                .equatable()
            }
        }
    }

    private var mlBenchmarksSection: some View {
        let unitLabel = CirqueUnits.snowUnitLabel(store.unitSystem)

        return Section("Holdout ML Benchmarks") {
            AccuracyMetricsRow(
                title: "Cirque-3.0 CONUS",
                subtitle: "3 km HRRR + Mondrian (506-Stn 2025–26)",
                detail: "US",
                metrics: [
                    Metric(label: "CRPS", value: store.formatSnow(2.70, decimals: 2)),
                    Metric(label: "MAE", value: store.formatSnow(4.29, decimals: 2)),
                    Metric(label: "80% Cov", value: "80.4%")
                ]
            )
            .equatable()

            AccuracyMetricsRow(
                title: "Cirque-3.0 Global",
                subtitle: "286-Station ARCO-ERA5 (Global 5-Region)",
                detail: "Global",
                metrics: [
                    Metric(label: "CRPS", value: store.formatSnow(3.15, decimals: 2)),
                    Metric(label: "MAE", value: store.formatSnow(4.75, decimals: 2)),
                    Metric(label: "80% Cov", value: "81.6%")
                ]
            )
            .equatable()

            DisclosureGroup("Reading the metrics", isExpanded: $showMetricGlossary) {
                Group {
                    Text("CRPS & MAE: Range accuracy and average miss in \(unitLabel) (lower is better).")
                    Text("80% Cov: How often real snowfall lands inside our p10–p90 range (target 80%).")
                    Text(
                        CirqueUnits.formatText(
                            "Unseen 2025–26 Holdout: Cirque-3.0 CONUS scores 2.70 cm CRPS (4.29 cm MAE) vs 5.76 cm CRPS (7.19 cm MAE) for raw NOAA HRRR 3 km.",
                            unit: store.unitSystem
                        )
                    )
                    Text("Global 5-Region: Cirque-3.0 Global calibrates 286 stations across North America, Europe, Japan, and the Southern Hemisphere.")
                    Text("SNOTEL QC (WTEQ vs SNWD): Snow pillows verify liquid mass separately from ultrasonic depth (median 8.57:1 SLR).")
                    Text("700 hPa DGZ: ~10,000 ft storm layer (-12°C to -18°C) that grows light flakes.")
                }
                .font(.footnote)
                .foregroundStyle(.secondary)
            }
            .sensoryFeedback(.selection, trigger: showMetricGlossary)
        }
    }

    private func horizonChartSection(_ scorecard: AccuracyScorecard) -> some View {
        let unit = store.unitSystem
        let rows = scorecard.horizons.map { horizon in
            HorizonMAERow(
                id: horizon.id,
                label: "\(horizon.horizonHours)h",
                cirqueValue: CirqueUnits.snowValue(horizon.cirqueMaeCm, unit: unit),
                nwsValue: CirqueUnits.snowValue(horizon.nwsMaeCm, unit: unit),
                rawValue: CirqueUnits.snowValue(horizon.rawNwpMaeCm, unit: unit),
                cirqueText: store.formatSnow(horizon.cirqueMaeCm),
                nwsText: store.formatSnow(horizon.nwsMaeCm),
                rawText: store.formatSnow(horizon.rawNwpMaeCm),
                improvementPct: Int(horizon.improvementPct.rounded())
            )
        }

        return Section("MAE by Forecast Horizon (Lower is Better)") {
            HorizonMAEChartCard(
                axisLabel: "MAE (\(CirqueUnits.snowUnitLabel(unit)))",
                rows: rows
            )
            .equatable()
        }
    }

    private func modelMetricsSection(_ scorecard: AccuracyScorecard) -> some View {
        Section("Model Verification Metrics") {
            ForEach(scorecard.models) { model in
                AccuracyMetricsRow(
                    title: model.displayName,
                    subtitle: nil,
                    detail: model.category.displayName,
                    metrics: [
                        Metric(label: "MAE", value: store.formatSnow(model.maeCm)),
                        Metric(label: "RMSE", value: store.formatSnow(model.rmseCm)),
                        Metric(label: "Bias", value: (model.biasCm > 0 ? "+" : "") + store.formatSnow(model.biasCm)),
                        Metric(label: "SLR MAE", value: String(format: "%.1f", model.slrMae)),
                        Metric(label: "Skill", value: String(format: "%+.0f%%", model.skillScoreVsRaw * 100))
                    ]
                )
                .equatable()
            }
        }
    }

    private func notesSection(_ scorecard: AccuracyScorecard) -> some View {
        Section("Methodology Notes") {
            ForEach(scorecard.notes, id: \.self) { note in
                Text(CirqueUnits.formatText(note, unit: store.unitSystem))
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            }
        }
    }

    private func coverageText(_ coverage: Double?) -> String {
        coverage.map { "\(Int(($0 * 100).rounded()))%" } ?? "—"
    }
}

private struct Metric: Identifiable, Equatable, Sendable {
    let label: String
    let value: String

    var id: String { label }
}

private struct AccuracyMetricsRow: View, Equatable {
    let title: String
    let subtitle: String?
    let detail: String
    let metrics: [Metric]

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .firstTextBaseline) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(title)
                        .font(.headline)
                    if let subtitle {
                        Text(subtitle)
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                }
                Spacer()
                Text(detail)
                    .font(.subheadline.monospacedDigit())
                    .foregroundStyle(.secondary)
            }

            // Side by side when the metrics fit; one per line on narrow widths or large type.
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 14) {
                    ForEach(metrics) { metric in
                        VStack(alignment: .leading, spacing: 2) {
                            Text(metric.label)
                                .font(.caption)
                                .foregroundStyle(.secondary)
                            Text(metric.value)
                                .font(.subheadline.monospacedDigit())
                        }
                        .lineLimit(1)
                    }
                }
                VStack(alignment: .leading, spacing: 4) {
                    ForEach(metrics) { metric in
                        LabeledContent(metric.label, value: metric.value)
                            .font(.subheadline.monospacedDigit())
                    }
                }
            }
        }
        .accessibilityElement(children: .combine)
    }
}

private struct HorizonMAERow: Identifiable, Equatable, Sendable {
    let id: Int
    let label: String
    let cirqueValue: Double
    let nwsValue: Double
    let rawValue: Double
    let cirqueText: String
    let nwsText: String
    let rawText: String
    let improvementPct: Int
}

private struct HorizonMAEChartCard: View, Equatable {
    let axisLabel: String
    let rows: [HorizonMAERow]

    @State private var selectedHorizon: String?

    nonisolated static func == (lhs: Self, rhs: Self) -> Bool {
        lhs.axisLabel == rhs.axisLabel && lhs.rows == rhs.rows
    }

    private var selectedRow: HorizonMAERow? {
        guard let selectedHorizon else { return nil }
        return rows.first { $0.label == selectedHorizon }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            if let selected = selectedRow {
                HStack(spacing: 10) {
                    Text(selected.label)
                        .font(.caption.weight(.bold).monospacedDigit())
                    Text("ML \(selected.cirqueText)")
                        .font(.caption.weight(.semibold).monospacedDigit())
                        .foregroundStyle(.cyan)
                    Text("NWS \(selected.nwsText)")
                        .font(.caption.monospacedDigit())
                        .foregroundStyle(.indigo)
                    Spacer(minLength: 4)
                    Text("-\(selected.improvementPct)% vs Raw")
                        .font(.caption2.weight(.semibold).monospacedDigit())
                        .foregroundStyle(.green)
                    Button("Clear", systemImage: "xmark.circle.fill") {
                        selectedHorizon = nil
                    }
                    .labelStyle(.iconOnly)
                    .buttonStyle(.plain)
                    .font(.caption)
                    .foregroundStyle(.secondary)
                }
                .padding(.horizontal, 10)
                .padding(.vertical, 6)
                .cirqueGlassSurface(in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            }

            Chart {
                ForEach(rows) { horizon in
                    BarMark(
                        x: .value("Horizon", horizon.label),
                        y: .value("MAE", horizon.cirqueValue)
                    )
                    .position(by: .value("Model", "Cirque ML"))
                    .foregroundStyle(Color.cyan)

                    BarMark(
                        x: .value("Horizon", horizon.label),
                        y: .value("MAE", horizon.nwsValue)
                    )
                    .position(by: .value("Model", "NWS Blend"))
                    .foregroundStyle(Color.indigo)

                    BarMark(
                        x: .value("Horizon", horizon.label),
                        y: .value("MAE", horizon.rawValue)
                    )
                    .position(by: .value("Model", "Raw NWP"))
                    .foregroundStyle(Color.secondary.opacity(0.6))

                    if selectedHorizon == horizon.label {
                        RuleMark(x: .value("Selected", horizon.label))
                            .foregroundStyle(Color.cyan.opacity(0.45))
                            .lineStyle(StrokeStyle(lineWidth: 1, dash: [3, 3]))
                    }
                }
            }
            .chartXSelection(value: $selectedHorizon)
            .chartYAxisLabel(axisLabel)
            .frame(height: 210)
            .padding(.vertical, 4)
            .sensoryFeedback(.selection, trigger: selectedHorizon)
        }
    }
}
