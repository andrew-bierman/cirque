import CirqueCore
import SwiftUI

struct TVDashboardView: View {
    @Bindable var store: ResortStore

    private let columns = [
        GridItem(.adaptive(minimum: 340, maximum: 440), spacing: 32)
    ]

    /// Server-ranked 7-day leaders; `compareItems` arrives in catalog order, so it is sorted here.
    private var powderLeaders: [CompareResortItem] {
        if let leaders = store.dashboard?.leaders, !leaders.isEmpty {
            return Array(leaders.prefix(12))
        }
        return Array(store.compareItems.sorted { $0.snow7d.p50Cm > $1.snow7d.p50Cm }.prefix(12))
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 36) {
                    if let dashboard = store.dashboard {
                        VStack(alignment: .leading, spacing: 8) {
                            Text(dashboard.summaryHeadline)
                                .font(.title3)
                            HStack(spacing: 24) {
                                Label("\(dashboard.activeStormCount) Active Storms", systemImage: "cloud.snow")
                                Label("\(dashboard.totalResortsTracked) Resorts", systemImage: "mountain.2")
                                Label("Max 7d: \(store.formatSnow(dashboard.maxSnow7dCm, decimals: 0))", systemImage: "snowflake")
                            }
                            .font(.callout)
                            .foregroundStyle(.secondary)
                        }
                    }

                    if !powderLeaders.isEmpty {
                        VStack(alignment: .leading, spacing: 16) {
                            Text("Powder Leaders")
                                .font(.title2)
                            LazyVGrid(columns: columns, spacing: 24) {
                                ForEach(powderLeaders) { item in
                                    NavigationLink(value: item.slug) {
                                        VStack(alignment: .leading, spacing: 10) {
                                            HStack {
                                                Text(item.name)
                                                    .font(.headline)
                                                    .lineLimit(1)
                                                Spacer()
                                                Text(store.formatSnow(item.snow7d.p50Cm, decimals: 0))
                                                    .font(.title3)
                                                    .bold()
                                                    .monospacedDigit()
                                            }
                                            Text("\(item.region) • \(item.country)")
                                                .font(.subheadline)
                                                .foregroundStyle(.secondary)
                                            HStack {
                                                Text("24h: \(store.formatSnowRange(item.snow24h))")
                                                Spacer()
                                                Text("Temp: \(store.formatTemp(item.currentTempC))")
                                            }
                                            .font(.caption)
                                            .foregroundStyle(.secondary)
                                        }
                                        .padding(20)
                                        .frame(maxWidth: .infinity, alignment: .leading)
                                    }
                                    .buttonStyle(.card)
                                }
                            }
                        }
                    }

                    VStack(alignment: .leading, spacing: 16) {
                        Text("All Resorts")
                            .font(.title2)
                        LazyVGrid(columns: columns, spacing: 20) {
                            ForEach(store.resorts.prefix(24)) { resort in
                                NavigationLink(value: resort.slug) {
                                    VStack(alignment: .leading, spacing: 6) {
                                        Text(resort.name)
                                            .font(.headline)
                                            .lineLimit(1)
                                        Text("\(resort.region) • Summit \(store.formatElevation(resort.bands.summit.elevationM))")
                                            .font(.caption)
                                            .foregroundStyle(.secondary)
                                    }
                                    .padding(16)
                                    .frame(maxWidth: .infinity, alignment: .leading)
                                }
                                .buttonStyle(.card)
                            }
                        }
                    }
                }
                .padding(48)
            }
            .navigationTitle("Cirque Snow")
            .navigationDestination(for: String.self) { slug in
                TVResortDetailView(store: store, slug: slug)
            }
            .toolbar {
                ToolbarItem(placement: .primaryAction) {
                    Button {
                        Task { await store.refreshDashboard() }
                    } label: {
                        Label("Refresh", systemImage: "arrow.clockwise")
                    }
                    .disabled(store.isLoading)
                }
            }
        }
    }
}
