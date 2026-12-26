import Charts
import CirqueCore
import SwiftUI

/// Recent 24-hour forecasts for one mountain beside the snow that then fell.
struct TrackRecordSection: View {
    let state: TrackRecordState
    let unit: UnitSystem
    let retry: () -> Void

    @State private var isListExpanded = false

    private enum Series {
        static let range = "Forecast range"
        static let expected = "Expected"
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Label("Forecast Track Record", systemImage: "checklist")
                .font(.headline)
                .accessibilityAddTraits(.isHeader)

            switch state {
            case .loading:
                ProgressView("Loading past forecasts…")
                    .font(.caption)
            case .unavailable:
                Text("Past forecasts could not be loaded.")
                    .font(.caption)
                    .foregroundStyle(.secondary)
                Button("Retry", action: retry)
                    .accessibilityLabel("Retry loading past forecasts")
            case .loaded(let record):
                recordContent(record)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(16)
        .cirqueGlassCard(cornerRadius: 18)
    }

    @ViewBuilder
    private func recordContent(_ record: TrackRecordResponse) -> some View {
        Text(record.headline)
            .font(.subheadline.weight(.semibold))
            .accessibilityIdentifier("track-record-headline")

        if !record.days.isEmpty {
            chart(record)
            DisclosureGroup("Day by Day", isExpanded: $isListExpanded) {
                VStack(alignment: .leading, spacing: 8) {
                    ForEach(record.days) { day in
                        Divider()
                        VStack(alignment: .leading, spacing: 2) {
                            Text(day.shortDate())
                                .font(.caption.weight(.semibold))
                            Text(day.summary(truth: record.truth, unit: unit))
                                .font(.caption)
                                .foregroundStyle(.secondary)
                        }
                        .accessibilityElement(children: .combine)
                    }
                }
                .padding(.top, 4)
            }
            .font(.subheadline)
            .accessibilityIdentifier("track-record-days")
        }

        Text(record.truthNote)
            .font(.caption)
            .foregroundStyle(.secondary)
    }

    private func chart(_ record: TrackRecordResponse) -> some View {
        let observed = record.truth.observedLabel
        let snow = { (cm: Double) in CirqueUnits.snowValue(cm, unit: unit) }

        return Chart(Array(record.days.reversed())) { day in
            let date = day.shortDate()
            BarMark(
                x: .value("Day", date),
                yStart: .value("Low", snow(day.p10Cm)),
                yEnd: .value("High", snow(day.p90Cm)),
                width: .ratio(0.5)
            )
            .foregroundStyle(by: .value("Series", Series.range))
            .accessibilityLabel(date)
            .accessibilityValue(day.summary(truth: record.truth, unit: unit))

            PointMark(x: .value("Day", date), y: .value("Expected", snow(day.p50Cm)))
                .foregroundStyle(by: .value("Series", Series.expected))
                .symbol(by: .value("Series", Series.expected))
                .accessibilityHidden(true)

            PointMark(x: .value("Day", date), y: .value(observed, snow(day.observedCm)))
                .foregroundStyle(by: .value("Series", observed))
                .symbol(by: .value("Series", observed))
                .accessibilityHidden(true)
        }
        .chartForegroundStyleScale(
            domain: [Series.range, Series.expected, observed],
            range: [Color.cyan.opacity(0.35), Color.blue, Color.primary]
        )
        .chartSymbolScale(
            domain: [Series.range, Series.expected, observed],
            range: [BasicChartSymbolShape.square, .circle, .diamond]
        )
        .chartXAxis {
            AxisMarks { _ in
                AxisValueLabel(orientation: .verticalReversed)
            }
        }
        .chartYAxisLabel(unit == .imperial ? "inches" : "centimeters")
        .frame(height: 200)
    }
}
