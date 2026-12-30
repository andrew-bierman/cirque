import CirqueCore
import SwiftUI

struct TVResortDetailView: View {
    @Bindable var store: ResortStore
    let slug: String

    @State private var selectedBand: ElevationBandKey = .summit
    @State private var hasAttemptedLoad = false

    private var resort: Resort? {
        store.resorts.first { $0.slug == slug }
    }

    private var forecast: ForecastResponse? {
        store.forecasts[slug]
    }

    /// The store seeds sample readings for one resort; those are never shown as observed.
    private var observedStation: SnotelObservation? {
        store.stationReadings(for: slug)?.stations.first
    }

    private var isLoading: Bool {
        store.isLoading || !hasAttemptedLoad
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 40) {
                Button {
                    store.toggleFavorite(slug)
                } label: {
                    Label(
                        store.isFavorite(slug) ? "Remove from Favorites" : "Add to Favorites",
                        systemImage: store.isFavorite(slug) ? "star.fill" : "star"
                    )
                }
                .accessibilityIdentifier("tv-favorite-toggle")
                .frame(maxWidth: .infinity, alignment: .leading)
                .focusSection()

                if let forecast {
                    forecastSections(forecast)
                } else if isLoading {
                    ProgressView("Loading forecast…")
                        .frame(maxWidth: .infinity)
                } else {
                    ContentUnavailableView {
                        Label("Forecast Unavailable", systemImage: "cloud.snow")
                    } description: {
                        Text(store.lastError ?? "Check your connection and try again.")
                    } actions: {
                        Button("Retry") { refresh() }
                    }
                }

                if let station = observedStation {
                    observedSection(station)
                }
            }
            .padding(48)
        }
        .onPlayPauseCommand { refresh() }
        .navigationTitle(resort?.name ?? forecast?.resortName ?? "Resort")
        .task(id: slug) {
            hasAttemptedLoad = false
            await store.selectResort(slug)
            hasAttemptedLoad = true
        }
    }

    @ViewBuilder
    private func forecastSections(_ forecast: ForecastResponse) -> some View {
        let band = forecast.bands[selectedBand]
        let unit = store.unitSystem

        Picker("Elevation Band", selection: $selectedBand) {
            ForEach(ElevationBandKey.allCases) { key in
                Text(key.title).tag(key)
            }
        }
        .pickerStyle(.segmented)
        .accessibilityIdentifier("tv-band-picker")

        TimelineView(.everyMinute) { context in
            VStack(alignment: .leading, spacing: 8) {
                if let status = TVDashboardModel.forecastStatus(
                    store: store, slug: slug, isLoading: store.isRefreshingForecast(for: slug), now: context.date
                ) {
                    TVStatusLabel(status: status)
                }
                if let status = store.forecastStatus(for: slug, now: context.date), status.state != .sample {
                    Text(status.madeLabel)
                        .font(.callout)
                        .foregroundStyle(.secondary)
                }
            }
        }

        VStack(alignment: .leading, spacing: 12) {
            Text(CirqueUnits.formatText(forecast.briefing.headline, unit: unit))
                .font(.title3)
            if !forecast.briefing.snowQualityNote.isEmpty {
                Text(CirqueUnits.formatText(forecast.briefing.snowQualityNote, unit: unit))
                    .font(.callout)
                    .foregroundStyle(.secondary)
            }
            if !forecast.briefing.bestWindow.isEmpty {
                Label("Best window: \(CirqueUnits.formatText(forecast.briefing.bestWindow, unit: unit))", systemImage: "clock")
                    .font(.callout)
                    .foregroundStyle(.cyan)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .tvFocusablePanel(tint: forecast.briefing.powderDayAlert ? .cyan : nil)
        .accessibilityElement(children: .combine)

        let activeAlerts = store.selectedResortSlug == slug ? store.activeAlerts() : []
        if !activeAlerts.isEmpty {
            VStack(alignment: .leading, spacing: 14) {
                Label("Active Weather Alerts", systemImage: "exclamationmark.triangle.fill")
                    .font(.title3)
                    .foregroundStyle(tvAlertColor(activeAlerts[0].severity))
                    .accessibilityAddTraits(.isHeader)
                ForEach(activeAlerts) { alert in
                    VStack(alignment: .leading, spacing: 6) {
                        HStack {
                            Text(alert.event)
                                .font(.headline)
                                .foregroundStyle(tvAlertColor(alert.severity))
                            Spacer()
                            Text(alert.severity.displayName)
                                .font(.caption.weight(.semibold))
                                .foregroundStyle(tvAlertColor(alert.severity))
                        }
                        Text(alert.headline)
                            .font(.callout)
                            .foregroundStyle(.secondary)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .tvFocusablePanel(tint: tvAlertColor(alert.severity))
                    .accessibilityElement(children: .combine)
                }
            }
            .focusSection()
        }

        TVMetricGrid {
            TVMetricBlock(
                title: "24h Snow", value: store.formatSnowRange(band.snow24h),
                spokenTitle: "Snow in the next 24 hours",
                spokenValue: TVDashboardModel.spokenSnowRange(band.snow24h, unit: unit)
            )
            .equatable()
            TVMetricBlock(
                title: "48h Snow", value: store.formatSnowRange(band.snow48h),
                spokenTitle: "Snow in the next 48 hours",
                spokenValue: TVDashboardModel.spokenSnowRange(band.snow48h, unit: unit)
            )
            .equatable()
            TVMetricBlock(
                title: "7d Snow", value: store.formatSnowRange(band.snow7d),
                spokenTitle: "Snow in the next 7 days",
                spokenValue: TVDashboardModel.spokenSnowRange(band.snow7d, unit: unit)
            )
            .equatable()
            TVMetricBlock(
                title: "Powder Score",
                value: String(format: "%.1f / 10", band.powderScore),
                spokenValue: String(format: "%.1f out of 10, %@", band.powderScore, band.snowQuality.displayName)
            )
            .equatable()
            TVMetricBlock(title: "Snow Quality", value: band.snowQuality.displayName)
                .equatable()
            TVMetricBlock(title: "Wind Hold", value: forecast.briefing.windHoldRisk.displayName)
                .equatable()
            TVMetricBlock(title: "Temp", value: store.formatTemp(band.currentTempC), spokenTitle: "Temperature")
                .equatable()
            TVMetricBlock(title: "Wind", value: store.formatWind(band.currentWindKph))
                .equatable()
            TVMetricBlock(title: "Elevation", value: store.formatElevation(band.elevationM))
                .equatable()
        }

        let stormWaves = StormWaveAnalyzer.detectWaves(in: band.hourly)
        if !stormWaves.isEmpty {
            VStack(alignment: .leading, spacing: 16) {
                Label("Storm Waves", systemImage: "cloud.snow.fill")
                    .font(.title2)
                    .foregroundStyle(.cyan)
                    .accessibilityAddTraits(.isHeader)
                TVMetricGrid {
                    ForEach(stormWaves.prefix(3)) { wave in
                        VStack(alignment: .leading, spacing: 6) {
                            Text(store.formatSnow(wave.totalSnowCm, decimals: 1))
                                .font(.title3.bold().monospacedDigit())
                                .foregroundStyle(.cyan)
                            Text("\(wave.durationHours)h pulse • peak \(store.formatSnow(wave.peakRateCmPerHour, decimals: 1))/h")
                                .font(.callout.monospacedDigit())
                                .foregroundStyle(.secondary)
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .tvFocusablePanel(tint: wave.isMajor ? .cyan : nil)
                        .accessibilityElement(children: .combine)
                    }
                }
            }
            .focusSection()
        }

        if !band.daily.isEmpty {
            VStack(alignment: .leading, spacing: 16) {
                Text("Daily Outlook")
                    .font(.title2)
                    .accessibilityAddTraits(.isHeader)
                ForEach(band.daily.prefix(7)) { day in
                    dailyRow(day)
                }
            }
            .focusSection()
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("tv-daily-outlook")
        }
    }

    private func dailyRow(_ day: DailySummary) -> some View {
        let name = TVDashboardModel.dayLabel(day.date)
        let low = store.formatTemp(day.tempMinC)
        let high = store.formatTemp(day.tempMaxC)
        return HStack(spacing: 32) {
            Text(name)
                .font(.headline)
                .frame(minWidth: 400, alignment: .leading)
            Text(store.formatSnowRange(day.snow))
                .font(.headline)
                .monospacedDigit()
            Spacer()
            Text("\(low) / \(high)")
                .foregroundStyle(.secondary)
        }
        .tvFocusablePanel()
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(name)
        .accessibilityValue(
            "\(TVDashboardModel.spokenSnowRange(day.snow, unit: store.unitSystem)) of snow, low \(low), high \(high)"
        )
    }

    private func observedSection(_ station: SnotelObservation) -> some View {
        let unit = store.unitSystem
        return VStack(alignment: .leading, spacing: 16) {
            Text("Observed")
                .font(.title2)
                .accessibilityAddTraits(.isHeader)
            Text(station.stationName)
                .font(.callout)
                .foregroundStyle(.secondary)
            TVMetricGrid {
                TVMetricBlock(
                    title: "Past 24h", value: station.text(.snow24hCm) { store.formatSnow($0) },
                    spokenTitle: "Snow in the past 24 hours",
                    spokenValue: station.spokenText(.snow24hCm) {
                        TVDashboardModel.spokenSnow($0, unit: unit, decimals: 1)
                    }
                )
                TVMetricBlock(
                    title: "Past 72h", value: station.text(.snow72hCm) { store.formatSnow($0) },
                    spokenTitle: "Snow in the past 72 hours",
                    spokenValue: station.spokenText(.snow72hCm) {
                        TVDashboardModel.spokenSnow($0, unit: unit, decimals: 1)
                    }
                )
                TVMetricBlock(
                    title: "Snow Depth", value: store.formatSnow(station.snowDepthCm, decimals: 0),
                    spokenValue: TVDashboardModel.spokenSnow(station.snowDepthCm, unit: unit)
                )
            }
        }
    }

    private func refresh() {
        guard !store.isLoading else { return }
        Task { await store.selectResort(slug) }
    }

    private func tvAlertColor(_ severity: AlertSeverity) -> Color {
        switch severity {
        case .extreme, .severe: .red
        case .moderate: .orange
        case .minor, .unknown: .yellow
        }
    }
}

private struct TVMetricGrid<Content: View>: View {
    @ViewBuilder let content: Content

    var body: some View {
        LazyVGrid(
            columns: [GridItem(.adaptive(minimum: 250), spacing: 24)],
            alignment: .leading,
            spacing: 24
        ) {
            content
        }
        .focusSection()
    }
}

private struct TVMetricBlock: View, Equatable {
    let title: String
    let value: String
    let spokenTitle: String?
    let spokenValue: String?

    init(
        title: String,
        value: String,
        spokenTitle: String? = nil,
        spokenValue: String? = nil
    ) {
        self.title = title
        self.value = value
        self.spokenTitle = spokenTitle
        self.spokenValue = spokenValue
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(title)
                .font(.caption)
                .foregroundStyle(.secondary)
            Text(value)
                .font(.title3)
                .bold()
                .monospacedDigit()
                .lineLimit(1)
                .minimumScaleFactor(0.6)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .tvFocusablePanel()
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(spokenTitle ?? title)
        .accessibilityValue(spokenValue ?? value)
    }
}

private extension View {
    /// tvOS scrolls only by moving focus, so read-only content has to be focusable to be reachable.
    func tvFocusablePanel(tint: Color? = nil) -> some View {
        modifier(TVFocusablePanel(tint: tint))
    }
}

private struct TVFocusablePanel: ViewModifier {
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency
    let tint: Color?
    @FocusState private var isFocused: Bool

    func body(content: Content) -> some View {
        let shape = RoundedRectangle(cornerRadius: 16, style: .continuous)
        let padded = content.padding(20)

        Group {
            if reduceTransparency {
                opaquePanel(padded, in: shape)
            } else if #available(tvOS 26.0, *) {
                padded.glassEffect(resolvedGlass, in: shape)
            } else if let tint {
                padded
                    .background(tint.opacity(isFocused ? 0.24 : 0.14), in: shape)
                    .background(
                        isFocused ? AnyShapeStyle(.thickMaterial) : AnyShapeStyle(.ultraThinMaterial),
                        in: shape
                    )
            } else {
                padded.background(
                    isFocused ? AnyShapeStyle(.thickMaterial) : AnyShapeStyle(.ultraThinMaterial),
                    in: shape
                )
            }
        }
        .focusable()
        .focused($isFocused)
    }

    @ViewBuilder
    private func opaquePanel(_ content: some View, in shape: RoundedRectangle) -> some View {
        let fill = isFocused ? Color(uiColor: .gray) : Color(uiColor: .darkGray)
        if let tint {
            content
                .background(tint.opacity(isFocused ? 0.34 : 0.22), in: shape)
                .background(fill, in: shape)
                .overlay(shape.strokeBorder(tint.opacity(isFocused ? 0.85 : 0.45), lineWidth: isFocused ? 2 : 1))
        } else {
            content
                .background(fill, in: shape)
                .overlay(shape.strokeBorder(Color.primary.opacity(isFocused ? 0.55 : 0.20), lineWidth: isFocused ? 2 : 1))
        }
    }

    @available(tvOS 26.0, *)
    private var resolvedGlass: Glass {
        var glass: Glass = .regular
        if let tint {
            glass = glass.tint(tint.opacity(0.32))
        }
        if isFocused {
            glass = glass.interactive()
        }
        return glass
    }
}
