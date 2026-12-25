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

    private var observedStation: SnotelObservation? {
        store.observations[slug]?.stations.first
    }

    /// Set when the forecast on screen is not live: the cached copy or the bundled preview.
    private var staleStatusLabel: String? {
        let cachedAt = store.forecastCachedAt[slug]
        if store.usingOfflineFallback {
            return store.offlineStatusLabel(for: cachedAt)
        }
        if let cachedAt {
            return "Couldn't refresh · Cached \(ResortStore.formatCachedAge(since: cachedAt))"
        }
        return nil
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 32) {
                Picker("Elevation Band", selection: $selectedBand) {
                    ForEach(ElevationBandKey.allCases) { key in
                        Text(key.title).tag(key)
                    }
                }
                .pickerStyle(.segmented)

                if let forecast {
                    let band = forecast.bands[selectedBand]

                    if let staleStatusLabel {
                        Label(staleStatusLabel, systemImage: "clock.arrow.circlepath")
                            .font(.callout)
                            .foregroundStyle(.secondary)
                    }

                    VStack(alignment: .leading, spacing: 12) {
                        Text(forecast.briefing.headline)
                            .font(.title3)
                        if !forecast.briefing.snowQualityNote.isEmpty {
                            Text(forecast.briefing.snowQualityNote)
                                .font(.callout)
                                .foregroundStyle(.secondary)
                        }
                    }

                    HStack(spacing: 32) {
                        TVMetricBlock(title: "24h Snow", value: store.formatSnowRange(band.snow24h))
                        TVMetricBlock(title: "48h Snow", value: store.formatSnowRange(band.snow48h))
                        TVMetricBlock(title: "7d Snow", value: store.formatSnowRange(band.snow7d))
                        TVMetricBlock(title: "Temp", value: store.formatTemp(band.currentTempC))
                        TVMetricBlock(title: "Wind", value: store.formatWind(band.currentWindKph))
                        TVMetricBlock(title: "Elevation", value: store.formatElevation(band.elevationM))
                    }

                    if !band.daily.isEmpty {
                        VStack(alignment: .leading, spacing: 16) {
                            Text("Daily Outlook")
                                .font(.title2)
                            ForEach(band.daily.prefix(7)) { day in
                                HStack {
                                    Text(day.date)
                                        .font(.headline)
                                        .frame(width: 160, alignment: .leading)
                                    Text(store.formatSnowRange(day.snow))
                                        .font(.headline)
                                        .monospacedDigit()
                                    Spacer()
                                    Text("\(store.formatTemp(day.tempMinC)) / \(store.formatTemp(day.tempMaxC))")
                                        .foregroundStyle(.secondary)
                                }
                                .padding(.vertical, 8)
                                Divider()
                            }
                        }
                    }
                } else if store.isLoading || !hasAttemptedLoad {
                    ProgressView("Loading forecast…")
                } else {
                    ContentUnavailableView {
                        Label("Forecast Unavailable", systemImage: "cloud.snow")
                    } description: {
                        Text(store.lastError ?? "Check your connection and try again.")
                    } actions: {
                        Button("Retry") {
                            Task { await store.selectResort(slug) }
                        }
                    }
                }

                if let station = observedStation {
                    VStack(alignment: .leading, spacing: 16) {
                        Text("Observed")
                            .font(.title2)
                        HStack(spacing: 32) {
                            TVMetricBlock(title: "Past 24h", value: store.formatSnow(station.snow24hCm))
                            TVMetricBlock(title: "Past 72h", value: store.formatSnow(station.snow72hCm))
                            TVMetricBlock(title: "Snow Depth", value: store.formatSnow(station.snowDepthCm, decimals: 0))
                        }
                        Text(station.stationName)
                            .font(.callout)
                            .foregroundStyle(.secondary)
                    }
                }

                Button {
                    store.toggleFavorite(slug)
                } label: {
                    Label(
                        store.isFavorite(slug) ? "Remove from Favorites" : "Add to Favorites",
                        systemImage: store.isFavorite(slug) ? "star.fill" : "star"
                    )
                }
            }
            .padding(48)
        }
        .navigationTitle(resort?.name ?? forecast?.resortName ?? "Resort")
        .task(id: slug) {
            await store.selectResort(slug)
            hasAttemptedLoad = true
        }
    }
}

private struct TVMetricBlock: View {
    let title: String
    let value: String

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(title)
                .font(.caption)
                .foregroundStyle(.secondary)
            Text(value)
                .font(.title3)
                .bold()
                .monospacedDigit()
        }
        .padding(20)
        .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 16))
    }
}
