import CirqueCore
import Foundation
import SwiftUI

struct TravelCorridorCard: View, Equatable {
    let data: TravelCorridorResponse

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var showAllObservations = false

    nonisolated static func == (lhs: Self, rhs: Self) -> Bool {
        lhs.data == rhs.data
    }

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
        .sensoryFeedback(.selection, trigger: showAllObservations)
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
            CirqueGlassContainer(spacing: 8) {
                HStack(spacing: 8) {
                    if let traction {
                        statusPill(label: traction.label, symbol: traction.symbol, tint: traction.tint)
                    }
                    if let closure {
                        statusPill(label: closure.label, symbol: closure.symbol, tint: closure.tint)
                    }
                    if data.traction.scope == .sampledCheckpointsOnly {
                        Text("Sampled checkpoints only")
                            .font(.caption2)
                            .foregroundStyle(.secondary)
                    }
                }
            }
        }
    }

    @ViewBuilder
    private var roadObservationsSection: some View {
        if data.road.status == .reported && !data.road.observations.isEmpty {
            let total = data.road.observations.count
            let visibleLimit = showAllObservations ? min(total, 12) : 4
            VStack(alignment: .leading, spacing: 6) {
                ForEach(data.road.observations.prefix(visibleLimit)) { obs in
                    VStack(alignment: .leading, spacing: 2) {
                        Text("\(obs.segment): ")
                            .font(.caption.weight(.semibold))
                            + Text("\(obs.condition)\(obs.restriction.map { " (\($0))" } ?? "")")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                }
                if total > 4 {
                    Button {
                        withAnimation(reduceMotion ? nil : .snappy) {
                            showAllObservations.toggle()
                        }
                    } label: {
                        Text(showAllObservations ? "Show fewer segments" : "Show all \(min(total, 12)) segments")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(.cyan)
                    }
                    .buttonStyle(.plain)
                }
            }
        }
    }

    @ViewBuilder
    private var alertsSection: some View {
        if data.alerts.status == .reported && !data.alerts.items.isEmpty {
            VStack(alignment: .leading, spacing: 4) {
                ForEach(data.alerts.items.prefix(2)) { alert in
                    Label(alert.message, systemImage: "exclamationmark.triangle")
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

    private func statusPill(label: String, symbol: String, tint: Color) -> some View {
        Label(label, systemImage: symbol)
            .font(.caption2.weight(.semibold))
            .padding(.horizontal, 9)
            .padding(.vertical, 4)
            .cirqueGlassSurface(in: Capsule(), tint: tint)
            .foregroundStyle(tint)
    }

    private var tractionBadge: (label: String, symbol: String, tint: Color)? {
        switch data.traction.status {
        case .required:
            ("Traction Law Required", "snowflake", .red)
        case .notRequired:
            ("No Active Traction Order", "checkmark.shield.fill", .cyan)
        case .unknown:
            nil
        }
    }

    private var closureBadge: (label: String, symbol: String, tint: Color)? {
        switch data.closure.status {
        case .closed:
            ("Road Closed", "exclamationmark.octagon.fill", .red)
        case .directional:
            ("Directional Hold / Closure", "exclamationmark.triangle.fill", .orange)
        case .unknown:
            nil
        }
    }

    private var formattedTimestamp: String {
        let iso = TravelVisibility.latestUpdatedTimestamp(in: data)
        if let date = CirqueTime.date(from: iso) {
            return date.formatted(date: .abbreviated, time: .shortened)
        }
        return "Timestamp unavailable"
    }
}
