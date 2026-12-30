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
        let now = Date()
        let alertMatches = store.alertMatches
        let dashboard = store.dashboard
        let savedItems = dashboard.map {
            StormRankingFilter.savedCompareItems(
                dashboardLeaders: $0.leaders,
                compareItems: store.compareItems,
                favoriteSlugs: store.favoriteSlugs
            )
        } ?? []

        Group {
            if useCardLayout {
                dashboardCardStack(
                    dashboard: dashboard,
                    savedItems: savedItems,
                    alertMatches: alertMatches,
                    now: now
                )
            } else {
                dashboardList(
                    dashboard: dashboard,
                    savedItems: savedItems,
                    alertMatches: alertMatches,
                    now: now
                )
            }
        }
        .overlay {
            if dashboard == nil {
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
        .sensoryFeedback(.impact(flexibility: .soft), trigger: store.favoriteSlugs)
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

    private func dashboardList(
        dashboard: DashboardResponse?,
        savedItems: [CompareResortItem],
        alertMatches: [PowderAlertMatch],
        now: Date
    ) -> some View {
        List {
            if store.isDashboardSample || store.usingOfflineFallback || store.dashboardCachedAt != nil {
                Section {
                    offlineStatusRow(now: now)
                }
            }

            if !alertMatches.isEmpty {
                activeAlertsSection(alertMatches)
            }

            if let dashboard {
                stormSummarySection(dashboard)
                savedMountainsSection(savedItems, now: now)
                stormLeadersSection(dashboard, now: now)
                ResortsWithoutForecastSection(resorts: store.dashboardResortsWithoutForecast)
            }
        }
        #if os(iOS)
        .listStyle(.insetGrouped)
        #else
        .listStyle(.inset)
        #endif
    }

    private func dashboardCardStack(
        dashboard: DashboardResponse?,
        savedItems: [CompareResortItem],
        alertMatches: [PowderAlertMatch],
        now: Date
    ) -> some View {
        ScrollView {
            AdaptiveCardStack(spacing: 16) {
                if store.isDashboardSample || store.usingOfflineFallback || store.dashboardCachedAt != nil {
                    offlineStatusRow(now: now)
                        .padding(.horizontal, 14)
                        .padding(.vertical, 10)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .cirqueGlassCard(cornerRadius: 14)
                        .column(.leading)
                }

                if !alertMatches.isEmpty {
                    activeAlertsCard(alertMatches)
                        .column(.leading)
                }

                if let dashboard {
                    let missingResorts = store.dashboardResortsWithoutForecast
                    stormSummaryCard(dashboard)
                        .column(.leading)
                    savedMountainsCard(savedItems, now: now)
                        .column(.leading)
                    stormLeadersCard(dashboard, now: now)
                        .column(.trailing)
                    if !missingResorts.isEmpty {
                        unavailableResortsCard(missingResorts)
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

    private func dashboardAgeText(_ dashboard: DashboardResponse, now: Date) -> String? {
        guard !store.isDashboardSample else { return nil }
        return RankingStatus.ageText(dashboard.leaders, now: now)
    }

    /// Offline wording when nothing is reachable; otherwise only the dashboard failed to refresh.
    private func staleStatusLabel(now: Date) -> String {
        if store.isDashboardSample, !store.usingOfflineFallback {
            return "Sample data, not a forecast"
        }
        if !store.usingOfflineFallback, let cachedAt = store.dashboardCachedAt {
            if store.isLoading { return "Updating · Cached \(ResortStore.formatCachedAge(since: cachedAt, now: now))" }
            return "Couldn't refresh · Cached \(ResortStore.formatCachedAge(since: cachedAt, now: now))"
        }
        return store.offlineStatusLabel(for: store.dashboardCachedAt, now: now)
    }

    private func offlineStatusRow(now: Date) -> some View {
        Label {
            Text(staleStatusLabel(now: now))
                .foregroundStyle(.secondary)
        } icon: {
            Image(systemName: store.usingOfflineFallback ? "icloud.slash" : "clock.arrow.circlepath")
                .foregroundStyle(.orange)
        }
        .font(.subheadline)
    }

    private func activeAlertsSection(_ matches: [PowderAlertMatch]) -> some View {
        Section {
            ForEach(matches.prefix(3)) { match in
                activeAlertRow(match)
            }
        } header: {
            sectionHeader("Active Powder Alerts", trailing: "\(matches.count) firing")
        }
    }

    private func activeAlertsCard(_ matches: [PowderAlertMatch]) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Label("Active Powder Alerts", systemImage: "bell.badge.fill")
                    .font(.headline)
                    .foregroundStyle(.cyan)
                Spacer()
                Text("\(matches.count) firing")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(.cyan)
            }
            ForEach(Array(matches.prefix(3).enumerated()), id: \.element.id) { index, match in
                if index > 0 {
                    Divider()
                }
                activeAlertRow(match)
            }
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .cirqueGlassCard(cornerRadius: 18)
    }

    private func activeAlertRow(_ match: PowderAlertMatch) -> some View {
        let row = DashboardActiveAlertRow(
            resortName: match.resortName,
            subtitle: "\(match.band.title) • Score \(String(format: "%.1f", match.powderScore))",
            snowText: store.formatSnow(match.snow24hCm)
        )
        return Button {
            onSelectResort?(match.resortSlug)
        } label: {
            row.equatable()
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("dashboard-alert-\(match.resortSlug)")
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
            Text(CirqueUnits.formatText(dashboard.summaryHeadline, unit: store.unitSystem))
                .font(.headline)
        }

        statLayout {
            summaryStat(
                title: "Active Storms",
                value: "\(dashboard.activeStormCount)",
                subtitle: "≥ \(store.formatSnow(15, decimals: 0)) 7d"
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

    private func savedMountainsSection(_ savedItems: [CompareResortItem], now: Date) -> some View {
        Section {
            savedMountainsRows(savedItems, now: now)
        } header: {
            sectionHeader("Saved Mountains", trailing: "\(savedItems.count) pinned")
        }
    }

    private func savedMountainsCard(_ savedItems: [CompareResortItem], now: Date) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            sectionHeader("Saved Mountains", trailing: "\(savedItems.count) pinned")
                .font(.headline)
            savedMountainsRows(savedItems, now: now, showDividers: true)
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .cirqueGlassCard(cornerRadius: 18)
    }

    @ViewBuilder
    private func savedMountainsRows(
        _ savedItems: [CompareResortItem],
        now: Date,
        showDividers: Bool = false
    ) -> some View {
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
                    identifier: "dashboard-saved-\(item.slug)",
                    now: now
                )
            }
        }
    }

    private func stormLeadersSection(_ dashboard: DashboardResponse, now: Date) -> some View {
        Section {
            ForEach(Array(dashboard.leaders.enumerated()), id: \.element.id) { index, item in
                mountainRow(
                    item,
                    rank: index + 1,
                    detail: "\(item.region) • \(item.snowQuality.displayName) • \(store.formatTemp(item.currentTempC))",
                    identifier: "dashboard-leader-\(item.slug)",
                    now: now
                )
            }
        } header: {
            sectionHeader("Storm Leaders (7-Day)", trailing: "Top \(dashboard.leaders.count)")
        } footer: {
            if let ageText = dashboardAgeText(dashboard, now: now) {
                Text(ageText)
            }
        }
    }

    private func stormLeadersCard(_ dashboard: DashboardResponse, now: Date) -> some View {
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
                    identifier: "dashboard-leader-\(item.slug)",
                    now: now
                )
            }
            if let ageText = dashboardAgeText(dashboard, now: now) {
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
        identifier: String,
        now: Date
    ) -> some View {
        let isFavorite = store.isFavorite(item.slug)
        let rowContent = DashboardMountainRowLabel(
            name: item.name,
            rank: rank,
            detail: detail,
            windHoldRisk: item.windHoldRisk,
            oldText: RankingStatus.oldText(item, now: now),
            snow7dText: store.formatSnow(item.snow7d.p50Cm),
            snow24hText: store.formatSnow(item.snow24h.p50Cm)
        )

        return HStack(spacing: 12) {
            Button {
                onSelectResort?(item.slug)
            } label: {
                rowContent.equatable()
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

    private func toggleFavorite(_ item: CompareResortItem) {
        withAnimation {
            store.toggleFavorite(item.slug)
        }
    }
}

private struct DashboardMountainRowLabel: View, Equatable {
    let name: String
    let rank: Int?
    let detail: String
    let windHoldRisk: WindHoldRisk
    let oldText: String?
    let snow7dText: String
    let snow24hText: String

    var body: some View {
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
                    Text(name)
                        .font(.body)
                        .lineLimit(1)
                        .minimumScaleFactor(0.85)
                    windLabel(windHoldRisk)
                        .fixedSize()
                }
                Text(detail)
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
                    .minimumScaleFactor(0.85)
                if let oldText {
                    Text(oldText)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
            }

            Spacer(minLength: 8)

            VStack(alignment: .trailing, spacing: 3) {
                Text(snow7dText)
                    .font(.body.weight(.semibold).monospacedDigit())
                Text("24h \(snow24hText)")
                    .font(.caption.monospacedDigit())
                    .foregroundStyle(.secondary)
            }
            .fixedSize()
        }
        .contentShape(Rectangle())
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

private struct DashboardActiveAlertRow: View, Equatable {
    let resortName: String
    let subtitle: String
    let snowText: String

    var body: some View {
        HStack(spacing: 10) {
            VStack(alignment: .leading, spacing: 2) {
                Text(resortName)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(.primary)
                    .lineLimit(1)
                Text(subtitle)
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            Spacer(minLength: 8)
            Text(snowText)
                .font(.subheadline.weight(.bold).monospacedDigit())
                .padding(.horizontal, 9)
                .padding(.vertical, 3)
                .cirqueGlassSurface(in: Capsule(), tint: .cyan)
                .foregroundStyle(.cyan)
            Image(systemName: "chevron.right")
                .font(.caption2.weight(.semibold))
                .foregroundStyle(.tertiary)
                .accessibilityHidden(true)
        }
    }
}
