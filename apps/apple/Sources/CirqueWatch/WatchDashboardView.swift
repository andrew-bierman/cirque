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

                if !store.compareItems.isEmpty {
                    Section("Top Snow (7d)") {
                        ForEach(store.compareItems.prefix(5)) { item in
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
                        Image(systemName: "arrow.clockwise")
                    }
                    .disabled(store.isLoading)
                }
            }
        }
    }
}
