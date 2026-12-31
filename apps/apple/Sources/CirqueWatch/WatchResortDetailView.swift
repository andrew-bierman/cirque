import CirqueCore
import SwiftUI

struct WatchResortDetailView: View {
    @Bindable var store: ResortStore
    let slug: String

    @State private var selectedBand: ElevationBandKey = .summit
    @State private var load = WatchDetailLoad()

    private var resort: Resort? {
        store.resort(for: slug)
    }

    private var forecast: ForecastResponse? {
        store.forecasts[slug]
    }

    /// Bundled sample readings are never shown as observed.
    private var observedStation: SnotelObservation? {
        store.stationReadings(for: slug)?.stations.first
    }

    private var statusLabel: String? {
        guard let source = store.forecastSource(for: slug) else { return nil }
        return WatchDataStatus.label(for: source, isRefreshing: store.isRefreshingForecast(for: slug))
            ?? store.forecastStatus(for: slug)?.warning
    }

    /// When the forecast was made. Sample data was never made for a real day.
    private var madeLabel: String? {
        guard let status = store.forecastStatus(for: slug), status.state != .sample else { return nil }
        return status.madeLabel
    }

    /// `lastError` describes the selected resort, which may no longer be this one.
    private var loadError: String? {
        store.selectedResortSlug == slug ? store.lastError : nil
    }

    private func loadForecast() async {
        let attempt = load.begin(slug)
        await store.selectResort(slug)
        load.end(attempt, cancelled: Task.isCancelled)
    }

    private func alertColor(_ severity: AlertSeverity) -> Color {
        switch severity {
        case .extreme, .severe: .red
        case .moderate: .orange
        case .minor, .unknown: .yellow
        }
    }

    private func windHoldColor(_ risk: WindHoldRisk) -> Color {
        switch risk {
        case .low: .green
        case .moderate: .orange
        case .high: .red
        }
    }

    var body: some View {
        let now = Date()
        let activeAlerts = store.selectedResortSlug == slug ? store.activeAlerts(now: now) : []

        List {
            if let forecast {
                let band = forecast.bands[selectedBand]
                let storm = WatchResortStormSummary(
                    forecast: forecast,
                    band: selectedBand,
                    activeAlerts: activeAlerts,
                    unitSystem: store.unitSystem
                )

                if statusLabel != nil || madeLabel != nil {
                    Section {
                        if let statusLabel {
                            Text(statusLabel)
                                .font(.footnote)
                                .foregroundStyle(.secondary)
                        }
                        if let madeLabel {
                            Text(madeLabel)
                                .font(.footnote)
                                .foregroundStyle(.secondary)
                        }
                    }
                }

                if !storm.activeAlerts.isEmpty {
                    Section("Weather Alerts") {
                        ForEach(storm.activeAlerts) { alert in
                            VStack(alignment: .leading, spacing: 3) {
                                Label(alert.event, systemImage: "exclamationmark.triangle.fill")
                                    .font(.footnote.weight(.semibold))
                                    .foregroundStyle(alertColor(alert.severity))
                                Text(alert.headline)
                                    .font(.caption2)
                                    .foregroundStyle(.secondary)
                            }
                        }
                    }
                }

                Section {
                    Picker("Elevation", selection: $selectedBand) {
                        ForEach(ElevationBandKey.allCases) { key in
                            Text(key.title).tag(key)
                        }
                    }
                    .sensoryFeedback(.selection, trigger: selectedBand)
                }

                Section("Snow Forecast") {
                    if storm.isPowderDayAlert {
                        Label("Powder Day Alert", systemImage: "snowflake")
                            .font(.footnote.weight(.semibold))
                            .foregroundStyle(.cyan)
                    }
                    LabeledContent("24h", value: store.formatSnowRange(band.snow24h))
                    LabeledContent("48h", value: store.formatSnowRange(band.snow48h))
                    LabeledContent("7d", value: store.formatSnowRange(band.snow7d))
                    LabeledContent("Overnight", value: store.formatSnow(band.snowOvernightCm, decimals: 0))
                    LabeledContent("Score", value: storm.powderScoreText)
                    if let reason = band.powderScoreBreakdown?.summary {
                        Text(reason)
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                    }
                }

                Section("Conditions") {
                    LabeledContent("Quality", value: storm.snowQualityText)
                    LabeledContent("Temp", value: store.formatTemp(band.currentTempC))
                    LabeledContent("Wind", value: store.formatWind(band.currentWindKph))
                    LabeledContent("Wind Hold") {
                        Text(storm.windHoldRisk.displayName)
                            .foregroundStyle(windHoldColor(storm.windHoldRisk))
                    }
                    LabeledContent("Elevation", value: store.formatElevation(band.elevationM))
                    LabeledContent("SLR", value: String(format: "%.0f:1", band.avgSlr24h))
                }

                if !storm.stormWaves.isEmpty {
                    Section("Storm Waves") {
                        ForEach(storm.stormWaves) { wave in
                            VStack(alignment: .leading, spacing: 2) {
                                HStack {
                                    Label("Wave \(wave.index)", systemImage: wave.isMajor ? "cloud.snow.fill" : "snowflake")
                                        .font(.footnote.weight(.semibold))
                                        .foregroundStyle(.cyan)
                                    Spacer()
                                    Text(store.formatSnow(wave.totalSnowCm, decimals: 0))
                                        .font(.footnote.weight(.bold).monospacedDigit())
                                }
                                Text("\(wave.durationHours)h • Peak \(store.formatSnow(wave.peakRateCmPerHour))/h")
                                    .font(.caption2.monospacedDigit())
                                    .foregroundStyle(.secondary)
                            }
                        }
                    }
                }

                Section("Briefing") {
                    Text(storm.formattedHeadline)
                        .font(.footnote)
                    if let bestWindow = storm.formattedBestWindow {
                        LabeledContent("Best Window", value: bestWindow)
                    }
                    LabeledContent("Consensus", value: "\(storm.modelAgreementPct)%")
                }
            } else if !load.hasFinished(slug) {
                Section {
                    ProgressView("Loading forecast…")
                }
            } else {
                Section {
                    Text("Forecast unavailable")
                    if let loadError {
                        Text(loadError)
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                    }
                    Button {
                        Task { await loadForecast() }
                    } label: {
                        Label("Retry", systemImage: "arrow.clockwise")
                    }
                }
            }

            if let station = observedStation {
                Section {
                    LabeledContent("Past 24h", value: station.text(.snow24hCm) { store.formatSnow($0) })
                        .accessibilityValue(station.spokenText(.snow24hCm) { store.formatSnow($0) })
                    LabeledContent("Depth", value: store.formatSnow(station.snowDepthCm, decimals: 0))
                } header: {
                    Text("Observed")
                } footer: {
                    Text(station.stationName)
                }
            }

            Section {
                Button {
                    store.toggleFavorite(slug)
                } label: {
                    Label(
                        store.isFavorite(slug) ? "Remove Favorite" : "Add Favorite",
                        systemImage: store.isFavorite(slug) ? "star.fill" : "star"
                    )
                }
                .sensoryFeedback(.impact, trigger: store.isFavorite(slug))
            }
        }
        .refreshable {
            await store.refreshForecast(for: slug)
        }
        .navigationTitle(resort?.name ?? forecast?.resortName ?? "Resort")
        .task(id: slug) {
            await loadForecast()
        }
    }
}
