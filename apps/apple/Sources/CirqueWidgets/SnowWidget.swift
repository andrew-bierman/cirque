import CirqueCore
import SwiftUI
import WidgetKit

public struct SnowWidgetEntry: TimelineEntry, Sendable {
    public let date: Date
    public let content: SnowWidgetContent

    public init(date: Date, content: SnowWidgetContent) {
        self.date = date
        self.content = content
    }

    init(_ entry: SnowWidgetTimelineEntry) {
        self.init(date: entry.date, content: entry.content)
    }
}

private final class SendableCompletionBox<Value>: @unchecked Sendable {
    let call: (Value) -> Void

    init(_ call: @escaping (Value) -> Void) {
        self.call = call
    }
}

/// WidgetKit adapter. `SnowWidgetTimelineLoader` in CirqueCore decides what is shown and when.
public struct SnowWidgetProvider: TimelineProvider {
    public init() {}

    public func placeholder(in context: Context) -> SnowWidgetEntry {
        SnowWidgetEntry(date: Date(), content: .placeholder)
    }

    public func getSnapshot(in context: Context, completion: @escaping (SnowWidgetEntry) -> Void) {
        if context.isPreview {
            // The widget gallery previews the design, so it gets readable sample data.
            completion(SnowWidgetEntry(date: Date(), content: .gallerySample()))
            return
        }
        let completionBox = SendableCompletionBox(completion)
        Task {
            completionBox.call(SnowWidgetEntry(await SnowWidgetTimelineLoader().loadSnapshot()))
        }
    }

    public func getTimeline(in context: Context, completion: @escaping (Timeline<SnowWidgetEntry>) -> Void) {
        let completionBox = SendableCompletionBox(completion)
        Task {
            let timeline = await SnowWidgetTimelineLoader().loadTimeline()
            completionBox.call(
                Timeline(entries: timeline.entries.map { SnowWidgetEntry($0) }, policy: .after(timeline.refreshAfter))
            )
        }
    }
}

public struct SnowWidgetEntryView: View {
    @Environment(\.widgetFamily) private var family
    public let entry: SnowWidgetEntry

    public init(entry: SnowWidgetEntry) {
        self.entry = entry
    }

    public var body: some View {
        familyView
            .redacted(reason: content.isPlaceholder ? .placeholder : [])
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(content.accessibilitySummary)
    }

    private var content: SnowWidgetContent { entry.content }

    /// Stands in for the snowflake where there is no room for the age label.
    private var statusSymbol: String {
        content.cachedAgeHours == nil ? "snowflake" : "clock.arrow.circlepath"
    }

    @ViewBuilder
    private var familyView: some View {
        switch family {
        case .accessoryCircular:
            accessoryCircularView
        case .accessoryInline:
            accessoryInlineView
        case .accessoryRectangular:
            accessoryView
        case .systemMedium:
            mediumView
        default:
            smallView
        }
    }

    private var smallView: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text(content.resortName)
                    .font(.caption.weight(.semibold))
                    .lineLimit(1)
                Spacer()
                Image(systemName: "snowflake")
                    .font(.caption)
                    .foregroundStyle(.cyan)
            }
            Spacer()
            Text(CirqueUnits.formatSnow(content.snow24hCm, unit: content.unitSystem))
                .font(.system(.title, design: .rounded, weight: .bold))
                .foregroundStyle(.cyan)
            Text("24h • \(content.bandTitle)")
                .font(.caption2)
                .foregroundStyle(.secondary)
            Text(String(format: "Score %.1f • %@", content.powderScore, content.snowQuality))
                .font(.caption2.weight(.medium))
                .lineLimit(1)
            if let ageLabel = content.ageLabel {
                Text(ageLabel)
                    .font(.caption2)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
            }
        }
        .containerBackground(.fill.tertiary, for: .widget)
    }

    private var mediumView: some View {
        HStack(spacing: 16) {
            VStack(alignment: .leading, spacing: 6) {
                Label(content.resortName, systemImage: "snowflake")
                    .font(.headline)
                    .foregroundStyle(.cyan)
                    .lineLimit(1)
                Text(content.headline)
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .lineLimit(2)
                Spacer()
                Text(String(format: "Powder Score %.1f/10 • %@", content.powderScore, content.snowQuality))
                    .font(.caption2.weight(.semibold))
                if let ageLabel = content.ageLabel {
                    Text(ageLabel)
                        .font(.caption2)
                        .foregroundStyle(.secondary)
                }
            }

            Divider()

            VStack(alignment: .trailing, spacing: 6) {
                Text("24h")
                    .font(.caption2)
                    .foregroundStyle(.secondary)
                Text(CirqueUnits.formatSnow(content.snow24hCm, unit: content.unitSystem))
                    .font(.title2.weight(.bold))
                    .foregroundStyle(.cyan)
                Text("48h: \(CirqueUnits.formatSnow(content.snow48hCm, unit: content.unitSystem))")
                    .font(.caption.weight(.medium))
            }
        }
        .containerBackground(.fill.tertiary, for: .widget)
    }

    private var accessoryView: some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack(spacing: 4) {
                Image(systemName: "snowflake")
                Text(content.resortName)
                    .font(.headline)
                    .lineLimit(1)
            }
            Text("24h \(CirqueUnits.formatSnow(content.snow24hCm, unit: content.unitSystem)) • 48h \(CirqueUnits.formatSnow(content.snow48hCm, unit: content.unitSystem))")
                .font(.caption)
                .monospacedDigit()
            // Only three lines fit, so the age takes the score line.
            Text(content.ageLabel ?? String(format: "Score %.1f • %@", content.powderScore, content.snowQuality))
                .font(.caption2)
                .foregroundStyle(.secondary)
                .lineLimit(1)
        }
        .containerBackground(.fill.tertiary, for: .widget)
    }

    private var accessoryCircularView: some View {
        Gauge(value: content.powderScore, in: 0...10) {
            Image(systemName: statusSymbol)
        } currentValueLabel: {
            Text(CirqueUnits.formatSnow(content.snow24hCm, unit: content.unitSystem, decimals: 0))
                .monospacedDigit()
        }
        .gaugeStyle(.accessoryCircular)
        .containerBackground(.fill.tertiary, for: .widget)
    }

    private var accessoryInlineView: some View {
        let snow = CirqueUnits.formatSnow(content.snow24hCm, unit: content.unitSystem, decimals: 0)
        let age = content.compactAgeLabel.map { " • \($0)" } ?? ""
        return Label("\(content.resortName): \(snow)\(age)", systemImage: statusSymbol)
            .containerBackground(.fill.tertiary, for: .widget)
    }
}

@main
public struct CirqueSnowWidget: Widget {
    public let kind = "CirqueSnowWidget"

    public init() {}

    public var body: some WidgetConfiguration {
        StaticConfiguration(kind: kind, provider: SnowWidgetProvider()) { entry in
            SnowWidgetEntryView(entry: entry)
        }
        .configurationDisplayName("Cirque Snow Report")
        .description("Live 24h & 48h consensus snowfall and powder score.")
        #if os(watchOS)
        .supportedFamilies([.accessoryCircular, .accessoryRectangular, .accessoryInline])
        #elseif os(iOS)
        .supportedFamilies([.systemSmall, .systemMedium, .accessoryCircular, .accessoryRectangular, .accessoryInline])
        #else
        .supportedFamilies([.systemSmall, .systemMedium])
        #endif
    }
}
