import CirqueCore
import Foundation
import SwiftUI

struct TravelCorridorCard: View {
    let data: TravelCorridorResponse

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            headerRow
            statusBadgesRow
            roadObservationsSection
            alertsSection
            footerRow
        }
        .padding(16)
        .cirqueGlassCard(cornerRadius: 18)
    }

    private var headerRow: some View {
        HStack(alignment: .top, spacing: 10) {
            Label {
                Text("Ski-Access Road Status — \(data.corridor.roadway) \(data.corridor.name)")
                    .font(.headline)
            } icon: {
                Image(systemName: "car.fill")
                    .foregroundStyle(.cyan)
            }

            Spacer(minLength: 8)

            if let agencyURL = TravelVisibility.agencyURL(in: data) {
                Link(destination: agencyURL) {
                    HStack(spacing: 4) {
                        Text("Official Agency Feed")
                        Image(systemName: "arrow.up.right.square")
                    }
                    .font(.caption.weight(.medium))
                }
            }
        }
    }

    @ViewBuilder
    private var statusBadgesRow: some View {
        let traction = tractionBadge
        let closure = closureBadge
        if traction != nil || closure != nil {
            HStack(spacing: 8) {
                if let traction {
                    statusPill(label: traction.label, tint: traction.tint)
                }
                if let closure {
                    statusPill(label: closure.label, tint: closure.tint)
                }
                if data.traction.scope == .sampledCheckpointsOnly {
                    Text("Sampled checkpoints only")
                        .font(.caption2)
                        .foregroundStyle(.secondary)
                }
            }
        }
    }

    @ViewBuilder
    private var roadObservationsSection: some View {
        if data.road.status == .reported && !data.road.observations.isEmpty {
            VStack(alignment: .leading, spacing: 6) {
                ForEach(Array(data.road.observations.prefix(6))) { obs in
                    VStack(alignment: .leading, spacing: 2) {
                        Text("\(obs.segment): ")
                            .font(.caption.weight(.semibold))
                            + Text("\(obs.condition)\(obs.restriction.map { " (\($0))" } ?? "")")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                }
            }
        }
    }

    @ViewBuilder
    private var alertsSection: some View {
        if data.alerts.status == .reported && !data.alerts.items.isEmpty {
            VStack(alignment: .leading, spacing: 4) {
                ForEach(Array(data.alerts.items.prefix(2))) { alert in
                    Text(alert.message)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
            }
        }
    }

    private var footerRow: some View {
        Text("Road conditions are separate from mountain snowfall forecasts. Checked \(formattedTimestamp).")
            .font(.caption2)
            .foregroundStyle(.secondary)
    }

    private func statusPill(label: String, tint: Color) -> some View {
        Text(label)
            .font(.caption2.weight(.semibold))
            .padding(.horizontal, 8)
            .padding(.vertical, 4)
            .background(tint.opacity(0.16), in: Capsule())
            .foregroundStyle(tint)
    }

    private var tractionBadge: (label: String, tint: Color)? {
        switch data.traction.status {
        case .required:
            ("Traction Law Required", .red)
        case .notRequired:
            ("No Active Traction Order", .cyan)
        case .unknown:
            nil
        }
    }

    private var closureBadge: (label: String, tint: Color)? {
        switch data.closure.status {
        case .closed:
            ("Road Closed", .red)
        case .directional:
            ("Directional Hold / Closure", .orange)
        case .unknown:
            nil
        }
    }

    private var formattedTimestamp: String {
        let iso = TravelVisibility.latestUpdatedTimestamp(in: data)
        if let date = try? Date.ISO8601FormatStyle(includingFractionalSeconds: true).parse(iso) {
            return date.formatted(date: .abbreviated, time: .shortened)
        }
        if let date = try? Date.ISO8601FormatStyle().parse(iso) {
            return date.formatted(date: .abbreviated, time: .shortened)
        }
        return "Timestamp unavailable"
    }
}
