import CirqueCore
import Foundation
import SwiftUI

extension ResortDetailView {
    func modelComparisonSection(models: [ModelBreakdown]) -> some View {
        let summary = EnsembleSpreadSummary(models: models)
        let rows = models.map { model in
            ModelComparisonRowData(
                id: model.id,
                displayName: model.displayName,
                resolutionText: "(\(String(format: "%.1f", model.resolutionKm)) km)",
                weightText: "Wt \(Int((model.weight * 100).rounded()))%",
                snowText: store.formatSnow(model.snow48hCm),
                snow48hCm: model.snow48hCm.isFinite ? max(0, model.snow48hCm) : 0
            )
        }
        return ModelComparisonCard(
            rows: rows,
            maxSnow: summary.maxGaugeSnowCm,
            spreadBadge: summary.badgeText(unit: store.unitSystem)
        )
        .equatable()
    }

    func snotelObservationsSection(observations: ObservationsResponse?) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            Label("Live SNOTEL & Mountain Stations", systemImage: "sensor.tag.radiowaves.forward.fill")
                .font(.headline)

            if let observations, !observations.stations.isEmpty {
                ForEach(observations.stations) { station in
                    SnotelStationCard(
                        stationName: station.stationName,
                        network: station.network,
                        elevationText: store.formatElevation(station.elevationM),
                        depthText: store.formatSnow(station.snowDepthCm, decimals: 0),
                        snow24hText: snow24hText(station),
                        snow24hSpoken: station.spokenText(.snow24hCm) { store.formatSnow($0) },
                        sweText: sweText(station),
                        sweSpoken: station.spokenText(.sweMm) { "\(Int($0.rounded())) mm" },
                        tempText: station.text(.tempC) { store.formatTemp($0) },
                        tempSpoken: station.spokenText(.tempC) { store.formatTemp($0) }
                    )
                    .equatable()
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
        var extendedSnowCm = 0.0
        for day in band.daily.dropFirst(2).prefix(5) {
            extendedSnowCm += day.snow.p50Cm
        }
        let primaryStation = observations?.stations.first

        return MountainReportCard(
            consensusText: "\(Int(forecast.briefing.modelAgreementPct.rounded()))% Consensus",
            shortTermText: "Short-Term (0–48h): Expect \(store.formatSnowRange(band.snow48h)) at \(store.formatElevation(band.elevationM)) (\(store.formatSnow(base.snow48h.p50Cm)) base to \(store.formatSnow(summit.snow48h.p50Cm)) summit). Best window: \(formattedBriefingText(forecast.briefing.bestWindow)). \(formattedBriefingText(forecast.briefing.snowQualityNote))",
            extendedText: "Extended (Days 3–7): \(store.formatSnow(extendedSnowCm)) additional snow expected.",
            snowpackSummary: primaryStation.map(snowpackText)
        )
        .equatable()
    }

    func provenanceFooter(provenance: Provenance) -> some View {
        ProvenanceFooterView(
            versionLine: "Cirque Engine \(provenance.engineVersion) • ML \(provenance.mlModelVersion)",
            sourcesLine: "Sources: \(provenance.dataSources.joined(separator: ", "))"
        )
        .equatable()
    }


    func formattedBriefingText(_ text: String) -> String {
        CirqueUnits.formatText(text, unit: store.unitSystem)
    }
}

private struct SnotelStationCard: View, Equatable {
    let stationName: String
    let network: String
    let elevationText: String
    let depthText: String
    let snow24hText: String
    let snow24hSpoken: String
    let sweText: String
    let sweSpoken: String
    let tempText: String
    let tempSpoken: String

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text(stationName)
                    .font(.subheadline.weight(.semibold))
                Text(network)
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(.green)
                    .padding(.horizontal, 7)
                    .padding(.vertical, 2)
                    .cirqueGlassSurface(in: Capsule(), tint: .green)
                Spacer()
                Text(elevationText)
                    .font(.caption.monospacedDigit())
                    .foregroundStyle(.secondary)
            }

            HStack(spacing: 12) {
                Label("Depth \(depthText)", systemImage: "ruler")
                Label("24h \(snow24hText)", systemImage: "snowflake")
                    .accessibilityLabel("24h snow \(snow24hSpoken)")
                Label("SWE \(sweText)", systemImage: "drop.fill")
                    .accessibilityLabel("Snow water \(sweSpoken)")
                Spacer(minLength: 4)
                Text(tempText)
                    .accessibilityLabel("Temperature \(tempSpoken)")
            }
            .font(.caption.monospacedDigit())
            .foregroundStyle(.secondary)
            .lineLimit(1)
            .minimumScaleFactor(0.8)
        }
        .padding(12)
        .background(Color.primary.opacity(0.04), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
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

private struct MountainReportCard: View, Equatable {
    let consensusText: String
    let shortTermText: String
    let extendedText: String
    let snowpackSummary: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Label("Mountain Weather Report", systemImage: "doc.text.magnifyingglass")
                    .font(.headline)
                Spacer()
                Text(consensusText)
                    .font(.caption2.weight(.semibold).monospacedDigit())
                    .foregroundStyle(.secondary)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 3)
                    .cirqueGlassSurface(in: Capsule())
            }

            VStack(alignment: .leading, spacing: 8) {
                Text(shortTermText)
                    .font(.caption)

                Text(extendedText)
                    .font(.caption)
                    .foregroundStyle(.secondary)

                if let snowpackSummary {
                    Text(snowpackSummary)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
            }
        }
        .padding(16)
        .cirqueGlassCard(cornerRadius: 18)
    }
}

private struct ProvenanceFooterView: View, Equatable {
    let versionLine: String
    let sourcesLine: String

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(versionLine)
            Text(sourcesLine)
        }
        .font(.caption2)
        .foregroundStyle(.secondary)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 4)
    }
}

private struct ModelComparisonCard: View, Equatable {
    let rows: [ModelComparisonRowData]
    let maxSnow: Double
    let spreadBadge: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 8) {
                Label("Multi-Model Ensemble (48h)", systemImage: "square.stack.3d.up.fill")
                    .font(.headline)
                Spacer()
                if let spreadBadge {
                    Text(spreadBadge)
                        .font(.caption2.weight(.semibold).monospacedDigit())
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                        .padding(.horizontal, 8)
                        .padding(.vertical, 3)
                        .cirqueGlassSurface(in: Capsule())
                }
            }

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
