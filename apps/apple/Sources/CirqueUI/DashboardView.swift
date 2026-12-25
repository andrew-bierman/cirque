import CirqueCore
import SwiftUI

public struct DashboardView: View {
    @Bindable private var store: ResortStore
    private let onSelectResort: ((String) -> Void)?

    public init(store: ResortStore, onSelectResort: ((String) -> Void)? = nil) {
        self.store = store
        self.onSelectResort = onSelectResort
    }

    public var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                if store.usingOfflineFallback || store.dashboardCachedAt != nil {
                    offlineBanner
                }

                if let dashboard = store.dashboard {
                    stormSummaryCard(dashboard)
                    savedMountainsSection(dashboard: dashboard)
                    stormLeadersSection(dashboard: dashboard)
                } else {
                    ContentUnavailableView(
                        "Dashboard Unavailable",
                        systemImage: "mountain.2",
                        description: Text("Pull to refresh to load storm leaders and saved mountains.")
                    )
                    .padding(.top, 48)
                }
            }
            .padding()
        }
        .navigationTitle("Storm Dashboard")
        #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        #endif
        .refreshable {
            await store.refreshDashboard()
        }
        #if os(macOS)
        .toolbar {
            ToolbarItem(placement: .automatic) {
                Button {
                    Task { await store.refreshDashboard() }
                } label: {
                    if store.isLoading {
                        ProgressView()
                    } else {
                        Image(systemName: "arrow.clockwise")
                    }
                }
                .keyboardShortcut("r", modifiers: .command)
                .accessibilityLabel("Refresh Dashboard")
            }
        }
        #endif
    }

    /// Offline wording when nothing is reachable; otherwise only the dashboard failed to refresh.
    private var staleStatusLabel: String {
        if !store.usingOfflineFallback, let cachedAt = store.dashboardCachedAt {
            return "Couldn't refresh · Cached \(ResortStore.formatCachedAge(since: cachedAt))"
        }
        return store.offlineStatusLabel(for: store.dashboardCachedAt)
    }

    private var offlineBanner: some View {
        HStack(spacing: 10) {
            Image(systemName: store.usingOfflineFallback ? "icloud.slash" : "clock.arrow.circlepath")
                .foregroundStyle(.orange)
            Text(staleStatusLabel)
                .font(.caption.weight(.medium))
                .foregroundStyle(.secondary)
            Spacer()
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .cirqueGlassCard(cornerRadius: 12)
    }

    private func stormSummaryCard(_ dashboard: DashboardResponse) -> some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack(alignment: .top) {
                VStack(alignment: .leading, spacing: 4) {
                    Text("ACTIVE STORM TRACKER")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(.secondary)
                    Text(dashboard.summaryHeadline)
                        .font(.headline)
                }
                Spacer()
                if dashboard.activeStormCount > 0 {
                    Label("\(dashboard.activeStormCount) Active", systemImage: "snowflake")
                        .font(.caption.weight(.semibold))
                        .padding(.horizontal, 10)
                        .padding(.vertical, 5)
                        .background(Color.cyan.opacity(0.2), in: Capsule())
                        .foregroundStyle(.cyan)
                }
            }

            HStack(spacing: 12) {
                summaryStatTile(
                    title: "Active Storms",
                    value: "\(dashboard.activeStormCount)",
                    subtitle: "≥ 15 cm 7d"
                )
                summaryStatTile(
                    title: "Peak 7d Snow",
                    value: store.formatSnow(dashboard.maxSnow7dCm),
                    subtitle: topResortName(for: dashboard)
                )
                summaryStatTile(
                    title: "Resorts",
                    value: "\(dashboard.totalResortsTracked)",
                    subtitle: "Tracked"
                )
            }
        }
        .padding(16)
        .cirqueGlassCard(cornerRadius: 20, tint: .cyan)
    }

    private func summaryStatTile(title: String, value: String, subtitle: String) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title)
                .font(.caption2.weight(.semibold))
                .foregroundStyle(.secondary)
            Text(value)
                .font(.title3.bold().monospacedDigit())
                .foregroundStyle(.primary)
            Text(subtitle)
                .font(.caption2)
                .foregroundStyle(.secondary)
                .lineLimit(1)
                .minimumScaleFactor(0.8)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(10)
        .background(Color.primary.opacity(0.05), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
    }

    private func topResortName(for dashboard: DashboardResponse) -> String {
        guard let slug = dashboard.topResortSlug else { return "—" }
        return dashboard.leaders.first(where: { $0.slug == slug })?.name
            ?? store.resorts.first(where: { $0.slug == slug })?.name
            ?? slug
    }

    @ViewBuilder
    private func savedMountainsSection(dashboard: DashboardResponse) -> some View {
        let savedItems = savedCompareItems(dashboard: dashboard)
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Label("Saved Mountains", systemImage: "star.fill")
                    .font(.headline)
                    .foregroundStyle(.primary)
                Spacer()
                Text("\(savedItems.count) pinned")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }

            if savedItems.isEmpty {
                Text("Tap the star on any mountain below to pin it for quick mountain-service checks.")
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .padding(14)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .cirqueGlassCard(cornerRadius: 16)
            } else {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 12) {
                        ForEach(savedItems) { item in
                            Button {
                                onSelectResort?(item.slug)
                            } label: {
                                savedMountainCard(item)
                            }
                            .buttonStyle(.plain)
                        }
                    }
                }
            }
        }
    }

    private func savedCompareItems(dashboard: DashboardResponse) -> [CompareResortItem] {
        var bySlug: [String: CompareResortItem] = [:]
        for item in store.compareItems {
            bySlug[item.slug] = item
        }
        for leader in dashboard.leaders {
            bySlug[leader.slug] = leader
        }
        return store.favoriteSlugs
            .sorted()
            .compactMap { bySlug[$0] }
            .sorted { $0.snow7d.p50Cm > $1.snow7d.p50Cm }
    }

    private func savedMountainCard(_ item: CompareResortItem) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text(item.name)
                    .font(.subheadline.weight(.bold))
                    .lineLimit(1)
                Spacer()
                Image(systemName: "star.fill")
                    .font(.caption)
                    .foregroundStyle(.yellow)
            }

            Text(item.region)
                .font(.caption2)
                .foregroundStyle(.secondary)
                .lineLimit(1)

            HStack(spacing: 10) {
                VStack(alignment: .leading, spacing: 2) {
                    Text("24h")
                        .font(.caption2)
                        .foregroundStyle(.secondary)
                    Text(store.formatSnow(item.snow24h.p50Cm))
                        .font(.subheadline.bold())
                        .foregroundStyle(.cyan)
                }
                VStack(alignment: .leading, spacing: 2) {
                    Text("7d")
                        .font(.caption2)
                        .foregroundStyle(.secondary)
                    Text(store.formatSnow(item.snow7d.p50Cm))
                        .font(.subheadline.bold())
                }
                Spacer()
                Text(String(format: "%.1f", item.powderScore))
                    .font(.caption.weight(.bold))
                    .padding(.horizontal, 7)
                    .padding(.vertical, 3)
                    .background(Color.cyan.opacity(0.18), in: Capsule())
                    .foregroundStyle(.cyan)
            }
        }
        .frame(width: 205)
        .padding(14)
        .cirqueGlassCard(cornerRadius: 16)
    }

    private func stormLeadersSection(dashboard: DashboardResponse) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Label("Storm Leaders (7-Day)", systemImage: "trophy.fill")
                    .font(.headline)
                Spacer()
                Text("Top \(dashboard.leaders.count)")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }

            LazyVStack(spacing: 10) {
                ForEach(Array(dashboard.leaders.enumerated()), id: \.element.id) { index, item in
                    leaderRow(rank: index + 1, item: item)
                }
            }
        }
    }

    private func leaderRow(rank: Int, item: CompareResortItem) -> some View {
        let isFavorite = store.isFavorite(item.slug)

        return HStack(spacing: 12) {
            Button {
                onSelectResort?(item.slug)
            } label: {
                HStack(spacing: 12) {
                    Text("#\(rank)")
                        .font(.subheadline.weight(.bold).monospacedDigit())
                        .foregroundStyle(rank <= 3 ? .cyan : .secondary)
                        .lineLimit(1)
                        .fixedSize(horizontal: true, vertical: false)
                        .frame(minWidth: 32, alignment: .leading)

                    VStack(alignment: .leading, spacing: 3) {
                        HStack(spacing: 6) {
                            Text(item.name)
                                .font(.subheadline.weight(.semibold))
                                .foregroundStyle(.primary)
                                .lineLimit(1)
                                .minimumScaleFactor(0.85)
                            windBadge(item.windHoldRisk)
                                .fixedSize()
                        }
                        Text("\(item.region) • \(item.snowQuality.displayName) • \(store.formatTemp(item.currentTempC))")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                            .lineLimit(1)
                            .minimumScaleFactor(0.85)
                    }

                    Spacer()

                    VStack(alignment: .trailing, spacing: 3) {
                        Text(store.formatSnow(item.snow7d.p50Cm))
                            .font(.subheadline.bold().monospacedDigit())
                            .foregroundStyle(.cyan)
                        Text("24h \(store.formatSnow(item.snow24h.p50Cm))")
                            .font(.caption2.monospacedDigit())
                            .foregroundStyle(.secondary)
                    }
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("dashboard-leader-\(item.slug)")

            Button {
                store.toggleFavorite(item.slug)
            } label: {
                Image(systemName: isFavorite ? "star.fill" : "star")
                    .foregroundStyle(isFavorite ? .yellow : .secondary)
                    .padding(6)
            }
            .buttonStyle(.plain)
            .accessibilityLabel(isFavorite ? "Remove \(item.name) from saved" : "Save \(item.name)")
        }
        .padding(14)
        .cirqueGlassCard(cornerRadius: 16)
    }

    private func windBadge(_ risk: WindHoldRisk) -> some View {
        let color: Color = switch risk {
        case .low: .green
        case .moderate: .orange
        case .high: .red
        }
        return Text(risk.displayName)
            .font(.caption2.weight(.semibold))
            .padding(.horizontal, 6)
            .padding(.vertical, 2)
            .background(color.opacity(0.16), in: Capsule())
            .foregroundStyle(color)
    }
}
