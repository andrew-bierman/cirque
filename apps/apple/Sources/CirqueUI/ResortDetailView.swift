import Charts
import CirqueCore
import Foundation
import SwiftUI

/// A one-shot scroll request used by the screenshot tour (nil in normal use).
public struct ResortDetailScrollRequest: Hashable, Sendable {
    public enum Anchor: Sendable { case top, charts }
    public let id: Int
    public let anchor: Anchor

    public init(id: Int, anchor: Anchor) {
        self.id = id
        self.anchor = anchor
    }
}

private struct ScrollTaskKey: Hashable {
    let request: ResortDetailScrollRequest?
    let slug: String?
}

public struct ResortDetailView: View {
    @Bindable var store: ResortStore
    @Bindable var screen: CirqueScreenState
    private let initialFocusCharts: Bool
    private let scrollRequest: ResortDetailScrollRequest?

    #if os(iOS)
    @Environment(StormActivityController.self) private var stormActivity: StormActivityController?
    #endif

    #if !os(macOS)
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass
    #endif
    @Environment(\.accessibilityReduceMotion) var reduceMotion
    @Environment(\.dynamicTypeSize) var dynamicTypeSize

    var isCompactWidth: Bool {
        #if os(macOS)
        false
        #else
        horizontalSizeClass == .compact
        #endif
    }

    public init(
        store: ResortStore,
        screen: CirqueScreenState,
        initialFocusCharts: Bool = false,
        scrollRequest: ResortDetailScrollRequest? = nil
    ) {
        self.store = store
        self.screen = screen
        self.initialFocusCharts = initialFocusCharts
        self.scrollRequest = scrollRequest
    }

    public var body: some View {
        ScrollViewReader { proxy in
            ScrollView {
                AdaptiveCardStack(spacing: 20) {
                    if let forecast = store.currentForecast {
                        let band = forecast.bands[store.selectedBand]

                        statusSection(timezone: forecast.timezone)

                        heroHeader(forecast: forecast, band: band)
                            .id("hero")
                        elevationPicker(
                            resort: store.activePointLocation == nil ? store.selectedResort : nil,
                            forecast: forecast
                        )
                        bentoMetricsGrid(forecast: forecast, band: band)
                            .column(.leading)
                        mountainReportSection(forecast: forecast, band: band, observations: store.currentObservations)
                            .column(.trailing)
                        if let travelCorridor = store.currentTravelCorridor {
                            TravelCorridorCard(data: travelCorridor)
                                .equatable()
                                .column(.trailing)
                        } else if store.hasTravelCheckFailed {
                            Text("Road status could not be checked.")
                                .font(.footnote)
                                .foregroundStyle(.secondary)
                                .column(.trailing)
                        }
                        snowfallChartSection(band: band)
                            .id("charts")
                            .column(.leading)
                        atmosphericChartSection(band: band)
                            .column(.trailing)
                        hourlyStripSection(band: band)
                        elevationComparisonSection(forecast: forecast)
                            .column(.leading)
                        dailyForecastSection(band: band)
                            .column(.trailing)
                        modelComparisonSection(models: forecast.models)
                            .column(.leading)
                        snotelObservationsSection(observations: store.currentObservations)
                            .column(.trailing)
                        if store.activePointLocation == nil {
                            let slug = store.selectedResortSlug
                            TrackRecordSection(
                                state: store.trackRecords[slug] ?? .loading,
                                unit: store.unitSystem,
                                retry: { Task { await store.refreshTrackRecord(for: slug) } }
                            )
                            .id(slug)
                            .column(.trailing)
                        }
                        provenanceFooter(provenance: forecast.provenance)
                    } else if store.isRefreshingCurrentForecast || (store.isLoading && store.lastError == nil) {
                        ProgressView("Loading forecast…")
                            .frame(maxWidth: .infinity)
                            .padding(.top, 48)
                    } else {
                        ContentUnavailableView {
                            Label("No Forecast Available", systemImage: "cloud.snow")
                        } description: {
                            Text(store.lastError ?? "Pull to refresh or check your connection.")
                        } actions: {
                            Button("Retry") {
                                Task { await store.refreshCurrentResort() }
                            }
                            .cirqueGlassButtonStyle()
                        }
                        .padding(.top, 48)
                    }
                }
                .padding()
            }
            // Runs for a request that was already set when this view was created (the tour step
            // that creates Forecast) and again once the forecast content exists, which is what
            // makes the scroll targets resolvable.
            .task(id: ScrollTaskKey(request: scrollRequest, slug: store.currentForecast?.resortSlug)) {
                guard let request = scrollRequest, store.currentForecast != nil else { return }
                try? await Task.sleep(for: .milliseconds(450))
                guard !Task.isCancelled else { return }
                withAnimation(.none) {
                    proxy.scrollTo(request.anchor == .charts ? "charts" : "hero", anchor: .top)
                }
            }
            .task(id: store.currentForecast?.resortSlug) {
                guard initialFocusCharts, !screen.didScrollToInitialCharts, store.currentForecast != nil else { return }
                screen.didScrollToInitialCharts = true
                try? await Task.sleep(for: .milliseconds(350))
                withAnimation(.none) {
                    proxy.scrollTo("charts", anchor: .top)
                }
            }
        }
        .background(cirqueSystemGroupedBackground)
        .navigationTitle(store.activeDisplayName)
        #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        #endif
        .refreshable {
            await store.refreshCurrentResort()
        }
        #if os(iOS)
        .toolbar {
            if let stormActivity, stormActivity.isAvailable {
                ToolbarItem(placement: .cirquePinnedTrailing) {
                    FollowStormButton(store: store, controller: stormActivity)
                }
            }
        }
        #endif
        #if os(macOS)
        .toolbar {
            ToolbarItem(placement: .automatic) {
                Button {
                    Task { await store.refreshCurrentResort() }
                } label: {
                    if store.isLoading {
                        ProgressView()
                    } else {
                        Label("Refresh Forecast", systemImage: "arrow.clockwise")
                    }
                }
                .keyboardShortcut("r", modifiers: .command)
                .accessibilityLabel("Refresh Forecast")
            }
        }
        #endif
    }

    private var cirqueSystemGroupedBackground: Color {
        #if os(iOS)
        Color(uiColor: .systemGroupedBackground)
        #else
        Color(nsColor: .windowBackgroundColor)
        #endif
    }

    /// When the forecast was made, what is wrong with it, and what is known about alerts.
    private func statusSection(timezone: String) -> some View {
        TimelineView(.everyMinute) { context in
            VStack(alignment: .leading, spacing: 12) {
                if let status = store.currentForecastStatus(now: context.date) {
                    if let bannerText = status.bannerText {
                        statusBanner(bannerText, isSample: status.state == .sample)
                    } else {
                        Text(status.madeLabel)
                            .font(.caption)
                            .foregroundStyle(.secondary)
                            .accessibilityIdentifier("forecast-made-at")
                    }
                }

                let alerts = store.activeAlerts(now: context.date)
                if !alerts.isEmpty {
                    let rows = alerts.map { alert in
                        WeatherAlertRowData(
                            id: alert.id,
                            event: alert.event,
                            severityName: alert.severity.displayName,
                            tint: alertColor(alert.severity),
                            headline: alert.headline,
                            description: alert.description,
                            source: alert.source,
                            expiresLabel: formattedAlertExpiry(alert.expiresAt)
                        )
                    }
                    WeatherAlertsBannerCard(
                        alerts: rows,
                        isExpanded: screen.alertsExpanded,
                        onToggle: {
                            withAnimation(reduceMotion ? nil : .snappy) {
                                screen.alertsExpanded.toggle()
                            }
                        }
                    )
                    .equatable()
                }
                if let message = store.currentAlertsState(now: context.date).message(
                    hasAlerts: !alerts.isEmpty, timezone: timezone, now: context.date
                ) {
                    Text(message)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .accessibilityIdentifier("alerts-status")
                }
            }
        }
    }

    private func statusBanner(_ text: String, isSample: Bool) -> some View {
        HStack(spacing: 10) {
            Image(systemName: isSample ? "exclamationmark.triangle" : "clock.arrow.circlepath")
                .foregroundStyle(.orange)
                .accessibilityHidden(true)
            Text(text)
                .font(.caption.weight(.medium))
                .accessibilityIdentifier("forecast-status")
            Spacer()
            if !store.isRefreshingCurrentForecast {
                Button("Retry") {
                    Task { await store.refreshCurrentResort() }
                }
                .font(.caption.weight(.semibold))
                .cirqueGlassButtonStyle()
                .accessibilityLabel("Retry loading the forecast")
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .cirqueGlassCard(cornerRadius: 12)
    }

    private func formattedAlertExpiry(_ iso: String) -> String? {
        guard let date = CirqueTime.date(from: iso) else { return nil }
        return "Until \(date.formatted(.dateTime.weekday(.abbreviated).hour().minute()))"
    }

    private func alertColor(_ severity: AlertSeverity) -> Color {
        switch severity {
        case .extreme, .severe: .red
        case .moderate: .orange
        case .minor, .unknown: .yellow
        }
    }

}

struct WeatherAlertRowData: Identifiable, Equatable, Sendable {
    let id: String
    let event: String
    let severityName: String
    let tint: Color
    let headline: String
    let description: String
    let source: String
    let expiresLabel: String?
}

struct WeatherAlertsBannerCard: View, Equatable {
    let alerts: [WeatherAlertRowData]
    let isExpanded: Bool
    let onToggle: @MainActor () -> Void

    nonisolated static func == (lhs: Self, rhs: Self) -> Bool {
        lhs.alerts == rhs.alerts && lhs.isExpanded == rhs.isExpanded
    }

    @ViewBuilder
    private func alertTitle(_ primary: WeatherAlertRowData) -> some View {
        Text(primary.event)
            .font(.subheadline.weight(.semibold))
            .foregroundStyle(Color.primary)
            .accessibilityIdentifier("alert-banner-event")
        Text(primary.severityName)
            .font(.caption2.weight(.bold))
            .padding(.horizontal, 7)
            .padding(.vertical, 2)
            .cirqueGlassSurface(in: Capsule(), tint: primary.tint)
            .foregroundStyle(primary.tint)
        if alerts.count > 1 {
            Text("+\(alerts.count - 1) more")
                .font(.caption2.weight(.semibold))
                .foregroundStyle(Color.secondary)
        }
    }

    var body: some View {
        if let primary = alerts.first {
            let tint = primary.tint
            DisclosureGroup(
                isExpanded: Binding(
                    get: { isExpanded },
                    set: { next in
                        if next != isExpanded {
                            onToggle()
                        }
                    }
                )
            ) {
                VStack(alignment: .leading, spacing: 8) {
                    ForEach(alerts) { alert in
                        Divider()
                        VStack(alignment: .leading, spacing: 4) {
                            HStack(spacing: 6) {
                                Text(alert.event)
                                    .font(.caption.weight(.bold))
                                    .foregroundStyle(alert.tint)
                                Spacer()
                                if let expiresLabel = alert.expiresLabel {
                                    Text(expiresLabel)
                                        .font(.caption2.monospacedDigit())
                                        .foregroundStyle(.secondary)
                                }
                                Text(alert.source)
                                    .font(.caption2)
                                    .foregroundStyle(.secondary)
                            }
                            if !alert.description.isEmpty {
                                Text(alert.description)
                                    .font(.caption2)
                                    .foregroundStyle(.secondary)
                            }
                        }
                    }
                }
                .padding(.top, 8)
                .frame(maxWidth: .infinity, alignment: .leading)
            } label: {
                HStack(alignment: .top, spacing: 10) {
                    Image(systemName: "exclamationmark.triangle.fill")
                        .foregroundStyle(tint)
                        .padding(.top, 2)
                        .accessibilityHidden(true)

                    VStack(alignment: .leading, spacing: 3) {
                        // Stacked when the row does not fit, so a warning never breaks inside a word.
                        ViewThatFits(in: .horizontal) {
                            HStack(spacing: 6) { alertTitle(primary) }
                            VStack(alignment: .leading, spacing: 4) { alertTitle(primary) }
                        }

                        Text(primary.headline)
                            .font(.caption)
                            .foregroundStyle(Color.secondary)
                            .lineLimit(isExpanded ? nil : 2)
                            .multilineTextAlignment(.leading)
                    }
                }
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 10)
            .cirqueGlassSurface(
                in: RoundedRectangle(cornerRadius: 14, style: .continuous),
                tint: tint
            )
            .sensoryFeedback(.selection, trigger: isExpanded)
        }
    }
}
