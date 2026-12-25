import CirqueCore
import SwiftUI
import WidgetKit

struct SnowWidgetEntry: TimelineEntry {
    let date: Date
    let model: SnowWidgetModel
    /// Sample numbers stand in for the layout while WidgetKit loads; the view redacts them.
    var isLoading = false
}

struct SnowWidgetProvider: AppIntentTimelineProvider {
    private static let loader = SnowWidgetLoader()

    func placeholder(in context: Context) -> SnowWidgetEntry {
        SnowWidgetEntry(
            date: Date(),
            model: .sample(band: .mid, unitSystem: SnowWidgetUnits.automatic.resolved()),
            isLoading: true
        )
    }

    func snapshot(for configuration: SnowWidgetConfigurationIntent, in context: Context) async -> SnowWidgetEntry {
        let request = configuration.request
        let now = Date()
        if context.isPreview {
            return SnowWidgetEntry(
                date: now,
                model: .sample(band: request.band, unitSystem: request.unitSystem)
            )
        }
        return SnowWidgetEntry(date: now, model: await Self.loader.load(request, now: now))
    }

    func timeline(
        for configuration: SnowWidgetConfigurationIntent,
        in context: Context
    ) async -> Timeline<SnowWidgetEntry> {
        let now = Date()
        let model = await Self.loader.load(configuration.request, now: now)
        return Timeline(
            entries: model.timelineDates(from: now).map { date in
                SnowWidgetEntry(date: date, model: model.resolved(at: date))
            },
            policy: .after(SnowWidgetRefreshPolicy.nextRefresh(after: now, source: model.source))
        )
    }

    #if os(watchOS)
    func recommendations() -> [AppIntentRecommendation<SnowWidgetConfigurationIntent>] {
        // From watchOS 26 an empty list lets people configure the widget on the watch itself.
        if #available(watchOS 26, *) {
            return []
        }
        return SnowWidgetCatalog.bundled().map { resort in
            AppIntentRecommendation(
                intent: SnowWidgetConfigurationIntent(resort: resort),
                description: Text(resort.name)
            )
        }
    }
    #endif
}

struct SnowWidgetEntryView: View {
    @Environment(\.widgetFamily) private var family
    @Environment(\.widgetRenderingMode) private var renderingMode
    let entry: SnowWidgetEntry

    private var model: SnowWidgetModel { entry.model }

    /// Cyan turns into a dim grey once the system desaturates it, so tinted modes use primary.
    private var highlight: Color {
        renderingMode == .fullColor ? .cyan : .primary
    }

    private var ageText: String? { model.ageText(at: entry.date) }

    /// The smallest families have no room for the age, so the symbol marks old data there.
    private var statusSymbol: String {
        if model.report == nil { return "exclamationmark.triangle" }
        return ageText == nil ? "snowflake" : "clock.arrow.circlepath"
    }

    var body: some View {
        content
            .redacted(reason: entry.isLoading ? .placeholder : [])
            .widgetURL(CirqueDeepLink.resort(slug: model.resort.slug).url)
            .containerBackground(.fill.tertiary, for: .widget)
    }

    @ViewBuilder
    private var content: some View {
        switch family {
        case .accessoryCircular:
            accessoryCircularView
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(combinedLabel)
        case .accessoryInline:
            accessoryInlineView
                .accessibilityLabel(combinedLabel)
        case .accessoryRectangular:
            accessoryRectangularView
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(combinedLabel)
        case .systemMedium:
            mediumView
        default:
            smallView
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(combinedLabel)
        }
    }

    private var combinedLabel: String {
        entry.isLoading ? "Loading snow report" : model.accessibilityLabel(at: entry.date)
    }

    private var smallView: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text(model.resort.name)
                    .font(.caption.weight(.semibold))
                    .lineLimit(1)
                Spacer()
                Image(systemName: "snowflake")
                    .font(.caption)
                    .foregroundStyle(highlight)
                    .widgetAccentable()
            }
            Spacer()
            Text(model.snow24hText())
                .font(.system(.title, design: .rounded, weight: .bold))
                .foregroundStyle(highlight)
                .widgetAccentable()
            Text(["24h", model.band.title, ageText].compactMap(\.self).joined(separator: " • "))
                .font(.caption2)
                .foregroundStyle(.secondary)
                .lineLimit(1)
                .minimumScaleFactor(0.8)
            Text(scoreText(prefix: "Score", suffix: ""))
                .font(.caption2.weight(.medium))
                .lineLimit(1)
        }
    }

    private var mediumView: some View {
        HStack(spacing: 16) {
            VStack(alignment: .leading, spacing: 6) {
                Label(model.resort.name, systemImage: "snowflake")
                    .font(.headline)
                    .foregroundStyle(highlight)
                    .lineLimit(1)
                    .widgetAccentable()
                Text(model.report?.headline ?? "No recent forecast could be loaded. Trying again soon.")
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .lineLimit(2)
                Spacer()
                if let ageText {
                    Text("Updated \(ageText)")
                        .font(.caption2)
                        .foregroundStyle(.secondary)
                }
                Text(scoreText(prefix: "Powder Score", suffix: "/10"))
                    .font(.caption2.weight(.semibold))
                    .lineLimit(1)
            }

            Divider()

            VStack(alignment: .trailing, spacing: 6) {
                Text("24h • \(model.band.title)")
                    .font(.caption2)
                    .foregroundStyle(.secondary)
                Text(model.snow24hText())
                    .font(.title2.weight(.bold))
                    .foregroundStyle(highlight)
                    .widgetAccentable()
                Text("48h: \(model.snow48hText())")
                    .font(.caption.weight(.medium))
            }
        }
    }

    private var accessoryRectangularView: some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack(spacing: 4) {
                Image(systemName: statusSymbol)
                Text(model.resort.name)
                    .font(.headline)
                    .lineLimit(1)
            }
            .widgetAccentable()
            Text("24h \(model.snow24hText()) • 48h \(model.snow48hText())")
                .font(.caption)
                .monospacedDigit()
                .lineLimit(1)
                .minimumScaleFactor(0.8)
            Text([model.band.title, ageText ?? scoreText(prefix: "Score", suffix: "")].joined(separator: " • "))
                .font(.caption2)
                .foregroundStyle(.secondary)
                .lineLimit(1)
        }
    }

    private var accessoryCircularView: some View {
        Gauge(value: min(10.0, max(0.0, model.report?.powderScore ?? 0)), in: 0...10) {
            Image(systemName: statusSymbol)
        } currentValueLabel: {
            Text(model.snow24hText(decimals: 0))
                .monospacedDigit()
                .minimumScaleFactor(0.6)
        }
        .gaugeStyle(.accessoryCircular)
        .widgetAccentable()
    }

    private var accessoryInlineView: some View {
        Label(
            "\(model.resort.name): \(model.snow24hText(decimals: 0))",
            systemImage: statusSymbol
        )
    }

    private func scoreText(prefix: String, suffix: String) -> String {
        guard let report = model.report else { return "Forecast unavailable" }
        return String(format: "\(prefix) %.1f\(suffix) • %@", report.powderScore, report.snowQuality.displayName)
    }
}

struct CirqueSnowWidget: Widget {
    /// Installed widgets are matched by this string; changing it removes them.
    private let kind = "CirqueSnowWidget"

    var body: some WidgetConfiguration {
        AppIntentConfiguration(
            kind: kind,
            intent: SnowWidgetConfigurationIntent.self,
            provider: SnowWidgetProvider()
        ) { entry in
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
