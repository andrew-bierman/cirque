import CirqueCore
import SwiftUI

struct WatchDashboardView: View {
    @Bindable var store: ResortStore

    private var favoriteResorts: [Resort] {
        store.resorts.filter { store.isFavorite($0.slug) }
    }

    private var otherResorts: [Resort] {
        store.resorts.filter { !store.isFavorite($0.slug) }
    }

    /// Server-ranked 7-day leaders; `compareItems` arrives in catalog order, so it is sorted here.
    private var topSnowItems: [CompareResortItem] {
        if let leaders = store.dashboard?.leaders, !leaders.isEmpty {
            return Array(leaders.prefix(5))
        }
        return Array(store.compareItems.sorted { $0.snow7d.p50Cm > $1.snow7d.p50Cm }.prefix(5))
    }

    var body: some View {
        NavigationStack {
            List {
                if let headline = store.dashboard?.summaryHeadline, !headline.isEmpty {
                    Section("Briefing") {
                        Text(headline)
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                    }
                }

                if !topSnowItems.isEmpty {
                    Section("Top Snow (7d)") {
                        ForEach(topSnowItems) { item in
                            NavigationLink(value: item.slug) {
                                HStack {
                                    VStack(alignment: .leading, spacing: 2) {
                                        Text(item.name)
                                            .font(.headline)
                                            .lineLimit(1)
                                        Text(item.region)
                                            .font(.caption2)
                                            .foregroundStyle(.secondary)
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

                if !favoriteResorts.isEmpty {
                    Section("Favorites") {
                        ForEach(favoriteResorts) { resort in
                            NavigationLink(resort.name, value: resort.slug)
                        }
                    }
                }

                Section("Resorts") {
                    ForEach(otherResorts.prefix(20)) { resort in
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
