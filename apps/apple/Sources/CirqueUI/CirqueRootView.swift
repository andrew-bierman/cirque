import CirqueCore
import Foundation
import Observation
import SwiftUI
#if os(macOS)
import AppKit
#endif

public enum CirqueSection: String, CaseIterable, Identifiable, Hashable, Sendable {
    case dashboard
    case forecast
    case map
    case compare

    public var id: String { rawValue }

    public var title: String {
        switch self {
        case .dashboard: "Dashboard"
        case .forecast: "Forecast"
        case .map: "Map"
        case .compare: "Compare"
        }
    }

    public var systemImage: String {
        switch self {
        case .dashboard: "mountain.2.fill"
        case .forecast: "snowflake"
        case .map: "map.fill"
        case .compare: "arrow.left.arrow.right"
        }
    }
}

private enum CirqueMoreDestination: String, Identifiable {
    case accuracy
    case alerts

    var id: String { rawValue }
}

private enum ResortMacroRegion: String, CaseIterable, Identifiable, Sendable {
    case northAmerica = "North America"
    case europe = "Europe"
    case japan = "Japan"
    case southernHemisphere = "Southern Hemisphere"
    case backcountryPeaks = "Backcountry & Alpine Peaks"

    private static let southernHemisphereCountries: Set<String> = ["CL", "AR", "NZ", "AU"]
    private static let northAmericaCountries: Set<String> = ["US", "CA"]

    var id: String { rawValue }

    static func classify(_ resort: Resort) -> ResortMacroRegion {
        if resort.region.localizedCaseInsensitiveContains("Backcountry") {
            return .backcountryPeaks
        }
        let country = resort.country.uppercased()
        if country == "JP" {
            return .japan
        }
        if resort.latitude < 0 || southernHemisphereCountries.contains(country) {
            return .southernHemisphere
        }
        if northAmericaCountries.contains(country) {
            return .northAmerica
        }
        return .europe
    }

    /// Groups resorts into ordered macro-regions in a single pass instead of scanning once per region.
    static func grouped(_ resorts: [Resort]) -> [(region: ResortMacroRegion, resorts: [Resort])] {
        var buckets: [ResortMacroRegion: [Resort]] = [:]
        for resort in resorts {
            buckets[classify(resort), default: []].append(resort)
        }
        return allCases.compactMap { region in
            guard let list = buckets[region], !list.isEmpty else { return nil }
            return (region: region, resorts: list)
        }
    }
}

/// Bridges macOS menu-bar keyboard shortcuts into `CirqueRootView`.
@MainActor
@Observable
public final class CirqueCommandRouter {
    public enum Command: Equatable, Sendable {
        case selectSection(CirqueSection)
        case openAlerts
        case openAccuracy
        case toggleUnits
        case refresh
    }

    public private(set) var sequence = 0
    public private(set) var lastCommand: Command?

    public init() {}

    public func send(_ command: Command) {
        lastCommand = command
        sequence += 1
    }
}

private enum CirqueScreenshotTarget {
    case section(CirqueSection, focusCharts: Bool = false)
    case sheet(CirqueMoreDestination)

    static func resolve(
        defaults: UserDefaults = .standard,
        arguments: [String] = ProcessInfo.processInfo.arguments
    ) -> CirqueScreenshotTarget? {
        let raw: String? = {
            if let value = defaults.string(forKey: "CirqueScreenshotScreen"), !value.isEmpty {
                return value
            }
            if let idx = arguments.firstIndex(of: "-CirqueScreenshotScreen"),
               arguments.indices.contains(idx + 1) {
                return arguments[idx + 1]
            }
            return nil
        }()

        switch raw?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() {
        case "dashboard":
            return .section(.dashboard)
        case "forecast":
            return .section(.forecast)
        case "charts":
            return .section(.forecast, focusCharts: true)
        case "map":
            return .section(.map)
        case "compare":
            return .section(.compare)
        case "accuracy":
            return .sheet(.accuracy)
        case "alerts":
            return .sheet(.alerts)
        default:
            return nil
        }
    }
}

@MainActor
private enum ScreenshotTourGate {
    static var started = false

    /// Tour only: makes the app's own window key and the app active, so captures show a lit
    /// window (not dimmed with grey traffic lights). Plain AppKit calls on our own window; no
    /// Accessibility, AppleScript or other permission is involved.
    static func activateOwnWindow() {
        #if os(macOS) && DEBUG
        NSApp.activate()
        let windows = NSApplication.shared.windows
        let window = windows.first { $0.isVisible && $0.canBecomeMain && !($0 is NSPanel) } ?? windows.first { $0.canBecomeMain }
        if let sheet = window?.attachedSheet {
            sheet.makeKeyAndOrderFront(nil)  // keep the accuracy sheet lit
        } else {
            window?.makeKeyAndOrderFront(nil)
        }
        #endif
    }
}

public struct CirqueRootView: View {
    @State private var store: ResortStore
    private let router: CirqueCommandRouter?
    /// Shared by the compact tabs and the regular sidebar, so resizing keeps the current screen.
    @State private var selectedSection: CirqueSection = .dashboard
    @State private var screen = CirqueScreenState()
    @State private var activeMoreSheet: CirqueMoreDestination?
    /// macOS shows Accuracy inline in the detail column; a sheet would clip it and dim the window.
    @State private var showsAccuracyDetail = false
    @State private var hasLoaded = false
    /// A link that arrived before the live catalog, which can list resorts the bundled one lacks.
    @State private var pendingLinkSlug: String?
    private let initialFocusCharts: Bool
    /// Screenshot-only tour (macOS Debug, `-CirqueScreenshotTour`); `.inactive` otherwise.
    private let screenshotOptions = ScreenshotLaunchOptions.current
    @State private var detailScrollRequest: ResortDetailScrollRequest?

    #if !os(macOS)
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass
    #endif

    public init(store: ResortStore = ResortStore(), router: CirqueCommandRouter? = nil) {
        _store = State(initialValue: store)
        self.router = router
        if let target = CirqueScreenshotTarget.resolve() {
            switch target {
            case .section(let section, let focusCharts):
                _selectedSection = State(initialValue: section)
                self.initialFocusCharts = focusCharts
            case .sheet(let destination):
                _selectedSection = State(initialValue: .dashboard)
                #if os(macOS)
                _showsAccuracyDetail = State(initialValue: destination == .accuracy)
                _activeMoreSheet = State(initialValue: destination == .accuracy ? nil : destination)
                #else
                _activeMoreSheet = State(initialValue: destination)
                #endif
                self.initialFocusCharts = false
            }
        } else {
            self.initialFocusCharts = false
        }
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
            if let slug = pendingLinkSlug {
                pendingLinkSlug = nil
                openResort(slug)
            }
        }
        .onOpenURL { url in
            guard case .resort(let slug)? = CirqueDeepLink(url: url) else { return }
            openResort(slug)
        }
        .onChange(of: router?.sequence) { _, _ in
            handleRouterCommand()
        }
        .sensoryFeedback(.selection, trigger: selectedSection)
        .task {
            await runScreenshotTour()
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
        .sheet(item: $activeMoreSheet) { destination in
            NavigationStack {
                Group {
                    switch destination {
                    case .accuracy:
                        AccuracyView(store: store)
                    case .alerts:
                        AlertsView(store: store) { slug, band in
                            if let band {
                                store.selectedBand = band
                            }
                            openResort(slug)
                        }
                    }
                }
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        sheetDoneButton
                    }
                }
            }
            .cirqueToolbarVerticalBehaviorDisabled(destination == .accuracy)
            #if os(macOS)
            .frame(minWidth: 640, minHeight: 520)
            #endif
            .cirqueFormSheet()
        }
        #if os(iOS)
        .modifier(StormActivityModifier(store: store))
        #endif
    }

    /// Steps through the requested store screens and drops `<screen>.ready` after each settle
    /// time so an external `screencapture -l` knows when to shoot. No-op without the tour flag.
    private func runScreenshotTour() async {
        let options = screenshotOptions
        for note in options.diagnostics {
            FileHandle.standardError.write(Data("[cirque-tour] \(note)\n".utf8))
        }
        guard options.isActive else { return }
        // A second window must not restart the tour.
        guard !ScreenshotTourGate.started else { return }
        ScreenshotTourGate.started = true
        if let dir = options.markerDirectory, let problem = ScreenshotLaunchOptions.markerDirectoryProblem(dir) {
            FileHandle.standardError.write(Data("[cirque-tour] ERROR: \(problem)\n".utf8))
        }
        ScreenshotTourGate.activateOwnWindow()
        for (index, screen) in options.tour.enumerated() {
            ScreenshotTourGate.activateOwnWindow()
            activeMoreSheet = nil
            showsAccuracyDetail = false
            switch screen {
            case .forecast:
                selectedSection = .forecast
                detailScrollRequest = ResortDetailScrollRequest(id: index, anchor: .top)
            case .charts:
                selectedSection = .forecast
                detailScrollRequest = ResortDetailScrollRequest(id: index, anchor: .charts)
            case .map:
                selectedSection = .map
            case .compare:
                selectedSection = .compare
            case .accuracy:
                openAccuracy()
            }
            try? await Task.sleep(for: .seconds(options.interval))
            guard !Task.isCancelled else { return }
            if let dir = options.markerDirectory {
                do {
                    try ScreenshotLaunchOptions.writeMarker(for: screen, in: dir)
                } catch {
                    FileHandle.standardError.write(Data("[cirque-tour] marker write failed: \(error)\n".utf8))
                }
            }
            // The marker marks the START of the hold: the screen stays up for `hold` seconds so a
            // capture taken right after the marker never sees the next screen.
            ScreenshotTourGate.activateOwnWindow()
            try? await Task.sleep(for: .seconds(options.hold))
            guard !Task.isCancelled else { return }
        }
    }

    private func openAccuracy() {
        #if os(macOS)
        showsAccuracyDetail = true
        #else
        activeMoreSheet = .accuracy
        #endif
    }

    private func handleRouterCommand() {
        guard let command = router?.lastCommand else { return }
        switch command {
        case .selectSection(let section):
            activeMoreSheet = nil
            showsAccuracyDetail = false
            selectedSection = section
        case .openAlerts:
            activeMoreSheet = .alerts
        case .openAccuracy:
            openAccuracy()
        case .toggleUnits:
            store.unitSystem = store.unitSystem == .imperial ? .metric : .imperial
        case .refresh:
            Task { await store.loadInitialData() }
        }
    }

    private func openResort(_ slug: String) {
        guard store.resorts.contains(where: { $0.slug == slug }) else {
            pendingLinkSlug = slug
            return
        }
        pendingLinkSlug = nil
        activeMoreSheet = nil
        showsAccuracyDetail = false
        selectedSection = .forecast
        Task { await store.selectResort(slug) }
    }

    #if !os(macOS)
    private var compactTabView: some View {
        TabView(selection: $selectedSection) {
            Tab(CirqueSection.dashboard.title, systemImage: CirqueSection.dashboard.systemImage, value: CirqueSection.dashboard) {
                NavigationStack {
                    DashboardView(store: store) { slug in
                        Task {
                            selectedSection = .forecast
                            await store.selectResort(slug)
                        }
                    }
                    .toolbar { sharedToolbarContent }
                }
            }

            Tab(CirqueSection.forecast.title, systemImage: CirqueSection.forecast.systemImage, value: CirqueSection.forecast) {
                NavigationStack {
                    ResortDetailView(store: store, screen: screen, initialFocusCharts: initialFocusCharts)
                        .toolbar { sharedToolbarContent }
                        .searchable(text: $store.searchQuery, prompt: "Search any mountain...")
                        .searchSuggestions {
                            ForEach(store.suggestedSearchResults) { result in
                                Button {
                                    Task {
                                        await store.selectSearchResult(result)
                                        store.searchQuery = ""
                                    }
                                } label: {
                                    searchResultRow(result)
                                }
                                .accessibilityLabel(result.name)
                                .accessibilityIdentifier(searchSuggestionIdentifier(result))
                            }
                            if store.isSearching {
                                HStack(spacing: 8) {
                                    ProgressView()
                                    Text("Searching mountains...")
                                        .foregroundStyle(.secondary)
                                }
                            }
                        }
                }
            }

            Tab(CirqueSection.map.title, systemImage: CirqueSection.map.systemImage, value: CirqueSection.map) {
                NavigationStack {
                    ResortMapView(store: store, screen: screen) { slug in
                        Task {
                            selectedSection = .forecast
                            await store.selectResort(slug)
                        }
                    }
                    .toolbar { sharedToolbarContent }
                }
            }

            Tab(CirqueSection.compare.title, systemImage: CirqueSection.compare.systemImage, value: CirqueSection.compare) {
                NavigationStack {
                    CompareView(store: store, screen: screen) { slug in
                        Task {
                            selectedSection = .forecast
                            await store.selectResort(slug)
                        }
                    }
                    .toolbar { sharedToolbarContent }
                }
            }
        }
        .tabViewStyle(.sidebarAdaptable)
        .cirqueLiquidTabBar()
        .cirquePrefersTabBarInVerticalBar()
    }
    #endif

    /// The sidebar can clear its selection as it appears, which must not lose the current screen.
    private var sidebarSelection: Binding<CirqueSection?> {
        Binding(
            get: { showsAccuracyDetail ? nil : selectedSection },
            set: { newValue in
                if let newValue {
                    selectedSection = newValue
                    showsAccuracyDetail = false
                }
            }
        )
    }

    private var splitNavigationView: some View {
        // Visibility stays automatic: asking for all columns opens the sidebar over the content
        // when iPhone Duo is unfolded in portrait.
        NavigationSplitView {
            List(selection: sidebarSelection) {
                Section("Views") {
                    ForEach(CirqueSection.allCases) { section in
                        NavigationLink(value: section) {
                            Label(section.title, systemImage: section.systemImage)
                        }
                    }
                }

                Section("Tools") {
                    Button {
                        openAccuracy()
                    } label: {
                        Label("Accuracy & Verification", systemImage: "chart.xyaxis.line")
                            .lineLimit(1)
                            .minimumScaleFactor(0.85)
                    }
                    .buttonStyle(.plain)
                    .listRowBackground(showsAccuracyDetail ? Color.accentColor.opacity(0.14) : Color.clear)

                    Button {
                        activeMoreSheet = .alerts
                    } label: {
                        Label("Powder Alerts", systemImage: "bell.badge")
                    }
                    .buttonStyle(.plain)
                    .badge(store.alertMatches.count)
                }

                if !store.searchQuery.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                    Section("Global Mountain Search") {
                        let results = store.suggestedSearchResults
                        if results.isEmpty && store.isSearching {
                            HStack(spacing: 8) {
                                ProgressView()
                                    .controlSize(.small)
                                Text("Searching mountains...")
                                    .font(.caption)
                                    .foregroundStyle(.secondary)
                            }
                        } else if results.isEmpty {
                            Text("No global locations found.")
                                .font(.caption)
                                .foregroundStyle(.secondary)
                        } else {
                            ForEach(results) { result in
                                Button {
                                    showsAccuracyDetail = false
                                    selectedSection = .forecast
                                    Task {
                                        await store.selectSearchResult(result)
                                    }
                                } label: {
                                    searchResultRow(result)
                                }
                                .buttonStyle(.plain)
                                .accessibilityLabel(result.name)
                                .accessibilityIdentifier(searchSuggestionIdentifier(result))
                                .listRowBackground(
                                    store.activePointLocation?.id == result.id
                                        ? Color.accentColor.opacity(0.14)
                                        : Color.clear
                                )
                            }
                            if store.isSearching {
                                Text("Searching mountains...")
                                    .font(.caption)
                                    .foregroundStyle(.secondary)
                            }
                        }
                    }
                }

                let groupedSidebarResorts = ResortMacroRegion.grouped(store.filteredResorts)
                ForEach(groupedSidebarResorts, id: \.region.id) { group in
                    Section(group.region.rawValue) {
                        ForEach(group.resorts) { resort in
                            resortSidebarRow(resort)
                        }
                    }
                }
            }
            .searchable(text: $store.searchQuery, prompt: "Search any mountain...")
            .navigationTitle("Cirque")
            #if os(macOS)
            .navigationSplitViewColumnWidth(min: 220, ideal: 250)
            #else
            // No maximum: a folded display can widen the sidebar to meet the fold.
            .navigationSplitViewColumnWidth(min: 260, ideal: 320)
            #endif
        } detail: {
            NavigationStack {
                Group {
                    if showsAccuracyDetail {
                        AccuracyView(store: store)
                    } else {
                        detailContent(for: selectedSection)
                    }
                }
                .toolbar { sharedToolbarContent }
            }
        }
    }

    @ViewBuilder
    private func detailContent(for section: CirqueSection) -> some View {
        switch section {
        case .dashboard:
            DashboardView(store: store) { slug in
                Task {
                    selectedSection = .forecast
                    await store.selectResort(slug)
                }
            }
        case .forecast:
            ResortDetailView(
                store: store,
                screen: screen,
                initialFocusCharts: initialFocusCharts,
                scrollRequest: detailScrollRequest
            )
        case .map:
            ResortMapView(
                store: store,
                screen: screen,
                screenshotRegion: screenshotOptions.tour.contains(.map) ? screenshotOptions.mapRegion : nil
            ) { slug in
                Task {
                    selectedSection = .forecast
                    await store.selectResort(slug)
                }
            }
        case .compare:
            CompareView(store: store, screen: screen) { slug in
                Task {
                    selectedSection = .forecast
                    await store.selectResort(slug)
                }
            }
        }
    }

    private func resortSidebarRow(_ resort: Resort) -> some View {
        let isSelected = !showsAccuracyDetail && store.activePointLocation == nil && resort.slug == store.selectedResortSlug

        return Button {
            showsAccuracyDetail = false
            selectedSection = .forecast
            Task {
                await store.selectResort(resort.slug)
            }
        } label: {
            ResortSidebarRowContent(
                name: resort.name,
                region: resort.region,
                isSelected: isSelected
            )
            .equatable()
        }
        .buttonStyle(.plain)
        .listRowBackground(isSelected ? Color.accentColor.opacity(0.14) : Color.clear)
    }

    private func searchSuggestionIdentifier(_ result: SearchLocationResult) -> String {
        "search-suggestion-\(result.slug ?? result.id)"
    }

    private func searchResultRow(_ result: SearchLocationResult) -> some View {
        SearchResultRowContent(
            name: result.name,
            subtitle: "\(result.region), \(result.country) • \(store.formatElevation(result.elevationM))",
            isCurated: result.isCurated
        )
        .equatable()
    }

    /// Menus draw an "on" toggle as a checked item; choosing any item selects that resort.
    private func resortSelectionBinding(for resort: Resort) -> Binding<Bool> {
        Binding(
            get: { store.activePointLocation == nil && resort.slug == store.selectedResortSlug },
            set: { _ in Task { await store.selectResort(resort.slug) } }
        )
    }

    @ViewBuilder
    private var sheetDoneButton: some View {
        Button("Done", systemImage: "xmark") {
            activeMoreSheet = nil
        }
    }

    @ToolbarContentBuilder
    private var sharedToolbarContent: some ToolbarContent {
        #if os(iOS)
        #if compiler(>=6.4)
        if #available(iOS 27.0, *) {
            ToolbarItem(placement: .topBarTrailing) {
                sharedOptionsMenu
            }
            .visibilityPriority(.high)
        } else {
            ToolbarItem(placement: .topBarTrailing) {
                sharedOptionsMenu
            }
        }
        #else
        ToolbarItem(placement: .topBarTrailing) {
            sharedOptionsMenu
        }
        #endif
        #else
        ToolbarItem(placement: .automatic) {
            sharedOptionsMenu
        }
        #endif
    }

    private var sharedOptionsMenu: some View {
        let alertCount = store.alertMatches.count
        return Menu {
            Picker("Units", selection: $store.unitSystem) {
                ForEach(UnitSystem.allCases) { unit in
                    Text(unit.title).tag(unit)
                }
            }
            Divider()
            Button {
                openAccuracy()
            } label: {
                Label("Model Accuracy", systemImage: "chart.xyaxis.line")
            }
            Button {
                activeMoreSheet = .alerts
            } label: {
                if alertCount == 0 {
                    Label("Powder Alerts", systemImage: "bell.badge")
                } else {
                    Label("Powder Alerts (\(alertCount))", systemImage: "bell.badge.fill")
                }
            }
            if !store.resorts.isEmpty {
                Divider()
                Menu("Switch Resort") {
                    ForEach(ResortMacroRegion.grouped(store.resorts), id: \.region.id) { group in
                        Menu(group.region.rawValue) {
                            ForEach(group.resorts) { resort in
                                Toggle(resort.name, isOn: resortSelectionBinding(for: resort))
                            }
                        }
                    }
                }
            }
        } label: {
            Label(store.unitSystem.shortLabel, systemImage: "slider.horizontal.3")
        }
        .accessibilityHint("Units, model accuracy, powder alerts and resort options")
    }
}

private struct ResortSidebarRowContent: View, Equatable {
    let name: String
    let region: String
    let isSelected: Bool

    var body: some View {
        HStack {
            VStack(alignment: .leading, spacing: 2) {
                Text(name)
                    .font(.body.weight(isSelected ? .semibold : .regular))
                    .foregroundStyle(.primary)
                Text(region)
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            Spacer()
        }
        .padding(.vertical, 2)
        .contentShape(Rectangle())
    }
}

private struct SearchResultRowContent: View, Equatable {
    let name: String
    let subtitle: String
    let isCurated: Bool

    var body: some View {
        HStack(spacing: 8) {
            VStack(alignment: .leading, spacing: 2) {
                Text(name)
                    .font(.body.weight(.medium))
                    .foregroundStyle(.primary)
                Text(subtitle)
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            Spacer()
            if isCurated {
                Text("Curated")
                    .font(.caption2.weight(.semibold))
                    .padding(.horizontal, 6)
                    .padding(.vertical, 2)
                    .cirqueGlassSurface(in: Capsule(), tint: .cyan)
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
}
