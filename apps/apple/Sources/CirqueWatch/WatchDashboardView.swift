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
                                HStack {
                                    VStack(alignment: .leading, spacing: 2) {
                                        Label(match.resortName, systemImage: "bell.badge.fill")
                                            .font(.headline)
                                            .lineLimit(1)
                                        Text("\(match.band.title) • Score \(String(format: "%.1f", match.powderScore))")
                                            .font(.caption2)
                                            .foregroundStyle(.secondary)
                                    }
                                    Spacer()
                                    Text(store.formatSnow(match.snow24hCm, decimals: 0))
                                        .font(.headline)
                                        .monospacedDigit()
                                        .foregroundStyle(.cyan)
                                }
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
                                HStack {
                                    VStack(alignment: .leading, spacing: 2) {
                                        Text(item.name)
                                            .font(.headline)
                                            .lineLimit(1)
                                        Text(item.region)
                                            .font(.caption2)
                                            .foregroundStyle(.secondary)
                                        if let oldText = RankingStatus.oldText(item, now: now) {
                                            Label(oldText, systemImage: "clock.arrow.circlepath")
                                                .font(.caption2)
                                                .foregroundStyle(.secondary)
                                        }
                                    }
                                    Spacer()
                                    Text(store.formatSnow(item.snow7d.p50Cm, decimals: 0))
                                        .font(.headline)
                                        .monospacedDigit()
                                }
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
                                HStack {
                                    Text(resort.name)
                                        .lineLimit(1)
                                    Spacer()
                                    if let snow7d = content.snow7dCm(for: resort.slug) {
                                        Text(store.formatSnow(snow7d, decimals: 0))
                                            .font(.footnote.weight(.semibold).monospacedDigit())
                                            .foregroundStyle(.cyan)
                                    }
                                }
                            }
                        }
                    }
                }

                if !content.others.isEmpty {
                    Section("Resorts") {
                        ForEach(content.others) { resort in
                            NavigationLink(value: resort.slug) {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(resort.name)
                                        .lineLimit(1)
                                    Text(resort.region)
                                        .font(.caption2)
                                        .foregroundStyle(.secondary)
                                }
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
