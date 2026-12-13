import CirqueCore
import SwiftUI

public enum CompareSortOption: String, CaseIterable, Identifiable {
    case snow24h = "24h"
    case snow48h = "48h"
    case snow7d = "7d"
    case powderScore = "Score"

    public var id: String { rawValue }
}

public enum CompareRegionFilter: String, CaseIterable, Identifiable {
    case all = "All"
    case northAmerica = "N. America"
    case europe = "Europe"
    case japan = "Japan"
    case southernHemisphere = "S. Hemisphere"
    case saved = "Saved"

    public var id: String { rawValue }
}

public struct CompareView: View {
    @Bindable private var store: ResortStore
    @State private var sortBy: CompareSortOption = .snow24h
    @State private var regionFilter: CompareRegionFilter = .all
    private let onSelectResort: ((String) -> Void)?

    #if !os(macOS)
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass
    #endif

    private var useTwoColumnGrid: Bool {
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

    private var filteredItems: [CompareResortItem] {
        let base = store.compareItems.filter { item in
            let country = item.country.uppercased()
            switch regionFilter {
            case .all:
                return true
            case .northAmerica:
                return ["US", "CA", "MX", "USA", "CANADA"].contains(country)
            case .europe:
                return ["FR", "AT", "CH", "IT", "SE", "NO", "ES", "AD", "DE", "FI", "GB", "SI", "BG", "RO", "PL", "SK", "CZ"].contains(country)
            case .japan:
                return country == "JP"
            case .southernHemisphere:
                return ["CL", "AR", "NZ", "AU"].contains(country)
            case .saved:
                return store.favoriteSlugs.contains(item.slug)
            }
        }
        return base.sorted { lhs, rhs in
            switch sortBy {
            case .snow24h: lhs.snow24h.p50Cm > rhs.snow24h.p50Cm
            case .snow48h: lhs.snow48h.p50Cm > rhs.snow48h.p50Cm
            case .snow7d: lhs.snow7d.p50Cm > rhs.snow7d.p50Cm
            case .powderScore: lhs.powderScore > rhs.powderScore
            }
        }
    }

    public var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                controlsHeader

                if filteredItems.isEmpty {
                    ContentUnavailableView(
                        "No Resorts Match Filter",
                        systemImage: "mountain.2",
                        description: Text("Switch regions or pull to refresh.")
                    )
                } else if useTwoColumnGrid {
                    LazyVGrid(
                        columns: [
                            GridItem(.flexible(), spacing: 14),
                            GridItem(.flexible(), spacing: 14)
                        ],
                        spacing: 14
                    ) {
                        ForEach(filteredItems) { item in
                            Button {
                                onSelectResort?(item.slug)
                            } label: {
                                compareRow(item)
                            }
                            .buttonStyle(.plain)
                        }
                    }
                } else {
                    LazyVStack(spacing: 12) {
                        ForEach(filteredItems) { item in
                            Button {
                                onSelectResort?(item.slug)
                            } label: {
                                compareRow(item)
                            }
                            .buttonStyle(.plain)
                        }
                    }
                }
            }
            .padding()
        }
        .navigationTitle("Resort Compare")
        #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        #endif
        .refreshable {
            await store.loadInitialData()
        }
    }

    private var controlsHeader: some View {
        VStack(alignment: .leading, spacing: 10) {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 8) {
                    ForEach(CompareRegionFilter.allCases) { region in
                        let isSelected = regionFilter == region
                        Button {
                            regionFilter = region
                        } label: {
                            Text(region.rawValue)
                                .font(.caption.weight(isSelected ? .semibold : .medium))
                                .padding(.horizontal, 12)
                                .padding(.vertical, 7)
                                .background(
                                    isSelected ? Color.cyan.opacity(0.22) : Color.primary.opacity(0.06),
                                    in: Capsule()
                                )
                                .foregroundStyle(isSelected ? Color.primary : Color.secondary)
                                .overlay(
                                    Capsule()
                                        .strokeBorder(isSelected ? Color.cyan.opacity(0.5) : Color.clear, lineWidth: 1)
                                )
                        }
                        .buttonStyle(.plain)
                        .accessibilityAddTraits(isSelected ? .isSelected : [])
                    }
                }
            }

            HStack {
                Text("Sort by")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(.secondary)
                Picker("Sort by", selection: $sortBy) {
                    ForEach(CompareSortOption.allCases) { option in
                        Text(option.rawValue).tag(option)
                    }
                }
                .pickerStyle(.segmented)
            }
        }
    }

    private func compareRow(_ item: CompareResortItem) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .top) {
                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 6) {
                        Text(item.name)
                            .font(.headline)
                        if store.isFavorite(item.slug) {
                            Image(systemName: "star.fill")
                                .font(.caption)
                                .foregroundStyle(.yellow)
                        }
                    }
                    Text("\(item.region) • \(store.formatElevation(item.midElevationM))")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
                Spacer()
                Text(String(format: "%.1f", item.powderScore))
                    .font(.system(.title3, design: .rounded, weight: .bold))
                    .padding(.horizontal, 10)
                    .padding(.vertical, 4)
                    .background(Color.cyan.opacity(0.16), in: Capsule())
                    .foregroundStyle(.cyan)
            }

            HStack(spacing: 12) {
                metricColumn(title: "24h", value: store.formatSnow(item.snow24h.p50Cm), range: store.formatSnowRange(item.snow24h))
                metricColumn(title: "48h", value: store.formatSnow(item.snow48h.p50Cm), range: store.formatSnowRange(item.snow48h))
                metricColumn(title: "7d", value: store.formatSnow(item.snow7d.p50Cm), range: store.formatSnowRange(item.snow7d))
            }

            HStack {
                Text(item.snowQuality.displayName)
                Text("•")
                Text(String(format: "%.1f:1 SLR", item.avgSlr24h))
                Text("•")
                Text(store.formatTemp(item.currentTempC))
                Spacer()
                Text("\(Int(item.confidencePct.rounded()))% conf")
                    .foregroundStyle(.secondary)
            }
            .font(.caption)
            .foregroundStyle(.secondary)
        }
        .padding(14)
        .cirqueGlassCard(cornerRadius: 18, interactive: true)
    }

    private func metricColumn(title: String, value: String, range: String) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(title)
                .font(.caption2.weight(.semibold))
                .foregroundStyle(.secondary)
            Text(value)
                .font(.subheadline.weight(.bold))
            Text(range)
                .font(.caption2)
                .foregroundStyle(.secondary)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}
