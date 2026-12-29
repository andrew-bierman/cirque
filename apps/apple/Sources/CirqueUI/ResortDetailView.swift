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
    @Bindable private var store: ResortStore
    @Bindable private var screen: CirqueScreenState
    private let initialFocusCharts: Bool
    private let scrollRequest: ResortDetailScrollRequest?

    #if os(iOS)
    @Environment(StormActivityController.self) private var stormActivity: StormActivityController?
    #endif

    #if !os(macOS)
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass
    #endif

    private var isCompactWidth: Bool {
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
                    weatherAlertsBanner(alerts: alerts)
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
                .accessibilityLabel("Retry loading the forecast")
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .cirqueGlassCard(cornerRadius: 12)
    }

    private func weatherAlertsBanner(alerts: [WeatherAlert]) -> some View {
        let primary = alerts[0]
        let tint = alertColor(primary.severity)

        return DisclosureGroup(isExpanded: $screen.alertsExpanded) {
            VStack(alignment: .leading, spacing: 8) {
                ForEach(alerts) { alert in
                    Divider()
                    VStack(alignment: .leading, spacing: 4) {
                        HStack {
                            Text(alert.event)
                                .font(.caption.weight(.bold))
                                .foregroundStyle(alertColor(alert.severity))
                            Spacer()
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
                    HStack(spacing: 6) {
                        Text(primary.event)
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(Color.primary)
                        Text(primary.severity.displayName)
                            .font(.caption2.weight(.bold))
                            .padding(.horizontal, 6)
                            .padding(.vertical, 2)
                            .background(tint.opacity(0.2), in: Capsule())
                            .foregroundStyle(tint)
                        if alerts.count > 1 {
                            Text("+\(alerts.count - 1) more")
                                .font(.caption2.weight(.semibold))
                                .foregroundStyle(Color.secondary)
                        }
                    }

                    Text(primary.headline)
                        .font(.caption)
                        .foregroundStyle(Color.secondary)
                        .lineLimit(screen.alertsExpanded ? nil : 2)
                        .multilineTextAlignment(.leading)
                }
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 10)
        .background(tint.opacity(0.1), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
    }

    private func alertColor(_ severity: AlertSeverity) -> Color {
        switch severity {
        case .extreme, .severe: .red
        case .moderate: .orange
        case .minor, .unknown: .yellow
        }
    }

    private func heroHeader(forecast: ForecastResponse, band: BandForecast) -> some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack(alignment: .top) {
                VStack(alignment: .leading, spacing: 4) {
                    Text(forecast.region.uppercased())
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(.secondary)
                    Text(forecast.resortName)
                        .font(.title.bold())
                    Text("\(store.formatElevation(band.elevationM)) • \(band.snowQuality.displayName)")
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                        .contentTransition(.numericText())
                        .animation(.snappy, value: store.selectedBand)
                }
                Spacer()
                VStack(alignment: .trailing, spacing: 6) {
                    if forecast.briefing.powderDayAlert {
                        Label("Powder Alert", systemImage: "snowflake")
                            .font(.caption.weight(.semibold))
                            .padding(.horizontal, 10)
                            .padding(.vertical, 5)
                            .background(Color.cyan.opacity(0.2), in: Capsule())
                            .foregroundStyle(.cyan)
                    }
                    Text(String(format: "Score %.1f/10", band.powderScore))
                        .font(.subheadline.weight(.semibold))
                        .padding(.horizontal, 10)
                        .padding(.vertical, 4)
                        .background(Color.accentColor.opacity(0.14), in: Capsule())
                        .contentTransition(.numericText())
                        .animation(.snappy, value: store.selectedBand)
                }
            }

            Text(formattedBriefingText(forecast.briefing.headline))
                .font(.headline)

            HStack(spacing: 12) {
                snowStatCard(title: "24h", range: band.snow24h, highlight: true)
                snowStatCard(title: "48h", range: band.snow48h, highlight: false)
                snowStatCard(title: "7d", range: band.snow7d, highlight: false)
            }

            SnowUncertaintySummaryView(
                range: band.snow24h,
                modelAgreementPct: forecast.briefing.modelAgreementPct
            )

            HStack(spacing: 16) {
                HStack(spacing: 4) {
                    Image(systemName: "thermometer.snowflake")
                    Text(store.formatTemp(band.currentTempC))
                        .contentTransition(.numericText())
                        .animation(.snappy, value: store.selectedBand)
                }
                HStack(spacing: 4) {
                    Image(systemName: "wind")
                    Text(store.formatWind(band.currentWindKph))
                        .contentTransition(.numericText())
                        .animation(.snappy, value: store.selectedBand)
                }
                HStack(spacing: 4) {
                    Image(systemName: "sparkles")
                    Text(String(format: "%.1f:1 SLR", band.avgSlr24h))
                        .contentTransition(.numericText())
                        .animation(.snappy, value: store.selectedBand)
                }
                Spacer()
                Text("\(Int(forecast.briefing.modelAgreementPct.rounded()))% agree")
                    .foregroundStyle(.secondary)
            }
            .font(.caption.weight(.medium))

            HStack(spacing: 8) {
                Image(systemName: "clock")
                    .foregroundStyle(.cyan)
                Text("Best window: \(formattedBriefingText(forecast.briefing.bestWindow))")
                    .font(.caption.weight(.medium))
                    .lineLimit(2)
                Spacer(minLength: 6)
                Text("Wind hold: \(forecast.briefing.windHoldRisk.displayName)")
                    .font(.caption)
                    .foregroundStyle(windHoldColor(forecast.briefing.windHoldRisk))
                    .lineLimit(1)
                    .fixedSize()
            }

            if let station = store.currentObservations?.stations.first {
                stationSummary(station)
                .padding(.horizontal, 10)
                .padding(.vertical, 7)
                .background(Color.green.opacity(0.1), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            }
        }
        .padding(18)
        .cirqueGlassCard(cornerRadius: 20)
    }

    /// One line when it fits, otherwise two. A sidebar can leave this card narrow at any size class.
    private func stationSummary(_ station: SnotelObservation) -> some View {
        let reading = Text("Past 24h: \(snow24hText(station)) • Base: \(store.formatSnow(station.snowDepthCm))")
            .accessibilityLabel(spokenStationText(station))
            .font(.caption.weight(.semibold))
            .monospacedDigit()
        let source = Text("\(station.stationName) (\(station.network))")
            .font(.caption2)
            .foregroundStyle(.secondary)
        let icon = Image(systemName: "sensor.tag.radiowaves.forward.fill")
            .foregroundStyle(.green)

        return ViewThatFits(in: .horizontal) {
            HStack(spacing: 8) {
                icon
                reading
                Spacer()
                source
            }
            .lineLimit(1)

            HStack(alignment: .top, spacing: 8) {
                icon.padding(.top, 2)
                VStack(alignment: .leading, spacing: 2) {
                    reading
                    source
                }
                Spacer(minLength: 0)
            }
        }
    }

    private func snowStatCard(title: String, range: SnowRange, highlight: Bool) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title)
                .font(.caption.weight(.semibold))
                .foregroundStyle(.secondary)
            Text(store.formatSnow(range.p50Cm))
                .font(.system(.title2, design: .rounded, weight: .bold))
                .foregroundStyle(highlight ? Color.cyan : Color.primary)
                .contentTransition(.numericText())
                .animation(.snappy, value: store.selectedBand)
            Text("p10–p90: \(store.formatSnowRange(range))")
                .font(.caption2)
                .foregroundStyle(.secondary)
                .contentTransition(.numericText())
                .animation(.snappy, value: store.selectedBand)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(12)
        .background(Color.primary.opacity(highlight ? 0.07 : 0.04), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
    }

    private func bentoMetricsGrid(forecast: ForecastResponse, band: BandForecast) -> some View {
        let firstHour = band.hourly.first
        let firstDay = band.daily.first
        let snowLineM = firstHour?.snowLineM ?? firstDay?.snowLineMinM
        let gustKph = firstHour?.windGustKph ?? firstDay?.gustMaxKph

        return LazyVGrid(
            columns: [GridItem(.flexible()), GridItem(.flexible())],
            spacing: 12
        ) {
            bentoTile(title: "Snow Line", systemImage: "mountain.2.fill") {
                Text(snowLineM.map { store.formatElevation($0) } ?? "--")
                    .font(.system(.title2, design: .rounded, weight: .bold))
                    .contentTransition(.numericText())
                    .animation(.snappy, value: store.selectedBand)
                Spacer(minLength: 4)
                if let firstDay {
                    Text("Range \(store.formatElevation(firstDay.snowLineMinM))–\(store.formatElevation(firstDay.snowLineMaxM))")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
                if let freezingLevelM = firstHour?.freezingLevelM {
                    Text("Freezing lvl \(store.formatElevation(freezingLevelM))")
                        .font(.caption2)
                        .foregroundStyle(.secondary)
                }
            }

            bentoTile(title: "Wind & Gusts", systemImage: "wind") {
                Text(store.formatWind(band.currentWindKph))
                    .font(.system(.title2, design: .rounded, weight: .bold))
                    .contentTransition(.numericText())
                    .animation(.snappy, value: store.selectedBand)
                Spacer(minLength: 4)
                if let gustKph {
                    Text("Gusts to \(store.formatWind(gustKph))")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .contentTransition(.numericText())
                        .animation(.snappy, value: store.selectedBand)
                }
                Text("Hold risk: \(forecast.briefing.windHoldRisk.displayName)")
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(windHoldColor(forecast.briefing.windHoldRisk))
            }

            bentoTile(title: "SLR & Quality", systemImage: "sparkles") {
                Text(String(format: "%.1f:1", band.avgSlr24h))
                    .font(.system(.title2, design: .rounded, weight: .bold))
                    .contentTransition(.numericText())
                    .animation(.snappy, value: store.selectedBand)
                Spacer(minLength: 4)
                Text(band.snowQuality.displayName)
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(.cyan)
                Text("Overnight \(store.formatSnow(band.snowOvernightCm))")
                    .font(.caption2)
                    .foregroundStyle(.secondary)
                    .contentTransition(.numericText())
                    .animation(.snappy, value: store.selectedBand)
            }

            bentoTile(title: "Powder Score", systemImage: "snowflake") {
                HStack(alignment: .firstTextBaseline, spacing: 3) {
                    Text(String(format: "%.1f", band.powderScore))
                        .font(.system(.title2, design: .rounded, weight: .bold))
                        .contentTransition(.numericText())
                        .animation(.snappy, value: store.selectedBand)
                    Text("/ 10")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(.secondary)
                }
                Spacer(minLength: 4)
                Gauge(value: min(10.0, max(0.0, band.powderScore)), in: 0.0...10.0) {
                    EmptyView()
                }
                .gaugeStyle(.linearCapacity)
                .tint(.cyan)
                .accessibilityHidden(true)
                Text("\(Int(forecast.briefing.modelAgreementPct.rounded()))% model consensus")
                    .font(.caption2)
                    .foregroundStyle(.secondary)
            }
        }
    }

    private func bentoTile<Content: View>(
        title: String,
        systemImage: String,
        @ViewBuilder content: () -> Content
    ) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Label(title.uppercased(), systemImage: systemImage)
                .font(.caption2.weight(.semibold))
                .foregroundStyle(.secondary)
                .lineLimit(1)

            content()
        }
        .padding(14)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .cirqueGlassCard(cornerRadius: 16)
    }

    private func elevationPicker(resort: Resort?, forecast: ForecastResponse) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Picker("Elevation Band", selection: $store.selectedBand.animation(.snappy)) {
                ForEach(ElevationBandKey.allCases) { key in
                    let bandElevationM = resort?.bands[key].elevationM ?? forecast.bands[key].elevationM
                    Text("\(key.title) \(store.formatElevation(bandElevationM))").tag(key)
                }
            }
            .pickerStyle(.segmented)
            .labelsHidden()

            let bandMeta = resort?.bands[store.selectedBand]
            let bandLabel = bandMeta?.label ?? store.selectedBand.title
            let bandElevationM = bandMeta?.elevationM ?? forecast.bands[store.selectedBand].elevationM
            VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: 6) {
                    Text(bandLabel)
                        .font(.caption.weight(.semibold))
                    Text("• \(store.formatElevation(bandElevationM))")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
                Text(formattedBriefingText(forecast.briefing.snowQualityNote))
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    private struct DailyChartPoint: Identifiable {
        let id: String
        let label: String
        let p10: Double
        let p50: Double
        let p90: Double
    }

    private struct AtmosphericChartPoint: Identifiable, Sendable {
        let id: String
        let date: Date
        let temp: Double
        let apparentTemp: Double
        let wind: Double
        let gust: Double
        let slr: Double
    }

    private struct ElevationSnowBarPoint: Identifiable, Sendable {
        let id: String
        let horizon: String
        let bandLabel: String
        let snow: Double
    }

    private func atmosphericChartSection(band: BandForecast) -> some View {
        let points = atmosphericPoints(for: band)
        let tempUnitLabel = store.unitSystem == .imperial ? "°F" : "°C"
        let windUnitLabel = store.unitSystem == .imperial ? "mph" : "km/h"

        return VStack(alignment: .leading, spacing: 12) {
            HStack {
                Label(
                    "\(screen.hourlyHorizon.rawValue) Atmospheric Profile",
                    systemImage: screen.atmosphericChartMode == .tempChill ? "thermometer.medium" : "wind"
                )
                .font(.headline)
                Spacer()
                Text(screen.atmosphericChartMode == .tempChill ? tempUnitLabel : windUnitLabel)
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }

            Picker("Atmospheric Metric", selection: $screen.atmosphericChartMode) {
                ForEach(AtmosphericChartMode.allCases) { mode in
                    Text(mode.rawValue).tag(mode)
                }
            }
            .pickerStyle(.segmented)
            .labelsHidden()

            if points.isEmpty {
                Text("No \(screen.hourlyHorizon.rawValue) atmospheric data available.")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            } else if screen.atmosphericChartMode == .tempChill {
                tempChillChart(points: points, unitLabel: tempUnitLabel)
            } else {
                windGustsChart(points: points, unitLabel: windUnitLabel)
            }
        }
        .padding(16)
        .cirqueGlassCard(cornerRadius: 18)
    }

    private func tempChillChart(points: [AtmosphericChartPoint], unitLabel: String) -> some View {
        let freezingValue = store.unitSystem == .imperial ? 32.0 : 0.0
        let freezingLabel = store.unitSystem == .imperial ? "32°F" : "0°C"
        let minVal = min(
            points.map(\.temp).min() ?? freezingValue,
            points.map(\.apparentTemp).min() ?? freezingValue,
            freezingValue
        )
        let maxVal = max(
            points.map(\.temp).max() ?? freezingValue,
            points.map(\.apparentTemp).max() ?? freezingValue,
            freezingValue
        )
        let pad = max((maxVal - minVal) * 0.12, 2.0)
        let yMin = floor(minVal - pad)
        let yMax = ceil(maxVal + pad)

        return VStack(alignment: .leading, spacing: 8) {
            Chart {
                ForEach(points) { point in
                    AreaMark(
                        x: .value("Time", point.date),
                        yStart: .value("Min", yMin),
                        yEnd: .value("Temp", point.temp)
                    )
                    .interpolationMethod(.catmullRom)
                    .foregroundStyle(
                        LinearGradient(
                            colors: [Color.orange.opacity(0.24), Color.orange.opacity(0.02)],
                            startPoint: .top,
                            endPoint: .bottom
                        )
                    )

                    LineMark(
                        x: .value("Time", point.date),
                        y: .value("Temp", point.temp),
                        series: .value("Series", "Temp")
                    )
                    .interpolationMethod(.catmullRom)
                    .foregroundStyle(Color.orange)
                    .lineStyle(StrokeStyle(lineWidth: 2))

                    LineMark(
                        x: .value("Time", point.date),
                        y: .value("Wind Chill", point.apparentTemp),
                        series: .value("Series", "Wind Chill")
                    )
                    .interpolationMethod(.catmullRom)
                    .foregroundStyle(Color.cyan)
                    .lineStyle(StrokeStyle(lineWidth: 1.75, dash: [5, 4]))

                    if points.count == 1 {
                        PointMark(
                            x: .value("Time", point.date),
                            y: .value("Temp", point.temp)
                        )
                        .foregroundStyle(Color.orange)

                        PointMark(
                            x: .value("Time", point.date),
                            y: .value("Wind Chill", point.apparentTemp)
                        )
                        .foregroundStyle(Color.cyan)
                    }
                }

                RuleMark(y: .value("Freezing", freezingValue))
                    .foregroundStyle(Color.blue.opacity(0.65))
                    .lineStyle(StrokeStyle(lineWidth: 1, dash: [4, 3]))
                    .annotation(position: .top, alignment: .trailing) {
                        Text("Freezing \(freezingLabel)")
                            .font(.caption2.weight(.semibold))
                            .foregroundStyle(.blue)
                    }
            }
            .chartYScale(domain: yMin...yMax)
            .chartYAxisLabel(unitLabel)
            .frame(height: 190)

            HStack(spacing: 14) {
                chartLegendSwatch(label: "Temp", color: .orange, dashed: false)
                chartLegendSwatch(label: "Wind Chill", color: .cyan, dashed: true)
                chartLegendSwatch(label: "Freezing (\(freezingLabel))", color: .blue, dashed: true)
                Spacer()
            }
        }
    }

    private func windGustsChart(points: [AtmosphericChartPoint], unitLabel: String) -> some View {
        let windHoldThreshold = store.unitSystem == .imperial ? 35.0 : 56.0
        let windHoldLabel = store.unitSystem == .imperial ? "35 mph" : "56 km/h"
        let maxWind = max(
            points.map(\.gust).max() ?? 0.0,
            points.map(\.wind).max() ?? 0.0,
            windHoldThreshold
        )
        let yMax = max(ceil(maxWind * 1.15), 10.0)

        return VStack(alignment: .leading, spacing: 8) {
            Chart {
                ForEach(points) { point in
                    AreaMark(
                        x: .value("Time", point.date),
                        yStart: .value("Min", 0.0),
                        yEnd: .value("Wind", point.wind)
                    )
                    .interpolationMethod(.catmullRom)
                    .foregroundStyle(
                        LinearGradient(
                            colors: [Color.teal.opacity(0.24), Color.teal.opacity(0.02)],
                            startPoint: .top,
                            endPoint: .bottom
                        )
                    )

                    LineMark(
                        x: .value("Time", point.date),
                        y: .value("Wind", point.wind),
                        series: .value("Series", "Sustained Wind")
                    )
                    .interpolationMethod(.catmullRom)
                    .foregroundStyle(Color.teal)
                    .lineStyle(StrokeStyle(lineWidth: 2))

                    LineMark(
                        x: .value("Time", point.date),
                        y: .value("Gusts", point.gust),
                        series: .value("Series", "Gusts")
                    )
                    .interpolationMethod(.catmullRom)
                    .foregroundStyle(Color.indigo)
                    .lineStyle(StrokeStyle(lineWidth: 1.75))

                    if points.count == 1 {
                        PointMark(
                            x: .value("Time", point.date),
                            y: .value("Wind", point.wind)
                        )
                        .foregroundStyle(Color.teal)

                        PointMark(
                            x: .value("Time", point.date),
                            y: .value("Gusts", point.gust)
                        )
                        .foregroundStyle(Color.indigo)
                    }
                }

                RuleMark(y: .value("Wind Hold", windHoldThreshold))
                    .foregroundStyle(Color.red.opacity(0.7))
                    .lineStyle(StrokeStyle(lineWidth: 1, dash: [4, 3]))
                    .annotation(position: .top, alignment: .trailing) {
                        Text("Wind Hold \(windHoldLabel)")
                            .font(.caption2.weight(.semibold))
                            .foregroundStyle(.red)
                    }
            }
            .chartYScale(domain: 0.0...yMax)
            .chartYAxisLabel(unitLabel)
            .frame(height: 190)

            HStack(spacing: 14) {
                chartLegendSwatch(label: "Sustained", color: .teal, dashed: false)
                chartLegendSwatch(label: "Gusts", color: .indigo, dashed: false)
                chartLegendSwatch(label: "Wind Hold (\(windHoldLabel))", color: .red, dashed: true)
                Spacer()
            }
        }
    }

    private func chartLegendSwatch(label: String, color: Color, dashed: Bool) -> some View {
        HStack(spacing: 5) {
            if dashed {
                HStack(spacing: 2) {
                    Capsule().fill(color).frame(width: 5, height: 2)
                    Capsule().fill(color).frame(width: 5, height: 2)
                }
            } else {
                Capsule().fill(color).frame(width: 12, height: 2.5)
            }
            Text(label)
                .font(.caption2)
                .foregroundStyle(.secondary)
        }
    }

    private func elevationComparisonSection(forecast: ForecastResponse) -> some View {
        let unitLabel = CirqueUnits.snowUnitLabel(store.unitSystem)
        let horizons: [(String, (BandForecast) -> Double)] = [
            ("24h", { $0.snow24h.p50Cm }),
            ("48h", { $0.snow48h.p50Cm }),
            ("7d", { $0.snow7d.p50Cm })
        ]
        let barPoints: [ElevationSnowBarPoint] = horizons.flatMap { horizon, extractor in
            ElevationBandKey.allCases.map { key in
                let bandForecast = forecast.bands[key]
                return ElevationSnowBarPoint(
                    id: "\(horizon)-\(key.rawValue)",
                    horizon: horizon,
                    bandLabel: key.title,
                    snow: CirqueUnits.snowValue(extractor(bandForecast), unit: store.unitSystem)
                )
            }
        }
        let activeBand = forecast.bands[store.selectedBand]
        let slrPoints = atmosphericPoints(for: activeBand)
        let slrHorizonAvg = slrPoints.isEmpty
            ? activeBand.avgSlr24h
            : slrPoints.map(\.slr).reduce(0.0, +) / Double(slrPoints.count)

        return VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 8) {
                Label("Elevation Band Comparison", systemImage: "mountain.2.fill")
                    .font(.headline)
                    .lineLimit(1)
                    .minimumScaleFactor(0.82)
                Spacer(minLength: 6)
                Text("Base · Mid · Summit (\(unitLabel))")
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
                    .fixedSize()
            }

            HStack(spacing: 12) {
                ForEach(ElevationBandKey.allCases) { key in
                    let bandItem = forecast.bands[key]
                    let isSelected = key == store.selectedBand
                    HStack(spacing: 4) {
                        Circle()
                            .fill(elevationBandColor(key))
                            .frame(width: 7, height: 7)
                        Text("\(key.title) \(store.formatElevation(bandItem.elevationM))")
                            .font(.caption2.weight(isSelected ? .bold : .medium))
                            .foregroundStyle(isSelected ? .primary : .secondary)
                    }
                }
                Spacer()
            }

            Chart(barPoints) { point in
                BarMark(
                    x: .value("Window", point.horizon),
                    y: .value("Snow", point.snow)
                )
                .position(by: .value("Band", point.bandLabel))
                .foregroundStyle(by: .value("Band", point.bandLabel))
                .cornerRadius(4)
            }
            .chartForegroundStyleScale([
                ElevationBandKey.base.title: Color.teal,
                ElevationBandKey.mid.title: Color.cyan,
                ElevationBandKey.summit.title: Color.indigo
            ])
            .chartYAxisLabel(unitLabel)
            .frame(height: 190)

            Divider()

            HStack {
                Label("\(store.selectedBand.title) SLR Trend (\(screen.hourlyHorizon.rawValue))", systemImage: "sparkles")
                    .font(.subheadline.weight(.semibold))
                Spacer()
                Text(
                    screen.hourlyHorizon == .h24
                        ? String(format: "24h avg %.1f:1", activeBand.avgSlr24h)
                        : String(format: "24h %.1f:1 · %@ %.1f:1", activeBand.avgSlr24h, screen.hourlyHorizon.rawValue, slrHorizonAvg)
                )
                    .font(.caption.weight(.medium))
                    .foregroundStyle(.cyan)
                    .contentTransition(.numericText())
                    .animation(.snappy, value: store.selectedBand)
            }

            if slrPoints.isEmpty {
                Text("No hourly SLR data available.")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            } else {
                let slrValues = slrPoints.map(\.slr)
                let minSlr = max(0.0, floor((slrValues.min() ?? 8.0) - 2.0))
                let maxSlr = max(minSlr + 4.0, ceil((slrValues.max() ?? 16.0) + 2.0))

                Chart {
                    ForEach(slrPoints) { point in
                        AreaMark(
                            x: .value("Time", point.date),
                            yStart: .value("Min", minSlr),
                            yEnd: .value("SLR", point.slr)
                        )
                        .interpolationMethod(.catmullRom)
                        .foregroundStyle(
                            LinearGradient(
                                colors: [Color.cyan.opacity(0.24), Color.cyan.opacity(0.02)],
                                startPoint: .top,
                                endPoint: .bottom
                            )
                        )

                        LineMark(
                            x: .value("Time", point.date),
                            y: .value("SLR", point.slr)
                        )
                        .interpolationMethod(.catmullRom)
                        .foregroundStyle(Color.cyan)
                        .lineStyle(StrokeStyle(lineWidth: 2))

                        if slrPoints.count == 1 {
                            PointMark(
                                x: .value("Time", point.date),
                                y: .value("SLR", point.slr)
                            )
                            .foregroundStyle(Color.cyan)
                        }
                    }
                }
                .chartYScale(domain: minSlr...maxSlr)
                .chartXAxis(.hidden)
                .chartYAxisLabel(":1")
                .frame(height: 84)
            }
        }
        .padding(16)
        .cirqueGlassCard(cornerRadius: 18)
    }

    private func atmosphericPoints(for band: BandForecast) -> [AtmosphericChartPoint] {
        let hours = Array(band.hourly.prefix(screen.hourlyHorizon.hourLimit))
        let baseDate = hours.first?.parsedDate ?? Date()

        return hours.enumerated().map { index, hour in
            let date = hour.parsedDate ?? baseDate.addingTimeInterval(Double(index) * 3600)
            return AtmosphericChartPoint(
                id: "\(index)-\(hour.id)",
                date: date,
                temp: tempValue(hour.tempC),
                apparentTemp: tempValue(hour.apparentTempC),
                wind: windValue(hour.windKph),
                gust: windValue(hour.windGustKph),
                slr: hour.slr
            )
        }
    }

    private func tempValue(_ tempC: Double) -> Double {
        switch store.unitSystem {
        case .imperial: CirqueUnits.celsiusToFahrenheit(tempC)
        case .metric: tempC
        }
    }

    private func windValue(_ windKph: Double) -> Double {
        switch store.unitSystem {
        case .imperial: CirqueUnits.kphToMph(windKph)
        case .metric: windKph
        }
    }

    private func elevationBandColor(_ key: ElevationBandKey) -> Color {
        switch key {
        case .base: .teal
        case .mid: .cyan
        case .summit: .indigo
        }
    }

    private func snowfallChartSection(band: BandForecast) -> some View {
        let unitLabel = CirqueUnits.snowUnitLabel(store.unitSystem)
        let points = band.daily.map { day in
            DailyChartPoint(
                id: day.id,
                label: "\(day.dayName) \(day.date.suffix(2))",
                p10: CirqueUnits.snowValue(day.snow.p10Cm, unit: store.unitSystem),
                p50: CirqueUnits.snowValue(day.snow.p50Cm, unit: store.unitSystem),
                p90: CirqueUnits.snowValue(day.snow.p90Cm, unit: store.unitSystem)
            )
        }
        return VStack(alignment: .leading, spacing: 12) {
            HStack {
                Label("Forecast Snowfall & Confidence Band", systemImage: "chart.bar.fill")
                    .font(.headline)
                Spacer()
                Text("p50 + p10–p90 (\(unitLabel))")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }

            if points.isEmpty {
                Text("No daily forecast data available.")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            } else {
                Chart(points) { point in
                    AreaMark(
                        x: .value("Day", point.label),
                        yStart: .value("Low", point.p10),
                        yEnd: .value("High", point.p90)
                    )
                    .foregroundStyle(Color.cyan.opacity(0.22))

                    BarMark(
                        x: .value("Day", point.label),
                        y: .value("Snow", point.p50)
                    )
                    .foregroundStyle(Color.cyan.gradient)
                    .cornerRadius(6)
                }
                .chartYAxisLabel(unitLabel)
                .frame(height: 190)
            }
        }
        .padding(16)
        .cirqueGlassCard(cornerRadius: 18)
    }

    private func hourlyStripSection(band: BandForecast) -> some View {
        let hours = Array(band.hourly.prefix(screen.hourlyHorizon.hourLimit))
        let dayBuckets = hourlyDayBuckets(for: hours, daily: band.daily)

        return VStack(alignment: .leading, spacing: 12) {
            HStack {
                Label("Hourly Explorer", systemImage: "clock.fill")
                    .font(.headline)
                Spacer()
                Text("\(hours.count)h")
                    .font(.caption.weight(.semibold).monospacedDigit())
                    .foregroundStyle(.secondary)
            }

            Picker("Horizon", selection: $screen.hourlyHorizon) {
                ForEach(HourlyHorizon.allCases) { horizon in
                    Text(horizon.rawValue).tag(horizon)
                }
            }
            .pickerStyle(.segmented)

            if let highlights = band.hourlyHighlights {
                hourlyHighlightsStrip(highlights)
            }

            ScrollViewReader { proxy in
                if dayBuckets.count > 1 {
                    // Scrolls the strip rather than filtering it, so this is a menu of actions, not a picker.
                    Menu {
                        ForEach(dayBuckets, id: \.dayKey) { bucket in
                            Button(bucket.label) {
                                withAnimation {
                                    proxy.scrollTo(bucket.firstHourId, anchor: .leading)
                                }
                            }
                        }
                    } label: {
                        Label("Jump to Day", systemImage: "calendar")
                    }
                    .menuOrder(.fixed)
                    .fixedSize()
                }

                ScrollView(.horizontal, showsIndicators: false) {
                    LazyHStack(spacing: 10) {
                        ForEach(hours) { hour in
                            VStack(spacing: 5) {
                                Text(formattedHourDayTag(hour))
                                    .font(.caption2)
                                    .foregroundStyle(.tertiary)
                                Text(formattedHour(hour))
                                    .font(.caption2.weight(.semibold))
                                    .foregroundStyle(.secondary)
                                Image(systemName: snowSymbol(for: hour))
                                    .font(.title3)
                                    .foregroundStyle(.cyan)
                                Text(store.formatSnow(hour.snowfallCm))
                                    .font(.subheadline.weight(.bold))
                                if hour.snowP90Cm > hour.snowP10Cm {
                                    Text(
                                        store.formatSnowRange(
                                            SnowRange(
                                                p10Cm: hour.snowP10Cm,
                                                p50Cm: hour.snowfallCm,
                                                p90Cm: hour.snowP90Cm
                                            )
                                        )
                                    )
                                    .font(.caption2)
                                    .foregroundStyle(.secondary)
                                    .lineLimit(1)
                                    .minimumScaleFactor(0.8)
                                }
                                Text(store.formatTemp(hour.tempC))
                                    .font(.caption)
                                Text(store.formatWind(hour.windGustKph))
                                    .font(.caption2)
                                    .foregroundStyle(.secondary)
                                Text("\(String(format: "%.0f:1", hour.slr)) · \(Int(hour.precipProbPct.rounded()))%")
                                    .font(.caption2)
                                    .foregroundStyle(.secondary)
                                    .lineLimit(1)
                            }
                            .frame(width: 76)
                            .padding(.vertical, 10)
                            .padding(.horizontal, 6)
                            .background(Color.primary.opacity(0.05), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                            .accessibilityElement(children: .combine)
                            .id(hour.id)
                        }
                    }
                }
            }
        }
        .padding(16)
        .cirqueGlassCard(cornerRadius: 18)
    }

    @ViewBuilder
    private func hourlyHighlightsStrip(_ highlights: HourlyHighlights) -> some View {
        if isCompactWidth {
            LazyVGrid(
                columns: [
                    GridItem(.flexible(), spacing: 8),
                    GridItem(.flexible(), spacing: 8)
                ],
                spacing: 8
            ) {
                hourlyHighlightItems(highlights, expandWidth: true)
            }
        } else {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 10) {
                    hourlyHighlightItems(highlights, expandWidth: false)
                }
            }
        }
    }

    @ViewBuilder
    private func hourlyHighlightItems(_ highlights: HourlyHighlights, expandWidth: Bool) -> some View {
        if let peakSnow = highlights.peakSnowHour {
            highlightPill(
                title: "Peak Snow",
                value: "\(store.formatSnow(peakSnow.snowfallCm))/hr",
                detail: "\(formattedShortTime(peakSnow.time)) • \(String(format: "%.0f:1", peakSnow.slr))",
                expandWidth: expandWidth
            )
        }
        if let peakGust = highlights.peakGustHour {
            highlightPill(
                title: "Peak Gust",
                value: store.formatWind(peakGust.windGustKph),
                detail: formattedShortTime(peakGust.time),
                expandWidth: expandWidth
            )
        }
        highlightPill(
            title: "Temp Span",
            value: "\(store.formatTemp(highlights.minTempC)) – \(store.formatTemp(highlights.maxTempC))",
            detail: "Horizon",
            expandWidth: expandWidth
        )
        if let minLine = highlights.minSnowLineM, let maxLine = highlights.maxSnowLineM {
            highlightPill(
                title: "Snow Line",
                value: "\(store.formatElevation(minLine)) – \(store.formatElevation(maxLine))",
                detail: "Min – Max",
                expandWidth: expandWidth
            )
        }
        highlightPill(
            title: "24h / 72h / 7d",
            value: "\(store.formatSnow(highlights.total24hSnowCm)) / \(store.formatSnow(highlights.total72hSnowCm))",
            detail: "7d: \(store.formatSnow(highlights.total7dSnowCm))",
            expandWidth: expandWidth
        )
    }

    private func highlightPill(title: String, value: String, detail: String, expandWidth: Bool = false) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(title.uppercased())
                .font(.caption2.weight(.semibold))
                .foregroundStyle(.secondary)
                .lineLimit(1)
            Text(value)
                .font(.caption.weight(.bold))
                .foregroundStyle(.primary)
                .lineLimit(1)
                .minimumScaleFactor(0.85)
            Text(detail)
                .font(.caption2)
                .foregroundStyle(.secondary)
                .lineLimit(1)
        }
        .frame(maxWidth: expandWidth ? .infinity : nil, alignment: .leading)
        .padding(.horizontal, 10)
        .padding(.vertical, 8)
        .background(Color.cyan.opacity(0.09), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
    }

    private func hourlyDayBuckets(
        for hours: [HourlyPoint],
        daily: [DailySummary]
    ) -> [(dayKey: String, label: String, firstHourId: String)] {
        let dayNamesByDate = Dictionary(daily.map { ($0.date, $0.dayName) }, uniquingKeysWith: { first, _ in first })
        var seen: Set<String> = []
        var buckets: [(dayKey: String, label: String, firstHourId: String)] = []

        for hour in hours {
            let dayKey = String(hour.time.prefix(10))
            guard !dayKey.isEmpty, seen.insert(dayKey).inserted else { continue }
            let label: String
            if let dayName = dayNamesByDate[dayKey] {
                label = "\(dayName) \(dayKey.suffix(2))"
            } else if let date = hour.parsedDate {
                label = date.formatted(.dateTime.weekday(.abbreviated).day())
            } else {
                label = dayKey
            }
            buckets.append((dayKey: dayKey, label: label, firstHourId: hour.id))
        }
        return buckets
    }

    private func formattedHourDayTag(_ hour: HourlyPoint) -> String {
        if let date = hour.parsedDate {
            return date.formatted(.dateTime.weekday(.abbreviated))
        }
        return String(hour.time.prefix(10).suffix(5))
    }

    private func formattedShortTime(_ iso: String) -> String {
        if let date = try? Date.ISO8601FormatStyle().parse(iso) {
            return date.formatted(.dateTime.weekday(.abbreviated).hour(.defaultDigits(amPM: .abbreviated)))
        }
        return String(iso.dropFirst(11).prefix(5))
    }

    private func dailyForecastSection(band: BandForecast) -> some View {
        let days = Array(band.daily.prefix(15))
        let overallMin = days.map(\.tempMinC).min() ?? -10.0
        let overallMax = days.map(\.tempMaxC).max() ?? 0.0
        let span = max(overallMax - overallMin, 1.0)
        let totalSnowCm = days.reduce(0.0) { $0 + $1.snow.p50Cm }

        return VStack(alignment: .leading, spacing: 12) {
            HStack {
                Label("\(days.count)-Day Forecast", systemImage: "calendar")
                    .font(.headline)
                Spacer()
                Text("Total \(store.formatSnow(totalSnowCm))")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(.cyan)
            }

            ForEach(days) { day in
                VStack(alignment: .leading, spacing: 6) {
                    HStack(spacing: 8) {
                        Text(day.dayName)
                            .font(.subheadline.weight(.semibold))
                            .frame(width: 38, alignment: .leading)

                        Text(store.formatSnowRange(day.snow))
                            .font(.subheadline.weight(.bold))
                            .foregroundStyle(.cyan)
                            .frame(minWidth: 56, alignment: .leading)

                        Spacer(minLength: 4)

                        Text(store.formatTemp(day.tempMinC))
                            .font(.caption.monospacedDigit())
                            .foregroundStyle(.secondary)
                            .frame(minWidth: 36, alignment: .trailing)

                        temperatureRangeBar(day: day, overallMin: overallMin, span: span)

                        Text(store.formatTemp(day.tempMaxC))
                            .font(.caption.monospacedDigit().weight(.medium))
                            .frame(minWidth: 36, alignment: .leading)
                    }

                    HStack(spacing: 6) {
                        Text(day.snowQuality.displayName)
                            .font(.caption2.weight(.semibold))
                            .foregroundStyle(.cyan)
                        Text("•")
                            .font(.caption2)
                            .foregroundStyle(.secondary)
                        Text("\(Int(day.confidencePct.rounded()))% conf")
                            .font(.caption2.weight(.medium))
                            .foregroundStyle(.secondary)
                        Text("•")
                            .font(.caption2)
                            .foregroundStyle(.secondary)
                        Text(day.summary)
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                }
                .padding(.vertical, 6)
                if day.id != days.last?.id {
                    Divider()
                }
            }
        }
        .padding(16)
        .cirqueGlassCard(cornerRadius: 18)
    }

    private func temperatureRangeBar(day: DailySummary, overallMin: Double, span: Double) -> some View {
        GeometryReader { geo in
            let width = max(geo.size.width, 1)
            let lowFrac = max(0.0, min(1.0, (day.tempMinC - overallMin) / span))
            let highFrac = max(lowFrac, min(1.0, (day.tempMaxC - overallMin) / span))
            let startX = width * lowFrac
            let barWidth = min(width - startX, max(8.0, width * (highFrac - lowFrac)))

            ZStack(alignment: .leading) {
                Capsule()
                    .fill(Color.primary.opacity(0.10))
                Capsule()
                    .fill(
                        LinearGradient(
                            colors: temperatureBarColors(minC: day.tempMinC, maxC: day.tempMaxC),
                            startPoint: .leading,
                            endPoint: .trailing
                        )
                    )
                    .frame(width: barWidth)
                    .offset(x: startX)
            }
        }
        .frame(minWidth: 64, maxWidth: 112)
        .frame(height: 6)
    }

    private func temperatureBarColors(minC: Double, maxC: Double) -> [Color] {
        if maxC <= -8.0 {
            return [.indigo, .blue, .cyan]
        }
        if maxC <= 0.0 {
            return [.blue, .cyan, .mint]
        }
        if minC < 0.0 {
            return [.cyan, .mint, .yellow, .orange]
        }
        return [.mint, .yellow, .orange]
    }

    private func modelComparisonSection(models: [ModelBreakdown]) -> some View {
        let maxSnow = max(models.map(\.snow48hCm).max() ?? 1.0, 1.0)
        return VStack(alignment: .leading, spacing: 12) {
            Label("Multi-Model Ensemble (48h)", systemImage: "square.stack.3d.up.fill")
                .font(.headline)

            ForEach(models) { model in
                VStack(alignment: .leading, spacing: 6) {
                    HStack {
                        Text(model.displayName)
                            .font(.subheadline.weight(.semibold))
                        Text("(\(String(format: "%.1f", model.resolutionKm)) km)")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                        Spacer()
                        Text("Wt \(Int((model.weight * 100).rounded()))%")
                            .font(.caption2)
                            .foregroundStyle(.secondary)
                        Text(store.formatSnow(model.snow48hCm))
                            .font(.subheadline.weight(.bold))
                    }

                    Gauge(value: min(maxSnow, max(0.0, model.snow48hCm)), in: 0.0...maxSnow) {
                        EmptyView()
                    }
                    .gaugeStyle(.linearCapacity)
                    .tint(.indigo)
                    .accessibilityHidden(true)
                }
            }
        }
        .padding(16)
        .cirqueGlassCard(cornerRadius: 18)
    }

    private func snotelObservationsSection(observations: ObservationsResponse?) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            Label("Live SNOTEL & Mountain Stations", systemImage: "sensor.tag.radiowaves.forward.fill")
                .font(.headline)

            if let observations, !observations.stations.isEmpty {
                ForEach(observations.stations) { station in
                    VStack(alignment: .leading, spacing: 6) {
                        HStack {
                            Text(station.stationName)
                                .font(.subheadline.weight(.semibold))
                            Text(station.network)
                                .font(.caption2.weight(.semibold))
                                .padding(.horizontal, 6)
                                .padding(.vertical, 2)
                                .background(Color.green.opacity(0.16), in: Capsule())
                            Spacer()
                            Text(store.formatElevation(station.elevationM))
                                .font(.caption)
                                .foregroundStyle(.secondary)
                        }

                        HStack(spacing: 16) {
                            Label("Depth \(store.formatSnow(station.snowDepthCm, decimals: 0))", systemImage: "ruler")
                            Label("24h \(snow24hText(station))", systemImage: "snowflake")
                                .accessibilityLabel(
                                    "24h snow \(station.spokenText(.snow24hCm) { store.formatSnow($0) })"
                                )
                            Label("SWE \(sweText(station))", systemImage: "drop.fill")
                                .accessibilityLabel(
                                    "Snow water \(station.spokenText(.sweMm) { "\(Int($0.rounded())) mm" })"
                                )
                            Spacer()
                            Text(station.text(.tempC) { store.formatTemp($0) })
                                .accessibilityLabel(
                                    "Temperature \(station.spokenText(.tempC) { store.formatTemp($0) })"
                                )
                        }
                        .font(.caption)
                        .foregroundStyle(.secondary)
                    }
                    .padding(12)
                    .background(Color.primary.opacity(0.04), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                }
            } else if observations?.silentStationsText == nil {
                Text(noStationsText)
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            if let silentStationsText = observations?.silentStationsText {
                Text(silentStationsText)
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
        }
        .padding(16)
        .cirqueGlassCard(cornerRadius: 18)
    }

    private var noStationsText: String {
        if store.activePointLocation != nil || store.selectedResort?.stations.isEmpty == true {
            return "No nearby weather stations linked for this mountain."
        }
        if store.currentObservations != nil { return "No recent station readings." }
        return store.isLoading ? "Loading station readings…" : "Station readings could not be loaded."
    }

    private func snow24hText(_ station: SnotelObservation) -> String {
        station.text(.snow24hCm) { store.formatSnow($0) }
    }

    private func sweText(_ station: SnotelObservation) -> String {
        station.text(.sweMm) { "\(Int($0.rounded())) mm" }
    }

    private func spokenStationText(_ station: SnotelObservation) -> String {
        let past24h = station.spokenText(.snow24hCm) { store.formatSnow($0) }
        return "Past 24h: \(past24h). Base: \(store.formatSnow(station.snowDepthCm))"
    }

    private func snowpackText(_ station: SnotelObservation) -> String {
        let water = station.isMissing(.sweMm) ? "" : " (\(sweText(station)) SWE)"
        let depth = "Snowpack: \(station.stationName) reports "
            + "\(store.formatSnow(station.snowDepthCm, decimals: 0)) depth\(water)"
        return station.isMissing(.snow24hCm)
            ? "\(depth). It did not report the last 24h."
            : "\(depth) and \(snow24hText(station)) in the last 24h."
    }

    private func mountainReportSection(
        forecast: ForecastResponse,
        band: BandForecast,
        observations: ObservationsResponse?
    ) -> some View {
        let base = forecast.bands.base
        let summit = forecast.bands.summit
        let extendedDays = Array(band.daily.dropFirst(2).prefix(5))
        let extendedSnowCm = extendedDays.reduce(0.0) { $0 + $1.snow.p50Cm }
        let primaryStation = observations?.stations.first

        return VStack(alignment: .leading, spacing: 10) {
            HStack {
                Label("Mountain Weather Report", systemImage: "doc.text.magnifyingglass")
                    .font(.headline)
                Spacer()
                Text("\(Int(forecast.briefing.modelAgreementPct.rounded()))% Consensus")
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(.secondary)
            }

            VStack(alignment: .leading, spacing: 8) {
                Text(
                    "Short-Term (0–48h): Expect \(store.formatSnowRange(band.snow48h)) at \(store.formatElevation(band.elevationM)) (\(store.formatSnow(base.snow48h.p50Cm)) base to \(store.formatSnow(summit.snow48h.p50Cm)) summit). Best window: \(formattedBriefingText(forecast.briefing.bestWindow)). \(formattedBriefingText(forecast.briefing.snowQualityNote))"
                )
                .font(.caption)

                Text(
                    "Extended (Days 3–7): \(store.formatSnow(extendedSnowCm)) additional snow expected."
                )
                .font(.caption)
                .foregroundStyle(.secondary)

                if let station = primaryStation {
                    Text(snowpackText(station))
                    .font(.caption)
                    .foregroundStyle(.secondary)
                }
            }
        }
        .padding(16)
        .cirqueGlassCard(cornerRadius: 18)
    }

    private func provenanceFooter(provenance: Provenance) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text("Cirque Engine \(provenance.engineVersion) • ML \(provenance.mlModelVersion)")
            Text("Sources: \(provenance.dataSources.joined(separator: ", "))")
        }
        .font(.caption2)
        .foregroundStyle(.secondary)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 4)
    }

    private func formattedHour(_ hour: HourlyPoint) -> String {
        if let date = hour.parsedDate {
            return date.formatted(.dateTime.hour(.defaultDigits(amPM: .abbreviated)))
        }
        return String(hour.time.dropFirst(11).prefix(5))
    }

    private func snowSymbol(for hour: HourlyPoint) -> String {
        if hour.snowfallCm >= 2.0 {
            return "cloud.snow.fill"
        }
        if hour.windKph >= 35.0 {
            return "wind"
        }
        return "cloud.fill"
    }

    private func formattedBriefingText(_ text: String) -> String {
        CirqueUnits.formatText(text, unit: store.unitSystem)
    }

    private func windHoldColor(_ risk: WindHoldRisk) -> Color {
        switch risk {
        case .low: .green
        case .moderate: .orange
        case .high: .red
        }
    }
}
