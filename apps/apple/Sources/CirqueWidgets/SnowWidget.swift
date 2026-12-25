import CirqueCore
import SwiftUI
import WidgetKit

public struct SnowWidgetEntry: TimelineEntry, Sendable {
    public let date: Date
    public let resortName: String
    public let bandTitle: String
    public let snow24hCm: Double
    public let snow48hCm: Double
    public let powderScore: Double
    public let snowQuality: String
    public let headline: String
    public let unitSystem: UnitSystem
    /// True when the values are the bundled sample standing in after a failed fetch.
    /// The view redacts these so sample numbers are never read as a live forecast.
    public let isPlaceholder: Bool

    public init(
        date: Date,
        resortName: String,
        bandTitle: String,
        snow24hCm: Double,
        snow48hCm: Double,
        powderScore: Double,
        snowQuality: String,
        headline: String,
        unitSystem: UnitSystem = .imperial,
        isPlaceholder: Bool = false
    ) {
        self.date = date
        self.resortName = resortName
        self.bandTitle = bandTitle
        self.snow24hCm = snow24hCm
        self.snow48hCm = snow48hCm
        self.powderScore = powderScore
        self.snowQuality = snowQuality
        self.headline = headline
        self.unitSystem = unitSystem
        self.isPlaceholder = isPlaceholder
    }
}

private final class SendableCompletionBox<Value>: @unchecked Sendable {
    let call: (Value) -> Void

    init(_ call: @escaping (Value) -> Void) {
        self.call = call
    }
}

public struct SnowWidgetProvider: TimelineProvider {
    public init() {}

    public func placeholder(in context: Context) -> SnowWidgetEntry {
        Self.fallbackEntry()
    }

    public func getSnapshot(in context: Context, completion: @escaping (SnowWidgetEntry) -> Void) {
        // The widget gallery shows the snapshot, so it carries readable sample data, not redaction.
        completion(Self.fallbackEntry(isPlaceholder: false))
    }

    public func getTimeline(in context: Context, completion: @escaping (Timeline<SnowWidgetEntry>) -> Void) {
        let now = Date()
        let nextUpdate = Calendar.current.date(byAdding: .minute, value: 30, to: now) ?? now.addingTimeInterval(1800)
        let completionBox = SendableCompletionBox(completion)

        Task {
            let entry = await Self.fetchLiveOrFallbackEntry()
            let timeline = Timeline(entries: [entry], policy: .after(nextUpdate))
            completionBox.call(timeline)
        }
    }

    private static func fetchLiveOrFallbackEntry() async -> SnowWidgetEntry {
        let client = CirqueAPIClient()
        if let forecast = try? await client.fetchForecast(slug: "alta") {
            return entry(from: forecast)
        }
        return fallbackEntry()
    }

    private static func fallbackEntry(isPlaceholder: Bool = true) -> SnowWidgetEntry {
        if let forecast = try? CirqueFixtures.loadAltaForecast() {
            return entry(from: forecast, isPlaceholder: isPlaceholder)
        }
        return SnowWidgetEntry(
            date: Date(),
            resortName: "Alta Ski Area",
            bandTitle: "Mid",
            snow24hCm: 18.2,
            snow48hCm: 28.4,
            powderScore: 9.1,
            snowQuality: "Blower Powder",
            headline: "18 cm of cold-smoke Utah powder targeting Collins Mid.",
            isPlaceholder: isPlaceholder
        )
    }

    private static func entry(from forecast: ForecastResponse, isPlaceholder: Bool = false) -> SnowWidgetEntry {
        let mid = forecast.bands.mid
        return SnowWidgetEntry(
            date: Date(),
            resortName: forecast.resortName,
            bandTitle: ElevationBandKey.mid.title,
            snow24hCm: mid.snow24h.p50Cm,
            snow48hCm: mid.snow48h.p50Cm,
            powderScore: mid.powderScore,
            snowQuality: mid.snowQuality.displayName,
            headline: forecast.briefing.headline,
            isPlaceholder: isPlaceholder
        )
    }
}

public struct SnowWidgetEntryView: View {
    @Environment(\.widgetFamily) private var family
    public let entry: SnowWidgetEntry

    public init(entry: SnowWidgetEntry) {
        self.entry = entry
    }

    public var body: some View {
        content
            .redacted(reason: entry.isPlaceholder ? .placeholder : [])
    }

    @ViewBuilder
    private var content: some View {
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
                Text(entry.resortName)
                    .font(.caption.weight(.semibold))
                    .lineLimit(1)
                Spacer()
                Image(systemName: "snowflake")
                    .font(.caption)
                    .foregroundStyle(.cyan)
            }
            Spacer()
            Text(CirqueUnits.formatSnow(entry.snow24hCm, unit: entry.unitSystem))
                .font(.system(.title, design: .rounded, weight: .bold))
                .foregroundStyle(.cyan)
            Text("24h • \(entry.bandTitle)")
                .font(.caption2)
                .foregroundStyle(.secondary)
            Text(String(format: "Score %.1f • %@", entry.powderScore, entry.snowQuality))
                .font(.caption2.weight(.medium))
                .lineLimit(1)
        }
        .containerBackground(.fill.tertiary, for: .widget)
    }

    private var mediumView: some View {
        HStack(spacing: 16) {
            VStack(alignment: .leading, spacing: 6) {
                Label(entry.resortName, systemImage: "snowflake")
                    .font(.headline)
                    .foregroundStyle(.cyan)
                    .lineLimit(1)
                Text(entry.headline)
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .lineLimit(2)
                Spacer()
                Text(String(format: "Powder Score %.1f/10 • %@", entry.powderScore, entry.snowQuality))
                    .font(.caption2.weight(.semibold))
            }

            Divider()

            VStack(alignment: .trailing, spacing: 6) {
                Text("24h")
                    .font(.caption2)
                    .foregroundStyle(.secondary)
                Text(CirqueUnits.formatSnow(entry.snow24hCm, unit: entry.unitSystem))
                    .font(.title2.weight(.bold))
                    .foregroundStyle(.cyan)
                Text("48h: \(CirqueUnits.formatSnow(entry.snow48hCm, unit: entry.unitSystem))")
                    .font(.caption.weight(.medium))
            }
        }
        .containerBackground(.fill.tertiary, for: .widget)
    }

    private var accessoryView: some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack(spacing: 4) {
                Image(systemName: "snowflake")
                Text(entry.resortName)
                    .font(.headline)
                    .lineLimit(1)
            }
            Text("24h \(CirqueUnits.formatSnow(entry.snow24hCm, unit: entry.unitSystem)) • 48h \(CirqueUnits.formatSnow(entry.snow48hCm, unit: entry.unitSystem))")
                .font(.caption)
                .monospacedDigit()
            Text(String(format: "Score %.1f • %@", entry.powderScore, entry.snowQuality))
                .font(.caption2)
                .foregroundStyle(.secondary)
        }
        .containerBackground(.fill.tertiary, for: .widget)
    }

    private var accessoryCircularView: some View {
        Gauge(value: min(10.0, max(0.0, entry.powderScore)), in: 0...10) {
            Image(systemName: "snowflake")
        } currentValueLabel: {
            Text(CirqueUnits.formatSnow(entry.snow24hCm, unit: entry.unitSystem, decimals: 0))
                .monospacedDigit()
        }
        .gaugeStyle(.accessoryCircular)
        .containerBackground(.fill.tertiary, for: .widget)
    }

    private var accessoryInlineView: some View {
        Label(
            "\(entry.resortName): \(CirqueUnits.formatSnow(entry.snow24hCm, unit: entry.unitSystem, decimals: 0))",
            systemImage: "snowflake"
        )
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
