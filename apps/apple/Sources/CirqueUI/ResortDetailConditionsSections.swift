import CirqueCore
import Foundation
import SwiftUI

extension ResortDetailView {
    func modelComparisonSection(models: [ModelBreakdown]) -> some View {
        var maxSnow = 1.0
        for model in models where model.snow48hCm > maxSnow {
            maxSnow = model.snow48hCm
        }
        let rows = models.map { model in
            ModelComparisonRowData(
                id: model.id,
                displayName: model.displayName,
                resolutionText: "(\(String(format: "%.1f", model.resolutionKm)) km)",
                weightText: "Wt \(Int((model.weight * 100).rounded()))%",
                snowText: store.formatSnow(model.snow48hCm),
                snow48hCm: model.snow48hCm
            )
        }
        return ModelComparisonCard(rows: rows, maxSnow: maxSnow).equatable()
    }

    func snotelObservationsSection(observations: ObservationsResponse?) -> some View {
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

    func snow24hText(_ station: SnotelObservation) -> String {
        station.text(.snow24hCm) { store.formatSnow($0) }
    }

    private func sweText(_ station: SnotelObservation) -> String {
        station.text(.sweMm) { "\(Int($0.rounded())) mm" }
    }

    func spokenStationText(_ station: SnotelObservation) -> String {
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

    func mountainReportSection(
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

    func provenanceFooter(provenance: Provenance) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text("Cirque Engine \(provenance.engineVersion) • ML \(provenance.mlModelVersion)")
            Text("Sources: \(provenance.dataSources.joined(separator: ", "))")
        }
        .font(.caption2)
        .foregroundStyle(.secondary)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 4)
    }


    func formattedBriefingText(_ text: String) -> String {
        CirqueUnits.formatText(text, unit: store.unitSystem)
    }
}

private struct ModelComparisonRowData: Identifiable, Equatable, Sendable {
    let id: String
    let displayName: String
    let resolutionText: String
    let weightText: String
    let snowText: String
    let snow48hCm: Double
}

private struct ModelComparisonCard: View, Equatable {
    let rows: [ModelComparisonRowData]
    let maxSnow: Double

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Label("Multi-Model Ensemble (48h)", systemImage: "square.stack.3d.up.fill")
                .font(.headline)

            ForEach(rows) { row in
                VStack(alignment: .leading, spacing: 6) {
                    HStack {
                        Text(row.displayName)
                            .font(.subheadline.weight(.semibold))
                        Text(row.resolutionText)
                            .font(.caption.monospacedDigit())
                            .foregroundStyle(.secondary)
                        Spacer()
                        Text(row.weightText)
                            .font(.caption2.monospacedDigit())
                            .foregroundStyle(.secondary)
                        Text(row.snowText)
                            .font(.subheadline.weight(.bold).monospacedDigit())
                    }

                    Gauge(value: min(maxSnow, max(0.0, row.snow48hCm)), in: 0.0...maxSnow) {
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
}
