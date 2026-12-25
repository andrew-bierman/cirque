import CirqueCore
import SwiftUI

struct WatchResortDetailView: View {
    @Bindable var store: ResortStore
    let slug: String

    @State private var selectedBand: ElevationBandKey = .summit
    @State private var load = WatchDetailLoad()

    private var resort: Resort? {
        store.resorts.first { $0.slug == slug }
    }

    private var forecast: ForecastResponse? {
        store.forecasts[slug]
    }

    /// Bundled sample readings are never shown as observed.
    private var observedStation: SnotelObservation? {
        guard !store.hasSampleObservations(for: slug) else { return nil }
        return store.observations[slug]?.stations.first
    }

    private var statusLabel: String? {
        store.forecastSource(for: slug).flatMap {
            WatchDataStatus.label(for: $0, isRefreshing: load.isRefreshing(slug))
        }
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

    var body: some View {
        List {
            if let forecast {
                let band = forecast.bands[selectedBand]

                if let statusLabel {
                    Section {
                        Text(statusLabel)
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                    }
                }

                Section {
                    Picker("Elevation", selection: $selectedBand) {
                        ForEach(ElevationBandKey.allCases) { key in
                            Text(key.title).tag(key)
                        }
                    }
                }

                Section("Snow Forecast") {
                    LabeledContent("24h", value: store.formatSnowRange(band.snow24h))
                    LabeledContent("48h", value: store.formatSnowRange(band.snow48h))
                    LabeledContent("7d", value: store.formatSnowRange(band.snow7d))
                    LabeledContent("Overnight", value: store.formatSnow(band.snowOvernightCm, decimals: 0))
                }

                Section("Conditions") {
                    LabeledContent("Temp", value: store.formatTemp(band.currentTempC))
                    LabeledContent("Wind", value: store.formatWind(band.currentWindKph))
                    LabeledContent("Elevation", value: store.formatElevation(band.elevationM))
                    LabeledContent("SLR", value: String(format: "%.0f:1", band.avgSlr24h))
                }

                Section("Briefing") {
                    Text(forecast.briefing.headline)
                        .font(.footnote)
                    if !forecast.briefing.bestWindow.isEmpty {
                        LabeledContent("Best Window", value: forecast.briefing.bestWindow)
                    }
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
                    LabeledContent("Past 24h", value: store.formatSnow(station.snow24hCm))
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
            }
        }
        .navigationTitle(resort?.name ?? forecast?.resortName ?? "Resort")
        .task(id: slug) {
            await loadForecast()
        }
    }
}
