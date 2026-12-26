import CirqueCore
import SwiftUI

public enum CompareSortOption: String, CaseIterable, Identifiable {
    case snow24h = "24h"
    case snow48h = "48h"
    case snow7d = "7d"
    case powderScore = "Score"

    public var id: String { rawValue }

    public var title: String {
        switch self {
        case .snow24h: "24h Snowfall"
        case .snow48h: "48h Snowfall"
        case .snow7d: "7d Snowfall"
        case .powderScore: "Powder Score"
        }
    }
}

public enum CompareRegionFilter: String, CaseIterable, Identifiable {
    case all = "All"
    case northAmerica = "N. America"
    case europe = "Europe"
    case japan = "Japan"
    case southernHemisphere = "S. Hemisphere"
    case saved = "Saved"

    public var id: String { rawValue }

    public var title: String {
        switch self {
        case .all: "All Regions"
        case .northAmerica: "North America"
        case .europe: "Europe"
        case .japan: "Japan"
        case .southernHemisphere: "Southern Hemisphere"
        case .saved: "Saved Mountains"
        }
    }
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
        let base = store.compareItems.filter { isInFilter(country: $0.country, slug: $0.slug) }
        return base.sorted { lhs, rhs in
            switch sortBy {
            case .snow24h: lhs.snow24h.p50Cm > rhs.snow24h.p50Cm
            case .snow48h: lhs.snow48h.p50Cm > rhs.snow48h.p50Cm
            case .snow7d: lhs.snow7d.p50Cm > rhs.snow7d.p50Cm
            case .powderScore: lhs.powderScore > rhs.powderScore
            }
        }
    }

    private var filteredUnavailable: [Resort] {
        store.compareResortsWithoutForecast.filter { isInFilter(country: $0.country, slug: $0.slug) }
    }

    private func isInFilter(country: String, slug: String) -> Bool {
        let country = country.uppercased()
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
            return store.favoriteSlugs.contains(slug)
        }
    }

    public var body: some View {
        let items = filteredItems

        Group {
            if useTwoColumnGrid {
                resortGrid(items)
            } else {
                resortList(items)
            }
        }
        .navigationTitle("Resort Compare")
        #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        #endif
        .refreshable {
            await store.loadInitialData()
        }
        .toolbar {
            ToolbarItem(placement: .automatic) {
                filterMenu
            }
        }
    }

    private func resortList(_ items: [CompareResortItem]) -> some View {
        List {
            Section {
                if items.isEmpty {
                    emptyState
                } else {
                    ForEach(items) { item in
                        resortButton(item)
                    }
                }
            } header: {
                activeFilterLine
            }
            ResortsWithoutForecastSection(resorts: filteredUnavailable)
        }
        #if os(iOS)
        .listStyle(.insetGrouped)
        #endif
    }

    private func resortGrid(_ items: [CompareResortItem]) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                activeFilterLine
                    .font(.subheadline)
                    .foregroundStyle(.secondary)

                if items.isEmpty {
                    emptyState
                } else {
                    LazyVGrid(
                        columns: [
                            GridItem(.flexible(), spacing: 14),
                            GridItem(.flexible(), spacing: 14)
                        ],
                        spacing: 14
                    ) {
                        ForEach(items) { item in
                            resortButton(item, isCard: true)
                        }
                    }
                }
                if !filteredUnavailable.isEmpty {
                    Text("No current forecast: \(filteredUnavailable.map(\.name).joined(separator: ", "))")
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                }
            }
            .padding()
        }
        #if os(iOS)
        // The cards use the secondary grouped colour, which needs the grouped page colour behind it.
        .background(Color(uiColor: .systemGroupedBackground))
        #endif
    }

    private func resortButton(_ item: CompareResortItem, isCard: Bool = false) -> some View {
        Button {
            onSelectResort?(item.slug)
        } label: {
            if isCard {
                compareRow(item)
                    .padding(14)
                    .cirqueGlassCard(cornerRadius: 18)
            } else {
                compareRow(item)
                    .contentShape(Rectangle())
            }
        }
        .buttonStyle(.plain)
    }

    private var emptyState: some View {
        ContentUnavailableView(
            "No Resorts Match Filter",
            systemImage: "mountain.2",
            description: Text("Switch regions or pull to refresh.")
        )
    }

    private var activeFilterLine: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text("\(regionFilter.title) · Sorted by \(sortBy.title)")
                .accessibilityIdentifier("compare-active-filter")
            if store.isCompareSample {
                Text("Sample data, not a forecast")
            } else if let ageText = RankingStatus.ageText(store.compareItems, now: Date()) {
                Text(ageText)
            }
        }
        .textCase(nil)
    }

    private var filterMenu: some View {
        Menu {
            Section("Region") {
                Picker("Region", selection: $regionFilter) {
                    ForEach(CompareRegionFilter.allCases) { region in
                        Text(region.title).tag(region)
                    }
                }
                .pickerStyle(.inline)
                .labelsHidden()
            }
            Section("Sort By") {
                Picker("Sort By", selection: $sortBy) {
                    ForEach(CompareSortOption.allCases) { option in
                        Text(option.title).tag(option)
                    }
                }
                .pickerStyle(.inline)
                .labelsHidden()
            }
        } label: {
            Label(
                "Filter and Sort",
                systemImage: regionFilter == .all
                    ? "line.3.horizontal.decrease.circle"
                    : "line.3.horizontal.decrease.circle.fill"
            )
        }
        .accessibilityLabel("Filter and Sort: \(regionFilter.title), \(sortBy.title)")
        .accessibilityIdentifier("compare-filter-menu")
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
                if let oldText = RankingStatus.oldText(item, now: Date()) {
                    Text(oldText)
                }
                Text("\(Int(item.confidencePct.rounded()))% conf")
                    .foregroundStyle(.secondary)
            }
            .font(.caption)
            .foregroundStyle(.secondary)
        }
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

/// Closes a ranking with the resorts that have no current forecast, so they never look like 0.
struct ResortsWithoutForecastSection: View {
    let resorts: [Resort]

    var body: some View {
        if !resorts.isEmpty {
            Section("No Current Forecast") {
                ForEach(resorts) { resort in
                    LabeledContent(resort.name, value: resort.region)
                }
            }
        }
    }
}
