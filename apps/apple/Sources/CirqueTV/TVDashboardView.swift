import CirqueCore
import SwiftUI

enum TVRoute: Hashable {
    case resort(slug: String)
    case search
}

struct TVDashboardView: View {
    @Bindable var store: ResortStore

    @Environment(\.scenePhase) private var scenePhase
    @State private var isRefreshing = false
    @State private var lastRefreshAttempt: Date?

    var body: some View {
        let model = TVDashboardModel(store: store)
        let now = Date()

        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 48) {
                    header(model)

                    if model.isEmpty {
                        emptyState
                    } else {
                        let alertMatches = store.alertMatches
                        if !alertMatches.isEmpty {
                            TVCardSection(title: "Powder Alerts") {
                                ForEach(alertMatches) { match in
                                    TVAlertMatchCard(match: match, store: store)
                                        .accessibilityIdentifier("tv-alert-\(match.resortSlug)")
                                }
                            }
                        }

                        if !model.favorites.isEmpty {
                            TVCardSection(title: "Favorites") {
                                ForEach(model.favorites) { entry in
                                    TVForecastCard(entry: entry, store: store, now: now)
                                        .accessibilityIdentifier("tv-favorite-\(entry.slug)")
                                }
                            }
                        }

                        if !model.leaders.isEmpty {
                            TVCardSection(title: "Powder Leaders") {
                                ForEach(model.leaders) { entry in
                                    TVForecastCard(entry: entry, store: store, now: now)
                                        .accessibilityIdentifier("tv-leader-\(entry.slug)")
                                }
                            }
                        }

                        let missing = store.dashboardResortsWithoutForecast
                        if !missing.isEmpty {
                            Text("No current forecast: \(missing.map(\.name).joined(separator: ", "))")
                                .font(.callout)
                                .foregroundStyle(.secondary)
                        }

                        if !model.regions.isEmpty {
                            Text("All Resorts")
                                .font(.title2)
                                .accessibilityAddTraits(.isHeader)
                            ForEach(model.regions) { section in
                                TVCardSection(
                                    title: section.region,
                                    subtitle: TVDashboardModel.countryName(section.country),
                                    titleFont: .title3
                                ) {
                                    ForEach(section.entries) { entry in
                                        TVResortCard(entry: entry, store: store)
                                            .accessibilityIdentifier("tv-resort-\(entry.slug)")
                                    }
                                }
                            }
                        }
                    }
                }
                .padding(48)
            }
            .onPlayPauseCommand { startRefresh() }
            .navigationTitle("Cirque Snow")
            .navigationDestination(for: TVRoute.self) { route in
                switch route {
                case .resort(let slug):
                    TVResortDetailView(store: store, slug: slug)
                case .search:
                    TVSearchView(store: store)
                }
            }
        }
        .task(id: scenePhase) {
            // Covers launch, returning to the app, and a TV left on this screen all day.
            guard scenePhase == .active else { return }
            while !Task.isCancelled {
                if TVDashboardModel(store: store).needsRefresh(
                    lastAttempt: lastRefreshAttempt,
                    isOffline: store.usingOfflineFallback
                ) {
                    startRefresh()
                }
                try? await Task.sleep(for: .seconds(5 * 60))
            }
        }
    }

    private func header(_ model: TVDashboardModel) -> some View {
        VStack(alignment: .leading, spacing: 24) {
            HStack(spacing: 24) {
                // Stays enabled while refreshing: disabling the focused button would move focus away.
                Button {
                    startRefresh()
                } label: {
                    Label("Refresh", systemImage: "arrow.clockwise")
                }
                .accessibilityIdentifier("tv-refresh")

                NavigationLink(value: TVRoute.search) {
                    Label("Search", systemImage: "magnifyingglass")
                }

                Menu {
                    Picker("Units", selection: $store.unitSystem) {
                        ForEach(UnitSystem.allCases) { unit in
                            Text(unit.title).tag(unit)
                        }
                    }
                    .pickerStyle(.inline)
                } label: {
                    Label(store.unitSystem == .metric ? "Metric" : "Imperial", systemImage: "ruler")
                }
                .accessibilityLabel("Units")
                .accessibilityValue(store.unitSystem == .metric ? "Metric" : "Imperial")
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .focusSection()

            TimelineView(.everyMinute) { context in
                let status = model.status(
                    isLoading: isRefreshing || lastRefreshAttempt == nil,
                    isOffline: store.usingOfflineFallback,
                    now: context.date
                )
                TVStatusLabel(status: status)
                    .equatable()
            }

            if let error = store.lastError, !isRefreshing {
                Text(error)
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }

            if let summary = model.summary {
                VStack(alignment: .leading, spacing: 8) {
                    Text(CirqueUnits.formatText(summary.summaryHeadline, unit: store.unitSystem))
                        .font(.title3)
                    HStack(spacing: 24) {
                        Label("\(summary.activeStormCount) Active Storms", systemImage: "cloud.snow")
                        Label("\(summary.totalResortsTracked) Resorts", systemImage: "mountain.2")
                        Label("Max 7d: \(store.formatSnow(summary.maxSnow7dCm, decimals: 0))", systemImage: "snowflake")
                            .accessibilityLabel(
                                "Maximum in the next 7 days: \(TVDashboardModel.spokenSnow(summary.maxSnow7dCm, unit: store.unitSystem))"
                            )
                    }
                    .font(.callout)
                    .foregroundStyle(.secondary)
                }
            }
        }
    }

    @ViewBuilder
    private var emptyState: some View {
        if isRefreshing || lastRefreshAttempt == nil {
            ProgressView("Loading resorts…")
                .frame(maxWidth: .infinity)
        } else {
            ContentUnavailableView {
                Label("No Resorts Available", systemImage: "mountain.2")
            } description: {
                Text("Check your connection and try again.")
            } actions: {
                Button("Retry") { startRefresh() }
            }
        }
    }

    /// Unstructured so that leaving the app mid-request does not cancel it and look like an outage.
    private func startRefresh() {
        guard !isRefreshing else { return }
        isRefreshing = true
        Task {
            await store.loadInitialData()
            lastRefreshAttempt = Date()
            isRefreshing = false
        }
    }
}

struct TVSearchView: View {
    let store: ResortStore

    @State private var query = ""

    var body: some View {
        let results = TVDashboardModel(store: store).search(query)

        ScrollView {
            if results.isEmpty {
                ContentUnavailableView.search(text: query)
            } else {
                TVCardGrid {
                    ForEach(results) { entry in
                        TVResortCard(entry: entry, store: store)
                            .accessibilityIdentifier("tv-resort-\(entry.slug)")
                    }
                }
                .padding(48)
            }
        }
        .searchable(text: $query, prompt: "Resort, region or country")
        .navigationTitle("Search Resorts")
    }
}

struct TVStatusLabel: View, Equatable {
    let status: TVDashboardModel.Status

    var body: some View {
        Label(status.text, systemImage: status.systemImage)
            .font(.callout)
            .foregroundStyle(.secondary)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(status.text)
            .accessibilityIdentifier("tv-status")
    }
}

private struct TVCardGrid<Content: View>: View {
    @ViewBuilder let content: Content

    var body: some View {
        LazyVGrid(
            columns: [GridItem(.adaptive(minimum: 400, maximum: 560), spacing: 32)],
            alignment: .leading,
            spacing: 32
        ) {
            content
        }
        // Rows differ in length; the section catches vertical moves that have no card directly in line.
        .frame(maxWidth: .infinity, alignment: .leading)
        .focusSection()
    }
}

private struct TVCardSection<Content: View>: View {
    let title: String
    var subtitle: String?
    var titleFont: Font = .title2
    @ViewBuilder let content: Content

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            HStack(alignment: .firstTextBaseline, spacing: 16) {
                Text(title)
                    .font(titleFont)
                if let subtitle {
                    Text(subtitle)
                        .font(.callout)
                        .foregroundStyle(.secondary)
                }
            }
            .accessibilityElement(children: .combine)
            .accessibilityAddTraits(.isHeader)

            TVCardGrid { content }
        }
    }
}

private struct TVForecastCard: View {
    let entry: TVDashboardModel.Entry
    let store: ResortStore
    let now: Date

    var body: some View {
        let forecast = entry.forecast
        NavigationLink(value: TVRoute.resort(slug: entry.slug)) {
            TVForecastCardContent(
                name: entry.name,
                locationLine: "\(entry.region) • \(entry.country)",
                snow7dText: forecast.map { store.formatSnow($0.snow7d.p50Cm, decimals: 0) },
                snow24hText: forecast.map { "24h: \(store.formatSnowRange($0.snow24h))" },
                scoreAndTempText: forecast.map {
                    "Score \(String(format: "%.1f", $0.powderScore)) • \(store.formatTemp($0.currentTempC))"
                },
                oldText: forecast.flatMap { RankingStatus.oldText($0, now: now) }
            )
            .equatable()
        }
        .buttonStyle(.card)
        .accessibilityLabel(TVDashboardModel.spokenLabel(for: entry, unit: store.unitSystem))
    }
}

private struct TVForecastCardContent: View, Equatable {
    let name: String
    let locationLine: String
    let snow7dText: String?
    let snow24hText: String?
    let scoreAndTempText: String?
    let oldText: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(name)
                    .font(.headline)
                    .lineLimit(1)
                    .minimumScaleFactor(0.8)
                Spacer(minLength: 8)
                if let snow7dText {
                    Text(snow7dText)
                        .font(.title3)
                        .bold()
                        .monospacedDigit()
                    Text("7d")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
            }
            Text(locationLine)
                .font(.subheadline)
                .foregroundStyle(.secondary)
                .lineLimit(1)
            HStack {
                if let snow24hText, let scoreAndTempText {
                    Text(snow24hText)
                    Spacer()
                    Text(scoreAndTempText)
                } else {
                    Text("No forecast loaded")
                }
            }
            .font(.caption.monospacedDigit())
            .foregroundStyle(.secondary)
            if let oldText {
                Label(oldText, systemImage: "clock.arrow.circlepath")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
        }
        .padding(20)
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

private struct TVResortCard: View {
    let entry: TVDashboardModel.Entry
    let store: ResortStore

    var body: some View {
        NavigationLink(value: TVRoute.resort(slug: entry.slug)) {
            TVResortCardContent(name: entry.name, detail: detail)
                .equatable()
        }
        .buttonStyle(.card)
    }

    private var detail: String {
        guard let elevation = entry.summitElevationM else { return entry.region }
        return "\(entry.region) • Summit \(store.formatElevation(elevation))"
    }
}

private struct TVResortCardContent: View, Equatable {
    let name: String
    let detail: String

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(name)
                .font(.headline)
                .lineLimit(1)
            Text(detail)
                .font(.caption)
                .foregroundStyle(.secondary)
                .lineLimit(1)
        }
        .padding(20)
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

private struct TVAlertMatchCard: View {
    let match: PowderAlertMatch
    let store: ResortStore

    var body: some View {
        NavigationLink(value: TVRoute.resort(slug: match.resortSlug)) {
            TVAlertMatchCardContent(
                resortName: match.resortName,
                snow24hText: store.formatSnow(match.snow24hCm),
                headlineText: CirqueUnits.formatText(match.headline, unit: store.unitSystem),
                footerText: "\(match.band.title) • Powder Score \(String(format: "%.1f", match.powderScore))"
            )
            .equatable()
        }
        .buttonStyle(.card)
    }
}

private struct TVAlertMatchCardContent: View, Equatable {
    let resortName: String
    let snow24hText: String
    let headlineText: String
    let footerText: String

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Label(resortName, systemImage: "bell.badge.fill")
                    .font(.headline)
                    .foregroundStyle(.cyan)
                    .lineLimit(1)
                    .minimumScaleFactor(0.8)
                Spacer(minLength: 8)
                Text(snow24hText)
                    .font(.title3.bold().monospacedDigit())
                Text("24h")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            Text(headlineText)
                .font(.subheadline)
                .foregroundStyle(.secondary)
                .lineLimit(2)
            Text(footerText)
                .font(.caption.monospacedDigit())
                .foregroundStyle(.secondary)
        }
        .padding(20)
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}
