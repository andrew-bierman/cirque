import CirqueCore
import SwiftUI

struct TVResortDetailView: View {
    @Bindable var store: ResortStore
    let slug: String

    @State private var selectedBand: ElevationBandKey = .summit

    private var resort: Resort? {
        store.resorts.first { $0.slug == slug }
    }

    private var forecast: ForecastResponse? {
        store.forecasts[slug]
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
                } else {
                    ProgressView("Loading forecast…")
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
