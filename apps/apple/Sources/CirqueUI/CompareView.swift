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

    var sortKey: StormSortKey {
        switch self {
        case .snow24h: .snow24h
        case .snow48h: .snow48h
        case .snow7d: .snow7d
        case .powderScore: .powderScore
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

    var category: StormRegionCategory {
        switch self {
        case .all: .all
        case .northAmerica: .northAmerica
        case .europe: .europe
        case .japan: .japan
        case .southernHemisphere: .southernHemisphere
        case .saved: .saved
        }
    }
}

public struct CompareView: View {
    @Bindable private var store: ResortStore
    @Bindable private var screen: CirqueScreenState
    private let onSelectResort: ((String) -> Void)?
    @State private var searchText = ""

    #if !os(macOS)
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass
    #endif

    private var useCardGrid: Bool {
        #if os(macOS)
        true
        #else
        horizontalSizeClass != .compact
        #endif
    }

    public init(store: ResortStore, screen: CirqueScreenState, onSelectResort: ((String) -> Void)? = nil) {
        self.store = store
        self.screen = screen
        self.onSelectResort = onSelectResort
    }

    private var trimmedSearch: String {
        searchText.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private var hasActiveFilters: Bool {
        screen.compareRegion != .all || !trimmedSearch.isEmpty
    }

    public var body: some View {
        let now = Date()
        let items = StormRankingFilter.filterAndSort(
            items: store.compareItems,
            region: screen.compareRegion.category,
            sort: screen.compareSort.sortKey,
            query: trimmedSearch,
            favorites: store.favoriteSlugs
        )
        let unavailable = StormRankingFilter.filterUnavailable(
            resorts: store.compareResortsWithoutForecast,
            region: screen.compareRegion.category,
            query: trimmedSearch,
            favorites: store.favoriteSlugs
        )

        Group {
            if useCardGrid {
                resortGrid(items, unavailable: unavailable, now: now)
            } else {
                resortList(items, unavailable: unavailable, now: now)
            }
        }
        .navigationTitle("Resort Compare")
        #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        #endif
        .searchable(text: $searchText, prompt: "Filter resorts...")
        .refreshable {
            await store.loadInitialData()
        }
        .sensoryFeedback(.selection, trigger: store.favoriteSlugs)
        .sensoryFeedback(.selection, trigger: screen.compareRegion)
        .sensoryFeedback(.selection, trigger: screen.compareSort)
        .toolbar {
            ToolbarItem(placement: .cirquePinnedTrailing) {
                filterMenu
            }
        }
    }

    private func resortList(
        _ items: [CompareResortItem],
        unavailable: [Resort],
        now: Date
    ) -> some View {
        List {
            Section {
                if items.isEmpty {
                    emptyState
                } else {
                    ForEach(items) { item in
                        resortButton(item, now: now)
                    }
                }
            } header: {
                activeFilterLine(now: now)
            }
            ResortsWithoutForecastSection(resorts: unavailable)
        }
        #if os(iOS)
        .listStyle(.insetGrouped)
        #endif
    }

    private func resortGrid(
        _ items: [CompareResortItem],
        unavailable: [Resort],
        now: Date
    ) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                activeFilterLine(now: now)
                    .font(.subheadline)
                    .foregroundStyle(.secondary)

                if items.isEmpty {
                    emptyState
                } else {
                    AdaptiveCardGrid(spacing: 14) {
                        ForEach(items) { item in
                            resortButton(item, now: now, isCard: true)
                        }
                    }
                }
                if !unavailable.isEmpty {
                    Text("No current forecast: \(unavailable.map(\.name).joined(separator: ", "))")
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

    private func resortButton(_ item: CompareResortItem, now: Date, isCard: Bool = false) -> some View {
        let isFavorite = store.isFavorite(item.slug)
        let row = CompareResortRow(
            name: item.name,
            subtitle: "\(item.region) • \(store.formatElevation(item.midElevationM))",
            powderScoreText: String(format: "%.1f", item.powderScore),
            snow24hValue: store.formatSnow(item.snow24h.p50Cm),
            snow24hRange: store.formatSnowRange(item.snow24h),
            snow48hValue: store.formatSnow(item.snow48h.p50Cm),
            snow48hRange: store.formatSnowRange(item.snow48h),
            snow7dValue: store.formatSnow(item.snow7d.p50Cm),
            snow7dRange: store.formatSnowRange(item.snow7d),
            snowQuality: item.snowQuality.displayName,
            slrText: String(format: "%.1f:1 SLR", item.avgSlr24h),
            tempText: store.formatTemp(item.currentTempC),
            oldText: RankingStatus.oldText(item, now: now),
            confidenceText: "\(Int(item.confidencePct.rounded()))% conf",
            isFavorite: isFavorite
        )

        return Button {
            onSelectResort?(item.slug)
        } label: {
            if isCard {
                row.equatable()
                    .padding(14)
                    .cirqueGlassCard(cornerRadius: 18)
            } else {
                row.equatable()
                    .contentShape(Rectangle())
            }
        }
        .buttonStyle(.plain)
        .swipeActions(edge: .leading) {
            Button {
                withAnimation {
                    store.toggleFavorite(item.slug)
                }
            } label: {
                Label(isFavorite ? "Unsave" : "Save", systemImage: isFavorite ? "star.slash" : "star")
            }
            .tint(.yellow)
        }
        .contextMenu {
            Button {
                withAnimation {
                    store.toggleFavorite(item.slug)
                }
            } label: {
                Label(
                    isFavorite ? "Remove from Saved" : "Save Mountain",
                    systemImage: isFavorite ? "star.slash" : "star"
                )
            }
        }
    }

    private var emptyState: some View {
        ContentUnavailableView {
            Label("No Resorts Match Filter", systemImage: "mountain.2")
        } description: {
            Text(hasActiveFilters ? "Clear filters or switch regions to view all mountains." : "Switch regions or pull to refresh.")
        } actions: {
            if hasActiveFilters {
                Button("Clear Filters") {
                    withAnimation {
                        screen.compareRegion = .all
                        searchText = ""
                    }
                }
                .cirqueGlassButtonStyle()
            }
        }
    }

    private func activeFilterLine(now: Date) -> some View {
        let baseSummary = "\(screen.compareRegion.title) · Sorted by \(screen.compareSort.title)"
        let summary = trimmedSearch.isEmpty ? baseSummary : "\(baseSummary) · \"\(trimmedSearch)\""

        return VStack(alignment: .leading, spacing: 2) {
            Text(summary)
                .accessibilityIdentifier("compare-active-filter")
            if store.isCompareSample {
                Text("Sample data, not a forecast")
            } else if let ageText = RankingStatus.ageText(store.compareItems, now: now) {
                Text(ageText)
            }
        }
        .textCase(nil)
    }

    private var filterMenu: some View {
        Menu {
            Section("Region") {
                Picker("Region", selection: $screen.compareRegion) {
                    ForEach(CompareRegionFilter.allCases) { region in
                        Text(region.title).tag(region)
                    }
                }
                .pickerStyle(.inline)
                .labelsHidden()
            }
            Section("Sort By") {
                Picker("Sort By", selection: $screen.compareSort) {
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
                systemImage: screen.compareRegion == .all
                    ? "line.3.horizontal.decrease.circle"
                    : "line.3.horizontal.decrease.circle.fill"
            )
        }
        .accessibilityLabel("Filter and Sort: \(screen.compareRegion.title), \(screen.compareSort.title)")
        .accessibilityIdentifier("compare-filter-menu")
    }
}

private struct CompareResortRow: View, Equatable {
    let name: String
    let subtitle: String
    let powderScoreText: String
    let snow24hValue: String
    let snow24hRange: String
    let snow48hValue: String
    let snow48hRange: String
    let snow7dValue: String
    let snow7dRange: String
    let snowQuality: String
    let slrText: String
    let tempText: String
    let oldText: String?
    let confidenceText: String
    let isFavorite: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .top) {
                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 6) {
                        Text(name)
                            .font(.headline)
                        if isFavorite {
                            Image(systemName: "star.fill")
                                .font(.caption)
                                .foregroundStyle(.yellow)
                        }
                    }
                    Text(subtitle)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
                Spacer()
                Text(powderScoreText)
                    .font(.system(.title3, design: .rounded, weight: .bold).monospacedDigit())
                    .padding(.horizontal, 10)
                    .padding(.vertical, 4)
                    .cirqueGlassSurface(in: Capsule(), tint: .cyan)
                    .foregroundStyle(.cyan)
            }

            HStack(spacing: 12) {
                metricColumn(title: "24h", value: snow24hValue, range: snow24hRange)
                metricColumn(title: "48h", value: snow48hValue, range: snow48hRange)
                metricColumn(title: "7d", value: snow7dValue, range: snow7dRange)
            }

            HStack {
                Text(snowQuality)
                Text("•")
                Text(slrText)
                Text("•")
                Text(tempText)
                Spacer()
                if let oldText {
                    Text(oldText)
                }
                Text(confidenceText)
                    .foregroundStyle(.secondary)
            }
            .font(.caption.monospacedDigit())
            .foregroundStyle(.secondary)
            .lineLimit(1)
            .minimumScaleFactor(0.85)
        }
    }

    private func metricColumn(title: String, value: String, range: String) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(title)
                .font(.caption2.weight(.semibold))
                .foregroundStyle(.secondary)
            Text(value)
                .font(.subheadline.weight(.bold).monospacedDigit())
            Text(range)
                .font(.caption2.monospacedDigit())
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
