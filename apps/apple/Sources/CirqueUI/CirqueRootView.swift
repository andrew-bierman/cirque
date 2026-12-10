import CirqueCore
import SwiftUI

public enum CirqueSection: String, CaseIterable, Identifiable, Hashable {
    case forecast
    case map
    case compare
    case accuracy
    case alerts

    public var id: String { rawValue }

    public var title: String {
        switch self {
        case .forecast: "Forecast"
        case .map: "Map"
        case .compare: "Compare"
        case .accuracy: "Accuracy"
        case .alerts: "Alerts"
        }
    }

    public var systemImage: String {
        switch self {
        case .forecast: "snowflake"
        case .map: "map.fill"
        case .compare: "arrow.left.arrow.right"
        case .accuracy: "chart.xyaxis.line"
        case .alerts: "bell.badge"
        }
    }
}

public struct CirqueRootView: View {
    @State private var store: ResortStore
    @State private var selectedSection: CirqueSection? = .forecast
    @State private var activeTab: CirqueSection = .forecast
    @State private var hasLoaded = false

    #if !os(macOS)
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass
    #endif

    public init(store: ResortStore = ResortStore()) {
        _store = State(initialValue: store)
    }

    public var body: some View {
        Group {
            #if os(macOS)
            splitNavigationView
            #else
            if horizontalSizeClass == .compact {
                compactTabView
            } else {
                splitNavigationView
            }
            #endif
        }
        .task {
            guard !hasLoaded else { return }
            hasLoaded = true
            await store.loadInitialData()
        }
        .task(id: store.searchQuery) {
            let trimmed = store.searchQuery.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !trimmed.isEmpty else {
                store.searchResults = []
                return
            }
            try? await Task.sleep(for: .milliseconds(250))
            guard !Task.isCancelled else { return }
            await store.performSearch()
        }
    }

    #if !os(macOS)
    private var compactTabView: some View {
        TabView(selection: $activeTab) {
            NavigationStack {
                ResortDetailView(store: store)
                    .toolbar { sharedToolbarContent }
                    .searchable(text: $store.searchQuery, prompt: "Search any mountain...")
                    .searchSuggestions {
                        if store.isSearching {
                            HStack(spacing: 8) {
                                ProgressView()
                                Text("Searching mountains...")
                                    .foregroundStyle(.secondary)
                            }
                        } else {
                            ForEach(store.searchResults) { result in
                                Button {
                                    Task {
                                        await store.selectSearchResult(result)
                                        store.searchQuery = ""
                                    }
                                } label: {
                                    searchResultRow(result)
                                }
                            }
                        }
                    }
            }
            .tabItem {
                Label(CirqueSection.forecast.title, systemImage: CirqueSection.forecast.systemImage)
            }
            .tag(CirqueSection.forecast)

            NavigationStack {
                ResortMapView(store: store) { slug in
                    Task {
                        await store.selectResort(slug)
                        activeTab = .forecast
                    }
                }
                .toolbar { sharedToolbarContent }
            }
            .tabItem {
                Label(CirqueSection.map.title, systemImage: CirqueSection.map.systemImage)
            }
            .tag(CirqueSection.map)

            NavigationStack {
                CompareView(store: store) { slug in
                    Task {
                        await store.selectResort(slug)
                        activeTab = .forecast
                    }
                }
                .toolbar { sharedToolbarContent }
            }
            .tabItem {
                Label(CirqueSection.compare.title, systemImage: CirqueSection.compare.systemImage)
            }
            .tag(CirqueSection.compare)

            NavigationStack {
                AccuracyView(store: store)
                    .toolbar { sharedToolbarContent }
            }
            .tabItem {
                Label(CirqueSection.accuracy.title, systemImage: CirqueSection.accuracy.systemImage)
            }
            .tag(CirqueSection.accuracy)

            NavigationStack {
                AlertsView(store: store)
                    .toolbar { sharedToolbarContent }
            }
            .tabItem {
                Label(CirqueSection.alerts.title, systemImage: CirqueSection.alerts.systemImage)
            }
            .badge(store.alertMatches.count)
            .tag(CirqueSection.alerts)
        }
    }
    #endif

    private var splitNavigationView: some View {
        NavigationSplitView {
            List(selection: $selectedSection) {
                Section("Views") {
                    ForEach(CirqueSection.allCases) { section in
                        NavigationLink(value: section) {
                            HStack {
                                Label(section.title, systemImage: section.systemImage)
                                Spacer()
                                if section == .alerts, !store.alertMatches.isEmpty {
                                    Text("\(store.alertMatches.count)")
                                        .font(.caption2.weight(.bold))
                                        .padding(.horizontal, 6)
                                        .padding(.vertical, 2)
                                        .background(Color.accentColor.opacity(0.18), in: Capsule())
                                }
                            }
                        }
                    }
                }

                if !store.searchQuery.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                    Section("Global Mountain Search") {
                        if store.isSearching && store.searchResults.isEmpty {
                            HStack(spacing: 8) {
                                ProgressView()
                                    .controlSize(.small)
                                Text("Searching mountains...")
                                    .font(.caption)
                                    .foregroundStyle(.secondary)
                            }
                        } else if store.searchResults.isEmpty {
                            Text("No global locations found.")
                                .font(.caption)
                                .foregroundStyle(.secondary)
                        } else {
                            ForEach(store.searchResults) { result in
                                Button {
                                    selectedSection = .forecast
                                    Task {
                                        await store.selectSearchResult(result)
                                    }
                                } label: {
                                    searchResultRow(result)
                                }
                                .buttonStyle(.plain)
                                .listRowBackground(
                                    store.activePointLocation?.id == result.id
                                        ? Color.accentColor.opacity(0.14)
                                        : Color.clear
                                )
                            }
                        }
                    }
                }

                Section("Resorts") {
                    ForEach(store.filteredResorts) { resort in
                        Button {
                            selectedSection = .forecast
                            Task {
                                await store.selectResort(resort.slug)
                            }
                        } label: {
                            HStack {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(resort.name)
                                        .font(.body.weight(store.activePointLocation == nil && resort.slug == store.selectedResortSlug ? .semibold : .regular))
                                        .foregroundStyle(.primary)
                                    Text(resort.region)
                                        .font(.caption)
                                        .foregroundStyle(.secondary)
                                }
                                Spacer()
                                if store.isFavorite(resort.slug) {
                                    Image(systemName: "star.fill")
                                        .font(.caption)
                                        .foregroundStyle(.yellow)
                                }
                            }
                            .padding(.vertical, 2)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .listRowBackground(
                            store.activePointLocation == nil && resort.slug == store.selectedResortSlug
                                ? Color.accentColor.opacity(0.14)
                                : Color.clear
                        )
                    }
                }
            }
            .searchable(text: $store.searchQuery, prompt: "Search any mountain...")
            .navigationTitle("Cirque")
            #if os(macOS)
            .navigationSplitViewColumnWidth(min: 220, ideal: 250)
            #endif
        } detail: {
            NavigationStack {
                detailContent(for: selectedSection ?? .forecast)
                    .toolbar { sharedToolbarContent }
            }
        }
    }

    @ViewBuilder
    private func detailContent(for section: CirqueSection) -> some View {
        switch section {
        case .forecast:
            ResortDetailView(store: store)
        case .map:
            ResortMapView(store: store) { slug in
                Task {
                    await store.selectResort(slug)
                    selectedSection = .forecast
                }
            }
        case .compare:
            CompareView(store: store) { slug in
                Task {
                    await store.selectResort(slug)
                    selectedSection = .forecast
                }
            }
        case .accuracy:
            AccuracyView(store: store)
        case .alerts:
            AlertsView(store: store)
        }
    }

    private func searchResultRow(_ result: SearchLocationResult) -> some View {
        HStack(spacing: 8) {
            VStack(alignment: .leading, spacing: 2) {
                Text(result.name)
                    .font(.body.weight(.medium))
                    .foregroundStyle(.primary)
                Text("\(result.region), \(result.country) • \(store.formatElevation(result.elevationM))")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            Spacer()
            if result.isCurated {
                Text("Curated")
                    .font(.caption2.weight(.semibold))
                    .padding(.horizontal, 6)
                    .padding(.vertical, 2)
                    .background(Color.cyan.opacity(0.18), in: Capsule())
                    .foregroundStyle(.cyan)
            } else {
                Image(systemName: "mappin.and.ellipse")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
        }
        .padding(.vertical, 2)
        .contentShape(Rectangle())
    }

    @ToolbarContentBuilder
    private var sharedToolbarContent: some ToolbarContent {
        ToolbarItem(placement: .automatic) {
            Menu {
                Picker("Units", selection: $store.unitSystem) {
                    ForEach(UnitSystem.allCases) { unit in
                        Text(unit.title).tag(unit)
                    }
                }
                if !store.resorts.isEmpty {
                    Divider()
                    Menu("Switch Resort") {
                        ForEach(store.resorts) { resort in
                            Button {
                                Task { await store.selectResort(resort.slug) }
                            } label: {
                                if resort.slug == store.selectedResortSlug {
                                    Label(resort.name, systemImage: "checkmark")
                                } else {
                                    Text(resort.name)
                                }
                            }
                        }
                    }
                }
            } label: {
                Label(store.unitSystem.shortLabel, systemImage: "slider.horizontal.3")
            }
        }
    }
}
