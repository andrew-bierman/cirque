import CirqueCore
import SwiftUI

public struct DashboardView: View {
    @Bindable private var store: ResortStore
    private let onSelectResort: ((String) -> Void)?
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    #if !os(macOS)
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass
    #endif

    private var useCardLayout: Bool {
        #if os(macOS)
        true
        #else
        horizontalSizeClass != .compact
        #endif
    }

    public init(store: ResortStore, onSelectResort: ((String) -> Void)? = nil) {
        self.store = store
        self.onSelectResort = onSelectResort
    }

    public var body: some View {
        Group {
            if useCardLayout {
                dashboardCardStack
            } else {
                dashboardList
            }
        }
        .overlay {
            if store.dashboard == nil {
                ContentUnavailableView(
                    "Dashboard Unavailable",
                    systemImage: "mountain.2",
                    description: Text("Pull to refresh to load storm leaders and saved mountains.")
                )
                // Let the pull-to-refresh gesture reach the list underneath.
                .allowsHitTesting(false)
            }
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
                        Label("Refresh Dashboard", systemImage: "arrow.clockwise")
                    }
                }
                .keyboardShortcut("r", modifiers: .command)
                .accessibilityLabel("Refresh Dashboard")
            }
        }
        #endif
    }

    private var dashboardList: some View {
        List {
            if store.isDashboardSample || store.usingOfflineFallback || store.dashboardCachedAt != nil {
                Section {
                    offlineStatusRow
                }
            }

            if let dashboard = store.dashboard {
                stormSummarySection(dashboard)
                savedMountainsSection(dashboard)
                stormLeadersSection(dashboard)
                ResortsWithoutForecastSection(resorts: store.dashboardResortsWithoutForecast)
            }
        }
        #if os(iOS)
        .listStyle(.insetGrouped)
        #else
        .listStyle(.inset)
        #endif
    }

    private var dashboardCardStack: some View {
        ScrollView {
            AdaptiveCardStack(spacing: 16) {
                if store.isDashboardSample || store.usingOfflineFallback || store.dashboardCachedAt != nil {
                    offlineStatusRow
                        .padding(.horizontal, 14)
                        .padding(.vertical, 10)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .cirqueGlassCard(cornerRadius: 14)
                        .column(.leading)
                }

                if let dashboard = store.dashboard {
                    stormSummaryCard(dashboard)
                        .column(.leading)
                    savedMountainsCard(dashboard)
                        .column(.leading)
                    stormLeadersCard(dashboard)
                        .column(.trailing)
                    if !store.dashboardResortsWithoutForecast.isEmpty {
                        unavailableResortsCard(store.dashboardResortsWithoutForecast)
                            .column(.trailing)
                    }
                }
            }
            .padding()
        }
        .background(cirqueSystemGroupedBackground)
    }

    private var cirqueSystemGroupedBackground: Color {
        #if os(iOS)
        Color(uiColor: .systemGroupedBackground)
        #else
        Color(nsColor: .windowBackgroundColor)
        #endif
    }

    private func dashboardAgeText(_ dashboard: DashboardResponse) -> String? {
        guard !store.isDashboardSample else { return nil }
        return RankingStatus.ageText(dashboard.leaders, now: Date())
    }

    /// Offline wording when nothing is reachable; otherwise only the dashboard failed to refresh.
    private var staleStatusLabel: String {
        if store.isDashboardSample, !store.usingOfflineFallback {
            return "Sample data, not a forecast"
        }
        if !store.usingOfflineFallback, let cachedAt = store.dashboardCachedAt {
            if store.isLoading { return "Updating · Cached \(ResortStore.formatCachedAge(since: cachedAt))" }
            return "Couldn't refresh · Cached \(ResortStore.formatCachedAge(since: cachedAt))"
        }
        return store.offlineStatusLabel(for: store.dashboardCachedAt)
    }

    private var offlineStatusRow: some View {
        Label {
            Text(staleStatusLabel)
                .foregroundStyle(.secondary)
        } icon: {
            Image(systemName: store.usingOfflineFallback ? "icloud.slash" : "clock.arrow.circlepath")
                .foregroundStyle(.orange)
        }
        .font(.subheadline)
    }

    private func stormSummarySection(_ dashboard: DashboardResponse) -> some View {
        Section {
            stormSummaryBody(dashboard)
        }
    }

    private func stormSummaryCard(_ dashboard: DashboardResponse) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            stormSummaryBody(dashboard)
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .cirqueGlassCard(cornerRadius: 18)
    }

    @ViewBuilder
    private func stormSummaryBody(_ dashboard: DashboardResponse) -> some View {
        // Stats sit side by side, and stack once text reaches the accessibility sizes.
        let statLayout = dynamicTypeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 12))
            : AnyLayout(HStackLayout(alignment: .top, spacing: 12))

        VStack(alignment: .leading, spacing: 4) {
            // Row content rather than a section header, whose text case the list style may change.
            Text("ACTIVE STORM TRACKER")
                .font(.caption.weight(.semibold))
                .foregroundStyle(.secondary)
            Text(dashboard.summaryHeadline)
                .font(.headline)
        }

        statLayout {
            summaryStat(
                title: "Active Storms",
                value: "\(dashboard.activeStormCount)",
                subtitle: "≥ 15 cm 7d"
            )
            summaryStat(
                title: "Peak 7d Snow",
                value: store.formatSnow(dashboard.maxSnow7dCm),
                subtitle: topResortName(for: dashboard)
            )
            summaryStat(
                title: "Resorts",
                value: "\(dashboard.totalResortsTracked)",
                subtitle: "Tracked"
            )
        }
    }

    private func summaryStat(title: String, value: String, subtitle: String) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(title)
                .font(.caption)
                .foregroundStyle(.secondary)
            Text(value)
                .font(.title3.bold().monospacedDigit())
            Text(subtitle)
                .font(.caption2)
                .foregroundStyle(.secondary)
                .lineLimit(1)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
    }

    private func topResortName(for dashboard: DashboardResponse) -> String {
        guard let slug = dashboard.topResortSlug else { return "—" }
        return dashboard.leaders.first(where: { $0.slug == slug })?.name
            ?? store.resorts.first(where: { $0.slug == slug })?.name
            ?? slug
    }

    private func savedMountainsSection(_ dashboard: DashboardResponse) -> some View {
        let savedItems = savedCompareItems(dashboard: dashboard)

        return Section {
            savedMountainsRows(savedItems)
        } header: {
            sectionHeader("Saved Mountains", trailing: "\(savedItems.count) pinned")
        }
    }

    private func savedMountainsCard(_ dashboard: DashboardResponse) -> some View {
        let savedItems = savedCompareItems(dashboard: dashboard)

        return VStack(alignment: .leading, spacing: 12) {
            sectionHeader("Saved Mountains", trailing: "\(savedItems.count) pinned")
                .font(.headline)
            savedMountainsRows(savedItems, showDividers: true)
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .cirqueGlassCard(cornerRadius: 18)
    }

    @ViewBuilder
    private func savedMountainsRows(_ savedItems: [CompareResortItem], showDividers: Bool = false) -> some View {
        if savedItems.isEmpty {
            Text("Tap the star on any mountain below to pin it for quick mountain-service checks.")
                .font(.subheadline)
                .foregroundStyle(.secondary)
        } else {
            ForEach(Array(savedItems.enumerated()), id: \.element.id) { index, item in
                if showDividers && index > 0 {
                    Divider()
                }
                mountainRow(
                    item,
                    rank: nil,
                    detail: "\(item.region) • Powder \(String(format: "%.1f", item.powderScore))",
                    identifier: "dashboard-saved-\(item.slug)"
                )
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

    private func stormLeadersSection(_ dashboard: DashboardResponse) -> some View {
        Section {
            ForEach(Array(dashboard.leaders.enumerated()), id: \.element.id) { index, item in
                mountainRow(
                    item,
                    rank: index + 1,
                    detail: "\(item.region) • \(item.snowQuality.displayName) • \(store.formatTemp(item.currentTempC))",
                    identifier: "dashboard-leader-\(item.slug)"
                )
            }
        } header: {
            sectionHeader("Storm Leaders (7-Day)", trailing: "Top \(dashboard.leaders.count)")
        } footer: {
            if let ageText = dashboardAgeText(dashboard) {
                Text(ageText)
            }
        }
    }

    private func stormLeadersCard(_ dashboard: DashboardResponse) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            sectionHeader("Storm Leaders (7-Day)", trailing: "Top \(dashboard.leaders.count)")
                .font(.headline)
            ForEach(Array(dashboard.leaders.enumerated()), id: \.element.id) { index, item in
                if index > 0 {
                    Divider()
                }
                mountainRow(
                    item,
                    rank: index + 1,
                    detail: "\(item.region) • \(item.snowQuality.displayName) • \(store.formatTemp(item.currentTempC))",
                    identifier: "dashboard-leader-\(item.slug)"
                )
            }
            if let ageText = dashboardAgeText(dashboard) {
                Text(ageText)
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .cirqueGlassCard(cornerRadius: 18)
    }

    private func unavailableResortsCard(_ resorts: [Resort]) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("No Current Forecast")
                .font(.headline)
            ForEach(resorts) { resort in
                Text("\(resort.name) — \(resort.region)")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
            }
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .cirqueGlassCard(cornerRadius: 18)
    }

    private func sectionHeader(_ title: String, trailing: String) -> some View {
        HStack {
            Text(title)
            Spacer()
            Text(trailing)
        }
    }

    /// Opening the forecast and saving are separate buttons in one row. Neither may use the
    /// automatic button style: a list would then make a tap anywhere in the row trigger both.
    private func mountainRow(
        _ item: CompareResortItem,
        rank: Int?,
        detail: String,
        identifier: String
    ) -> some View {
        let isFavorite = store.isFavorite(item.slug)

        return HStack(spacing: 12) {
            Button {
                onSelectResort?(item.slug)
            } label: {
                mountainRowLabel(item, rank: rank, detail: detail)
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier(identifier)

            Button {
                toggleFavorite(item)
            } label: {
                Image(systemName: isFavorite ? "star.fill" : "star")
                    .foregroundStyle(isFavorite ? .yellow : .secondary)
                    .frame(minWidth: 32, minHeight: 44)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.borderless)
            .accessibilityLabel(isFavorite ? "Remove \(item.name) from saved" : "Save \(item.name)")
        }
        .swipeActions(edge: .leading) {
            Button {
                toggleFavorite(item)
            } label: {
                Label(isFavorite ? "Unsave" : "Save", systemImage: isFavorite ? "star.slash" : "star")
            }
            .tint(.yellow)
        }
    }

    private func mountainRowLabel(_ item: CompareResortItem, rank: Int?, detail: String) -> some View {
        HStack(spacing: 12) {
            if let rank {
                Text("#\(rank)")
                    .font(.subheadline.weight(.bold).monospacedDigit())
                    .foregroundStyle(rank <= 3 ? .cyan : .secondary)
                    .lineLimit(1)
                    .fixedSize(horizontal: true, vertical: false)
                    .frame(minWidth: 32, alignment: .leading)
            }

            VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: 6) {
                    Text(item.name)
                        .font(.body)
                        .lineLimit(1)
                        .minimumScaleFactor(0.85)
                    windLabel(item.windHoldRisk)
                        .fixedSize()
                }
                Text(detail)
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
                    .minimumScaleFactor(0.85)
                if let oldText = RankingStatus.oldText(item, now: Date()) {
                    Text(oldText)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
            }

            Spacer(minLength: 8)

            VStack(alignment: .trailing, spacing: 3) {
                Text(store.formatSnow(item.snow7d.p50Cm))
                    .font(.body.weight(.semibold).monospacedDigit())
                Text("24h \(store.formatSnow(item.snow24h.p50Cm))")
                    .font(.caption.monospacedDigit())
                    .foregroundStyle(.secondary)
            }
            .fixedSize()
        }
        .contentShape(Rectangle())
    }

    private func toggleFavorite(_ item: CompareResortItem) {
        withAnimation {
            store.toggleFavorite(item.slug)
        }
    }

    private func windLabel(_ risk: WindHoldRisk) -> some View {
        let color: Color = switch risk {
        case .low: .green
        case .moderate: .orange
        case .high: .red
        }
        return Text(risk.displayName)
            .font(.caption2.weight(.semibold))
            .foregroundStyle(color)
            .accessibilityLabel("\(risk.displayName) wind hold risk")
    }
}
