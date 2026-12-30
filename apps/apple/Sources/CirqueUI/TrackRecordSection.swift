import Charts
import CirqueCore
import SwiftUI

/// Recent 24-hour forecasts for one mountain beside the snow that then fell.
struct TrackRecordSection: View {
    let state: TrackRecordState
    let unit: UnitSystem
    let retry: () -> Void

    @State private var isListExpanded = false
    @State private var selectedDayLabel: String?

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
                    .cirqueGlassButtonStyle()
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

        if let metrics = TrackRecordMetrics(days: record.days) {
            Label(metrics.summaryBadge(unit: unit), systemImage: "checkmark.seal.fill")
                .font(.caption.weight(.semibold).monospacedDigit())
                .foregroundStyle(.cyan)
                .padding(.horizontal, 10)
                .padding(.vertical, 5)
                .cirqueGlassSurface(in: Capsule(), tint: .cyan)
        }

        if !record.days.isEmpty {
            let chronological = Array(record.days.reversed())
            let selectedDay = selectedDayLabel.flatMap { label in
                chronological.first { $0.shortDate() == label }
            }

            if let day = selectedDay {
                TrackRecordScrubInspector(
                    dateLabel: day.shortDate(),
                    expectedText: "Exp \(CirqueUnits.formatSnow(day.p50Cm, unit: unit))",
                    observedText: "\(record.truth.observedLabel) \(CirqueUnits.formatSnow(day.observedCm, unit: unit))",
                    isInRange: day.isInRange
                )
                .equatable()
            }

            chart(record, days: chronological)

            DisclosureGroup("Day by Day", isExpanded: $isListExpanded) {
                VStack(alignment: .leading, spacing: 8) {
                    ForEach(record.days) { day in
                        TrackRecordDayRow(
                            dateLabel: day.shortDate(),
                            summaryText: day.summary(truth: record.truth, unit: unit)
                        )
                        .equatable()
                    }
                }
                .padding(.top, 4)
            }
            .font(.subheadline)
            .sensoryFeedback(.selection, trigger: isListExpanded)
            .accessibilityIdentifier("track-record-days")
        }

        Text(record.truthNote)
            .font(.caption)
            .foregroundStyle(.secondary)
    }

    private func chart(_ record: TrackRecordResponse, days: [TrackRecordDay]) -> some View {
        let observed = record.truth.observedLabel
        let snow = { (cm: Double) in CirqueUnits.snowValue(cm, unit: unit) }

        return Chart(days) { day in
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

            if selectedDayLabel == date {
                RuleMark(x: .value("Selected", date))
                    .foregroundStyle(Color.cyan.opacity(0.55))
                    .lineStyle(StrokeStyle(lineWidth: 1, dash: [3, 3]))
            }
        }
        .chartXSelection(value: $selectedDayLabel)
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
        .sensoryFeedback(.selection, trigger: selectedDayLabel)
    }
}

private struct TrackRecordScrubInspector: View, Equatable {
    let dateLabel: String
    let expectedText: String
    let observedText: String
    let isInRange: Bool

    var body: some View {
        HStack(spacing: 10) {
            Text(dateLabel)
                .font(.caption.weight(.bold))
            Text(expectedText)
                .font(.caption.weight(.semibold).monospacedDigit())
                .foregroundStyle(.blue)
            Text(observedText)
                .font(.caption.weight(.semibold).monospacedDigit())
            Spacer(minLength: 4)
            Image(systemName: isInRange ? "checkmark.circle.fill" : "exclamationmark.circle.fill")
                .font(.caption)
                .foregroundStyle(isInRange ? .green : .orange)
                .accessibilityLabel(isInRange ? "Within forecast range" : "Outside forecast range")
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 6)
        .cirqueGlassSurface(in: RoundedRectangle(cornerRadius: 10, style: .continuous))
    }
}

private struct TrackRecordDayRow: View, Equatable {
    let dateLabel: String
    let summaryText: String

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Divider()
            VStack(alignment: .leading, spacing: 2) {
                Text(dateLabel)
                    .font(.caption.weight(.semibold))
                Text(summaryText)
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            .accessibilityElement(children: .combine)
        }
    }
}
