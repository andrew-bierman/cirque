#if os(iOS)
import ActivityKit
import CirqueCore
import SwiftUI
import WidgetKit

struct StormLiveActivityWidget: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: StormActivityAttributes.self) { context in
            StormActivityContentView(presentation: context.presentation)
                .widgetURL(context.resortURL)
        } dynamicIsland: { context in
            let presentation = context.presentation
            return DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    StormTitleLabel(name: presentation.shortResortName, presentation: presentation)
                        .font(.headline)
                        .lineLimit(1)
                        .minimumScaleFactor(0.8)
                        .stormTypeLimit()
                        .accessibilityHidden(true)
                }
                DynamicIslandExpandedRegion(.trailing) {
                    Text(presentation.bandTitle)
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                        .stormTypeLimit()
                        .accessibilityHidden(true)
                }
                DynamicIslandExpandedRegion(.bottom) {
                    StormDetailRows(presentation: presentation)
                        .stormTypeLimit()
                }
            } compactLeading: {
                Image(systemName: presentation.statusSymbol)
                    .foregroundStyle(presentation.statusColor)
                    .accessibilityHidden(true)
            } compactTrailing: {
                Text(presentation.snow24h.headline)
                    .monospacedDigit()
                    .lineLimit(1)
                    .minimumScaleFactor(0.7)
                    .accessibilityLabel(presentation.compactAccessibilityLabel)
            } minimal: {
                StormMinimalView(presentation: presentation)
                    .equatable()
            }
            .widgetURL(context.resortURL)
            .keylineTint(presentation.statusColor)
        }
        .supplementalActivityFamilies([.small])
    }
}

private extension ActivityViewContext where Attributes == StormActivityAttributes {
    var presentation: StormActivityPresentation {
        StormActivityPresentation(state: state, resortName: attributes.resortName, isStale: isStale)
    }

    var resortURL: URL? {
        CirqueDeepLink.resort(slug: attributes.resortSlug).url
    }
}

private extension StormActivityPresentation {
    var statusColor: Color {
        staleNotice == nil ? .cyan : .orange
    }
}

private extension View {
    /// The system clips Live Activities at 160 pt, so text can only grow this far.
    func stormTypeLimit() -> some View {
        dynamicTypeSize(...DynamicTypeSize.xxLarge)
    }
}

// MARK: - Lock Screen and Watch Smart Stack

private struct StormActivityContentView: View {
    @Environment(\.activityFamily) private var activityFamily
    let presentation: StormActivityPresentation

    var body: some View {
        switch activityFamily {
        case .small:
            StormSmallView(presentation: presentation)
                .equatable()
        case .medium:
            StormLockScreenView(presentation: presentation)
                .equatable()
        @unknown default:
            StormLockScreenView(presentation: presentation)
                .equatable()
        }
    }
}

private struct StormLockScreenView: View, Equatable {
    let presentation: StormActivityPresentation

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(alignment: .firstTextBaseline) {
                StormTitleLabel(name: presentation.resortName, presentation: presentation)
                    .font(.headline)
                    .lineLimit(1)
                Spacer(minLength: 8)
                Text("\(presentation.bandTitle) • \(presentation.conditionsSummary)")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                    .monospacedDigit()
                    .lineLimit(1)
                    .minimumScaleFactor(0.8)
            }
            .accessibilityHidden(true)

            StormDetailRows(presentation: presentation)
        }
        .padding(.horizontal)
        .padding(.vertical, 12)
        .stormTypeLimit()
    }
}

private struct StormSmallView: View, Equatable {
    let presentation: StormActivityPresentation

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            StormTitleLabel(name: presentation.shortResortName, presentation: presentation)
                .font(.caption.weight(.semibold))
            HStack(alignment: .firstTextBaseline, spacing: 4) {
                Text(presentation.snow24h.headline)
                    .font(.title3.bold())
                    .monospacedDigit()
                Text("24h • \(presentation.bandTitle)")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            footer
                .font(.caption2)
        }
        .lineLimit(1)
        .minimumScaleFactor(0.8)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(8)
        .stormTypeLimit()
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(presentation.accessibilityLabel)
    }

    @ViewBuilder
    private var footer: some View {
        if let staleNotice = presentation.staleNotice {
            Text(staleNotice)
        } else if let warning = presentation.windHoldWarning {
            StormWindHoldLabel(warning: warning, symbol: presentation.windHoldSymbol)
        } else {
            Text("Powder score \(presentation.scoreText)")
                .foregroundStyle(.secondary)
        }
    }
}

// MARK: - Shared rows

/// Here and below only symbols are coloured: cyan or orange text is hard to read on a light Lock Screen.
private struct StormTitleLabel: View, Equatable {
    let name: String
    let presentation: StormActivityPresentation

    var body: some View {
        Label {
            Text(name)
        } icon: {
            Image(systemName: presentation.statusSymbol)
                .foregroundStyle(presentation.statusColor)
        }
    }
}

private struct StormDetailRows: View {
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    let presentation: StormActivityPresentation

    /// Above the default size there is only room for one of the notice and the wind-hold warning.
    private var isTight: Bool { dynamicTypeSize > .large }

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            VStack(alignment: .leading, spacing: 4) {
                HStack(alignment: .top, spacing: 12) {
                    StormMetric(
                        title: "24h",
                        value: presentation.snow24h.headline,
                        detail: presentation.snow24h.range
                    )
                    StormMetric(
                        title: "48h",
                        value: presentation.snow48h.headline,
                        detail: presentation.snow48h.range
                    )
                    StormScoreMetric(presentation: presentation)
                }
                notice
                    .font(.caption)
                    .lineLimit(1)
                    .minimumScaleFactor(0.8)
            }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(presentation.accessibilityLabel)

            HStack(spacing: 8) {
                // A relative date claims all the width it is offered, so the warning is sized first.
                Text("Updated \(Text(presentation.updatedAt, style: .relative)) ago")
                    .foregroundStyle(.secondary)
                    .monospacedDigit()
                    .minimumScaleFactor(0.8)
                    .frame(maxWidth: .infinity, alignment: .leading)
                if !isTight, let warning = presentation.windHoldWarning {
                    StormWindHoldLabel(warning: warning, symbol: presentation.windHoldSymbol)
                        .fixedSize()
                        .accessibilityHidden(true)
                }
            }
            .font(.caption)
            .lineLimit(1)
        }
    }

    @ViewBuilder
    private var notice: some View {
        if let staleNotice = presentation.staleNotice {
            Label {
                Text(staleNotice)
                    .fontWeight(.semibold)
            } icon: {
                Image(systemName: presentation.staleSymbol)
                    .foregroundStyle(.orange)
            }
        } else if isTight, let warning = presentation.windHoldWarning {
            StormWindHoldLabel(warning: warning, symbol: presentation.windHoldSymbol)
        } else if let bestWindow = presentation.bestWindow {
            Text("Best window: \(bestWindow)")
        } else {
            Text(presentation.conditionsSummary)
                .foregroundStyle(.secondary)
        }
    }
}

private struct StormMetric: View, Equatable {
    let title: String
    let value: String
    let detail: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(title)
                .font(.caption2)
                .foregroundStyle(.secondary)
            Text(value)
                .font(.title2.bold())
                .monospacedDigit()
            // Keeps the columns level when there is no range to show.
            Text(detail ?? " ")
                .font(.caption2)
                .foregroundStyle(.secondary)
        }
        .lineLimit(1)
        .minimumScaleFactor(0.7)
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

private struct StormScoreMetric: View, Equatable {
    let presentation: StormActivityPresentation

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text("Powder score")
                .font(.caption2)
                .foregroundStyle(.secondary)
            Text(presentation.scoreText)
                .font(.title2.bold())
                .monospacedDigit()
            if let fraction = presentation.scoreFraction {
                ProgressView(value: fraction)
                    .tint(.cyan)
                    .padding(.top, 4)
            }
        }
        .lineLimit(1)
        .minimumScaleFactor(0.7)
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

private struct StormWindHoldLabel: View, Equatable {
    let warning: String
    let symbol: String

    var body: some View {
        Label {
            Text(warning)
        } icon: {
            Image(systemName: symbol)
                .foregroundStyle(.orange)
        }
    }
}

private struct StormMinimalView: View, Equatable {
    let presentation: StormActivityPresentation

    var body: some View {
        Group {
            if presentation.staleNotice != nil {
                Image(systemName: presentation.staleSymbol)
                    .foregroundStyle(.orange)
            } else {
                Text(presentation.snow24h.headline)
                    .font(.caption2.weight(.semibold))
                    .monospacedDigit()
                    .lineLimit(1)
                    .minimumScaleFactor(0.6)
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(presentation.compactAccessibilityLabel)
    }
}

// MARK: - Previews

#if DEBUG
private extension StormActivityAttributes {
    static let preview = StormActivityAttributes(
        resortSlug: "alta",
        resortName: "Alta Ski Area",
        region: "Utah"
    )
    static let longNamePreview = StormActivityAttributes(
        resortSlug: "donner-summit",
        resortName: "I-80 Donner Summit (Kingvale–Donner Lake)",
        region: "California"
    )
}

private extension StormActivityState {
    static func preview(
        snow24h: SnowRange = SnowRange(p10Cm: 20, p50Cm: 30, p90Cm: 36),
        snow48h: SnowRange = SnowRange(p10Cm: 32, p50Cm: 48, p90Cm: 61),
        score: Double = 9.1,
        risk: WindHoldRisk = .low,
        bestWindow: String = "Thu 05:00 – 11:00",
        unit: UnitSystem = .imperial
    ) -> StormActivityState {
        StormActivityState(
            band: .mid,
            snow24h: snow24h,
            snow48h: snow48h,
            powderScore: score,
            snowQuality: .dryPowder,
            windHoldRisk: risk,
            currentTempC: -8,
            bestWindow: bestWindow,
            unitSystem: unit,
            updatedAt: Date(timeIntervalSinceNow: -20 * 60)
        )
    }

    static let storm = preview()
    static let windy = preview(risk: .high, unit: .metric)
    static let dry = preview(
        snow24h: SnowRange(p10Cm: 0, p50Cm: 0, p90Cm: 0),
        snow48h: SnowRange(p10Cm: 0, p50Cm: 0.4, p90Cm: 3),
        score: 1.2,
        bestWindow: "Clear groomer window through tomorrow morning"
    )
}

#Preview("Lock Screen", as: .content, using: StormActivityAttributes.preview) {
    StormLiveActivityWidget()
} contentStates: {
    StormActivityState.storm
    StormActivityState.windy
    StormActivityState.dry
}

#Preview("Lock Screen, long name", as: .content, using: StormActivityAttributes.longNamePreview) {
    StormLiveActivityWidget()
} contentStates: {
    StormActivityState.windy
}

#Preview("Island expanded", as: .dynamicIsland(.expanded), using: StormActivityAttributes.preview) {
    StormLiveActivityWidget()
} contentStates: {
    StormActivityState.storm
    StormActivityState.windy
    StormActivityState.dry
}

#Preview("Island compact", as: .dynamicIsland(.compact), using: StormActivityAttributes.preview) {
    StormLiveActivityWidget()
} contentStates: {
    StormActivityState.storm
    StormActivityState.windy
    StormActivityState.dry
}

#Preview("Island minimal", as: .dynamicIsland(.minimal), using: StormActivityAttributes.preview) {
    StormLiveActivityWidget()
} contentStates: {
    StormActivityState.storm
    StormActivityState.windy
}

#Preview("Stale", traits: .sizeThatFitsLayout) {
    StormLockScreenView(
        presentation: StormActivityPresentation(
            state: .windy,
            resortName: "Alta Ski Area",
            isStale: true
        )
    )
}
#endif
#endif
