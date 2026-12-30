import CirqueCore
import SwiftUI

struct WatchDashboardView: View {
    @Bindable var store: ResortStore

    private var content: WatchDashboardContent {
        WatchDashboardContent(
            dashboard: store.dashboard,
            compareItems: store.compareItems,
            resorts: store.resorts,
            favoriteSlugs: store.favoriteSlugs
        )
    }

    private var statusLabel: String? {
        WatchDataStatus.dashboardSource(
            hasDashboard: store.dashboard != nil,
            isSample: store.isDashboardSample,
            cachedAt: store.dashboardCachedAt
        )
        .flatMap { WatchDataStatus.label(for: $0, isRefreshing: store.isLoading) }
    }

    var body: some View {
        let content = self.content
        let alertMatches = store.alertMatches
        let now = Date()

        NavigationStack {
            List {
                if let statusLabel {
                    Section {
                        Text(statusLabel)
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                    }
                }

                if !alertMatches.isEmpty {
                    Section("Powder Alerts") {
                        ForEach(alertMatches) { match in
                            NavigationLink(value: match.resortSlug) {
                                WatchAlertMatchRow(
                                    resortName: match.resortName,
                                    subtitle: "\(match.band.title) • Score \(String(format: "%.1f", match.powderScore))",
                                    snow24hText: store.formatSnow(match.snow24hCm, decimals: 0)
                                )
                                .equatable()
                            }
                        }
                    }
                }

                if let headline = store.dashboard?.summaryHeadline, !headline.isEmpty {
                    Section("Briefing") {
                        Text(CirqueUnits.formatText(headline, unit: store.unitSystem))
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                    }
                }

                if !content.topSnow.isEmpty {
                    Section("Top Snow (7d)") {
                        ForEach(content.topSnow) { item in
                            NavigationLink(value: item.slug) {
                                WatchTopSnowRow(
                                    name: item.name,
                                    region: item.region,
                                    oldText: RankingStatus.oldText(item, now: now),
                                    snow7dText: store.formatSnow(item.snow7d.p50Cm, decimals: 0)
                                )
                                .equatable()
                            }
                        }
                    }
                }

                let missing = store.dashboardResortsWithoutForecast
                if !missing.isEmpty {
                    Section("No Current Forecast") {
                        ForEach(missing) { resort in
                            NavigationLink(resort.name, value: resort.slug)
                        }
                    }
                }

                if !content.favorites.isEmpty {
                    Section("Favorites") {
                        ForEach(content.favorites) { resort in
                            NavigationLink(value: resort.slug) {
                                WatchFavoriteRow(
                                    name: resort.name,
                                    snow7dText: content.snow7dCm(for: resort.slug).map {
                                        store.formatSnow($0, decimals: 0)
                                    }
                                )
                                .equatable()
                            }
                        }
                    }
                }

                if !content.others.isEmpty {
                    Section("Resorts") {
                        ForEach(content.others) { resort in
                            NavigationLink(value: resort.slug) {
                                WatchCatalogRow(name: resort.name, region: resort.region)
                                    .equatable()
                            }
                        }
                    }
                }

                if content.isEmpty {
                    Section {
                        if store.isLoading {
                            ProgressView("Loading resorts…")
                        } else {
                            Text("Resorts unavailable")
                            Button {
                                Task { await store.loadInitialData() }
                            } label: {
                                Label("Retry", systemImage: "arrow.clockwise")
                            }
                        }
                    }
                }

                Section("Units") {
                    Button {
                        store.unitSystem = store.unitSystem == .imperial ? .metric : .imperial
                    } label: {
                        LabeledContent("System", value: store.unitSystem.shortLabel)
                    }
                    .sensoryFeedback(.selection, trigger: store.unitSystem)
                }
            }
            .refreshable {
                await store.refreshDashboard()
            }
            .navigationTitle("Cirque")
            .navigationDestination(for: String.self) { slug in
                WatchResortDetailView(store: store, slug: slug)
            }
            .toolbar {
                ToolbarItem(placement: .primaryAction) {
                    Button {
                        Task { await store.refreshDashboard() }
                    } label: {
                        Label("Refresh", systemImage: "arrow.clockwise")
                            .labelStyle(.iconOnly)
                    }
                    .disabled(store.isLoading)
                }
            }
        }
    }
}

private struct WatchAlertMatchRow: View, Equatable {
    let resortName: String
    let subtitle: String
    let snow24hText: String

    var body: some View {
        HStack {
            VStack(alignment: .leading, spacing: 2) {
                Label(resortName, systemImage: "bell.badge.fill")
                    .font(.headline)
                    .lineLimit(1)
                Text(subtitle)
                    .font(.caption2)
                    .foregroundStyle(.secondary)
            }
            Spacer()
            Text(snow24hText)
                .font(.headline)
                .monospacedDigit()
                .foregroundStyle(.cyan)
        }
    }
}

private struct WatchTopSnowRow: View, Equatable {
    let name: String
    let region: String
    let oldText: String?
    let snow7dText: String

    var body: some View {
        HStack {
            VStack(alignment: .leading, spacing: 2) {
                Text(name)
                    .font(.headline)
                    .lineLimit(1)
                Text(region)
                    .font(.caption2)
                    .foregroundStyle(.secondary)
                if let oldText {
                    Label(oldText, systemImage: "clock.arrow.circlepath")
                        .font(.caption2)
                        .foregroundStyle(.secondary)
                }
            }
            Spacer()
            Text(snow7dText)
                .font(.headline)
                .monospacedDigit()
        }
    }
}

private struct WatchFavoriteRow: View, Equatable {
    let name: String
    let snow7dText: String?

    var body: some View {
        HStack {
            Text(name)
                .lineLimit(1)
            Spacer()
            if let snow7dText {
                Text(snow7dText)
                    .font(.footnote.weight(.semibold).monospacedDigit())
                    .foregroundStyle(.cyan)
            }
        }
    }
}

private struct WatchCatalogRow: View, Equatable {
    let name: String
    let region: String

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(name)
                .lineLimit(1)
            Text(region)
                .font(.caption2)
                .foregroundStyle(.secondary)
        }
    }
}
