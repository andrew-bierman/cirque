import Foundation
import Observation

#if canImport(UserNotifications)
import UserNotifications
#endif

public enum UnitSystem: String, Codable, Sendable, CaseIterable, Identifiable {
    case imperial
    case metric

    public var id: String { rawValue }

    public var title: String {
        switch self {
        case .imperial: "Imperial (°F, in, ft)"
        case .metric: "Metric (°C, cm, m)"
        }
    }

    public var shortLabel: String {
        switch self {
        case .imperial: "US"
        case .metric: "SI"
        }
    }
}

public enum CirqueUnits: Sendable {
    public static func cmToInches(_ cm: Double) -> Double {
        cm / 2.54
    }

    public static func inchesToCm(_ inches: Double) -> Double {
        inches * 2.54
    }

    public static func celsiusToFahrenheit(_ celsius: Double) -> Double {
        celsius * 9.0 / 5.0 + 32.0
    }

    public static func kphToMph(_ kph: Double) -> Double {
        kph * 0.621371
    }

    public static func metersToFeet(_ meters: Double) -> Double {
        meters * 3.28084
    }

    public static func snowValue(_ cm: Double, unit: UnitSystem) -> Double {
        switch unit {
        case .imperial: cmToInches(cm)
        case .metric: cm
        }
    }

    public static func snowUnitLabel(_ unit: UnitSystem) -> String {
        switch unit {
        case .imperial: "in"
        case .metric: "cm"
        }
    }

    public static func formatSnow(_ cm: Double, unit: UnitSystem, decimals: Int = 1) -> String {
        let value = snowValue(cm, unit: unit)
        let format = "%.\(decimals)f"
        let formatted = String(format: format, value)
        switch unit {
        case .imperial:
            return "\(formatted)\""
        case .metric:
            return "\(formatted) cm"
        }
    }

    public static func formatSnowRange(_ range: SnowRange, unit: UnitSystem) -> String {
        let low = Int(snowValue(range.p10Cm, unit: unit).rounded())
        let high = Int(snowValue(range.p90Cm, unit: unit).rounded())
        switch unit {
        case .imperial:
            return "\(low)–\(high)\""
        case .metric:
            return "\(low)–\(high) cm"
        }
    }

    public static func formatTemp(_ tempC: Double, unit: UnitSystem) -> String {
        switch unit {
        case .imperial:
            return "\(Int(celsiusToFahrenheit(tempC).rounded()))°F"
        case .metric:
            return "\(Int(tempC.rounded()))°C"
        }
    }

    public static func formatWind(_ windKph: Double, unit: UnitSystem) -> String {
        switch unit {
        case .imperial:
            return "\(Int(kphToMph(windKph).rounded())) mph"
        case .metric:
            return "\(Int(windKph.rounded())) km/h"
        }
    }

    public static func formatElevation(_ meters: Double, unit: UnitSystem) -> String {
        switch unit {
        case .imperial:
            let feet = Int(metersToFeet(meters).rounded())
            return "\(feet.formatted(.number.grouping(.automatic))) ft"
        case .metric:
            let m = Int(meters.rounded())
            return "\(m.formatted(.number.grouping(.automatic))) m"
        }
    }
}

@MainActor
@Observable
public final class ResortStore {
    private enum DefaultsKey {
        static let selectedResort = "cirque.selectedResortSlug"
        static let selectedBand = "cirque.selectedBand"
        static let favorites = "cirque.favoriteSlugs"
        static let unitSystem = "cirque.unitSystem"
        static let alertRules = "cirque.alertRules"
    }

    /// Matches web and Android, which request the full leaderboard instead of the API default of 20.
    private enum DashboardRequest {
        static let leaderLimit = 100
    }

    public var resorts: [Resort] = []
    public var selectedResortSlug: String {
        didSet { defaults.set(selectedResortSlug, forKey: DefaultsKey.selectedResort) }
    }
    public var selectedBand: ElevationBandKey {
        didSet { defaults.set(selectedBand.rawValue, forKey: DefaultsKey.selectedBand) }
    }
    public var favoriteSlugs: Set<String> {
        didSet { defaults.set(Array(favoriteSlugs).sorted(), forKey: DefaultsKey.favorites) }
    }
    public var unitSystem: UnitSystem {
        didSet { defaults.set(unitSystem.rawValue, forKey: DefaultsKey.unitSystem) }
    }
    public var alertRules: [PowderAlertRule] {
        didSet { persistAlertRules() }
    }

    public var forecasts: [String: ForecastResponse] = [:]
    public var observations: [String: ObservationsResponse] = [:]
    public var travelCorridors: [String: TravelCorridorResponse] = [:]
    public var compareItems: [CompareResortItem] = []
    public var dashboard: DashboardResponse?
    public var accuracyScorecard: AccuracyScorecard?
    public var liveVerificationSummary: LiveVerificationSummary?
    public var alerts: [WeatherAlert] = []
    public var forecastCachedAt: [String: Date] = [:]
    public var dashboardCachedAt: Date?

    public var isLoading: Bool = false
    public var isSearching: Bool = false
    public var lastError: String?
    public var usingOfflineFallback: Bool = false
    public var searchQuery: String = ""
    public var searchResults: [SearchLocationResult] = []
    /// Query that `searchResults` was fetched for. Remote rows are hidden when it disagrees with `searchQuery`.
    private var searchResultsQuery: String = ""
    public var activePointLocation: SearchLocationResult?
    private var activePointForecast: ForecastResponse?
    /// Slugs whose `forecasts` entry is the bundled preview fixture, not live or disk-cached data.
    /// Powder alerts never evaluate these.
    private var bundledForecastSlugs: Set<String> = []

    private let apiClient: CirqueAPIClient
    private let defaults: UserDefaults
    private let diskCache: ForecastDiskCache

    public init(
        apiClient: CirqueAPIClient = CirqueAPIClient(),
        defaults: UserDefaults = .standard,
        diskCache: ForecastDiskCache = ForecastDiskCache()
    ) {
        self.apiClient = apiClient
        self.defaults = defaults
        self.diskCache = diskCache

        self.selectedResortSlug = defaults.string(forKey: DefaultsKey.selectedResort) ?? "alta"
        if let rawBand = defaults.string(forKey: DefaultsKey.selectedBand),
           let band = ElevationBandKey(rawValue: rawBand) {
            self.selectedBand = band
        } else {
            self.selectedBand = .mid
        }

        let savedFavs = defaults.stringArray(forKey: DefaultsKey.favorites) ?? []
        self.favoriteSlugs = Set(savedFavs)

        if let rawUnit = defaults.string(forKey: DefaultsKey.unitSystem),
           let unit = UnitSystem(rawValue: rawUnit) {
            self.unitSystem = unit
        } else {
            self.unitSystem = .imperial
        }

        if let data = defaults.data(forKey: DefaultsKey.alertRules),
           let decoded = try? JSONDecoder().decode([PowderAlertRule].self, from: data) {
            // A stored empty list is the user's choice (every rule deleted), not a missing value.
            self.alertRules = decoded
        } else {
            self.alertRules = [
                PowderAlertRule(resortSlug: "alta", preferredBand: .mid, minSnow24hCm: 15.0, minPowderScore: 8.0, isEnabled: true),
                PowderAlertRule(resortSlug: nil, preferredBand: .summit, minSnow24hCm: 20.0, minPowderScore: 8.5, isEnabled: true)
            ]
        }

        seedBundledFixtures()
    }

    public var selectedResort: Resort? {
        resorts.first(where: { $0.slug == selectedResortSlug }) ?? resorts.first
    }

    public var currentForecast: ForecastResponse? {
        if activePointLocation != nil {
            return activePointForecast
        }
        return forecasts[selectedResortSlug]
    }

    public var currentObservations: ObservationsResponse? {
        if activePointLocation != nil {
            return nil
        }
        return observations[selectedResortSlug]
    }

    public var currentTravelCorridor: TravelCorridorResponse? {
        guard activePointLocation == nil,
              let corridorId = TravelVisibility.corridorId(forResort: selectedResortSlug),
              let corridor = travelCorridors[corridorId],
              TravelVisibility.hasVerifiedTravelData(corridor) else {
            return nil
        }
        return corridor
    }

    public var currentForecastCachedAt: Date? {
        if activePointLocation != nil {
            return nil
        }
        return forecastCachedAt[selectedResortSlug]
    }

    public static func formatCachedAge(since date: Date, now: Date = Date()) -> String {
        let elapsed = max(0, Int(now.timeIntervalSince(date)))
        if elapsed < 60 {
            return "<1m ago"
        } else if elapsed < 3600 {
            return "\(elapsed / 60)m ago"
        } else if elapsed < 86_400 {
            return "\(elapsed / 3600)h ago"
        } else {
            return "\(elapsed / 86_400)d ago"
        }
    }

    public func offlineStatusLabel(for cachedAt: Date?, now: Date = Date()) -> String {
        if let cachedAt {
            return "Offline · Cached \(Self.formatCachedAge(since: cachedAt, now: now))"
        }
        return "Offline · Bundled preview"
    }

    public var activeDisplayName: String {
        activePointLocation?.name ?? selectedResort?.name ?? "Cirque Forecast"
    }

    public var filteredResorts: [Resort] {
        let trimmed = searchQuery.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return resorts }
        return resorts.filter {
            $0.name.localizedCaseInsensitiveContains(trimmed)
                || $0.region.localizedCaseInsensitiveContains(trimmed)
                || $0.country.localizedCaseInsensitiveContains(trimmed)
        }
    }

    public var alertMatches: [PowderAlertMatch] {
        let activeForecasts = forecasts
            .filter { !bundledForecastSlugs.contains($0.key) }
            .sorted { $0.key < $1.key }
            .map(\.value)
        return PowderAlertEngine.evaluate(forecasts: activeForecasts, rules: alertRules)
    }

    public func isFavorite(_ slug: String) -> Bool {
        favoriteSlugs.contains(slug)
    }

    public func toggleFavorite(_ slug: String) {
        if favoriteSlugs.contains(slug) {
            favoriteSlugs.remove(slug)
        } else {
            favoriteSlugs.insert(slug)
        }
    }

    public func addAlertRule(_ rule: PowderAlertRule) {
        alertRules.append(rule)
    }

    public func toggleAlertRule(_ id: UUID) {
        guard let index = alertRules.firstIndex(where: { $0.id == id }) else { return }
        alertRules[index].isEnabled.toggle()
    }

    public func removeAlertRule(_ id: UUID) {
        alertRules.removeAll { $0.id == id }
    }

    public func loadInitialData() async {
        isLoading = true
        lastError = nil
        defer { isLoading = false }

        // Independent fetches run in a task group (not `async let`, whose stack-allocated
        // children abort on Swift 6.1: "freed pointer was not the last allocation").
        // Each child returns a tagged outcome so one failure never affects the others.
        let client = apiClient
        let slug = selectedResortSlug
        var resortsResult: Result<[Resort], Error> = .failure(CancellationError())
        var compareResult: Result<[CompareResortItem], Error> = .failure(CancellationError())
        var accuracyResult: Result<AccuracyScorecard, Error> = .failure(CancellationError())
        var liveVerificationResult: Result<LiveVerificationSummary, Error> = .failure(CancellationError())
        var forecastResult: Result<ForecastResponse, Error> = .failure(CancellationError())
        var observationsResult: Result<ObservationsResponse, Error> = .failure(CancellationError())
        var liveAlerts: [WeatherAlert] = []
        var liveTravel: (String, TravelCorridorResponse)?
        var liveDashboard: DashboardResponse?

        await withTaskGroup(of: InitialFetchOutcome.self) { group in
            group.addTask { .resorts(await Self.settle { try await client.fetchResorts() }) }
            group.addTask { .compare(await Self.settle { try await client.fetchCompare() }) }
            group.addTask { .accuracy(await Self.settle { try await client.fetchAccuracy() }) }
            group.addTask {
                .liveVerification(await Self.settle { try await client.fetchLiveVerificationSummary() })
            }
            group.addTask { .forecast(await Self.settle { try await client.fetchForecast(slug: slug) }) }
            group.addTask { .observations(await Self.settle { try await client.fetchObservations(slug: slug) }) }
            group.addTask { .alerts(await Self.fetchAlerts(client: client, slug: slug)) }
            group.addTask { .travel(await Self.fetchTravelCorridor(client: client, forResort: slug)) }
            group.addTask {
                .dashboard(try? await client.fetchDashboard(limit: DashboardRequest.leaderLimit))
            }

            for await outcome in group {
                switch outcome {
                case .resorts(let r): resortsResult = r
                case .compare(let r): compareResult = r
                case .accuracy(let r): accuracyResult = r
                case .liveVerification(let r): liveVerificationResult = r
                case .forecast(let r): forecastResult = r
                case .observations(let r): observationsResult = r
                case .alerts(let a): liveAlerts = a
                case .travel(let t): liveTravel = t.map { ($0.corridorId, $0.response) }
                case .dashboard(let d): liveDashboard = d
                }
            }
        }

        var anyCoreSucceeded = false
        var firstError: Error?

        switch resortsResult {
        case .success(let liveResorts):
            self.resorts = liveResorts
            anyCoreSucceeded = true
        case .failure(let error):
            firstError = firstError ?? error
            if resorts.isEmpty {
                seedBundledFixtures()
            }
        }

        switch compareResult {
        case .success(let liveCompare):
            self.compareItems = liveCompare
            anyCoreSucceeded = true
        case .failure(let error):
            firstError = firstError ?? error
        }

        if case .success(let liveAccuracy) = accuracyResult {
            self.accuracyScorecard = liveAccuracy
        }

        if case .success(let liveSummary) = liveVerificationResult {
            self.liveVerificationSummary = liveSummary
        }

        switch forecastResult {
        // Store under the slug that was fetched: the selection can change while the load is in flight.
        case .success(let liveForecast):
            self.forecasts[slug] = liveForecast
            self.forecastCachedAt[slug] = nil
            self.bundledForecastSlugs.remove(slug)
            anyCoreSucceeded = true
            try? await diskCache.saveForecast(liveForecast, for: slug)
        case .failure(let error):
            firstError = firstError ?? error
            if let cachedForecast = await diskCache.loadForecast(for: slug) {
                self.forecasts[slug] = cachedForecast.forecast
                self.forecastCachedAt[slug] = cachedForecast.cachedAt
                self.bundledForecastSlugs.remove(slug)
            }
        }

        if case .success(let liveObservations) = observationsResult {
            self.observations[slug] = liveObservations
        }

        // `alerts` is global, so it only takes this resort's alerts while this resort is still shown.
        if slug == selectedResortSlug, activePointLocation == nil {
            self.alerts = liveAlerts
        }
        if let (corridorId, travel) = liveTravel {
            self.travelCorridors[corridorId] = travel
        }

        if let liveDashboard {
            self.dashboard = liveDashboard
            self.dashboardCachedAt = nil
            anyCoreSucceeded = true
            try? await diskCache.saveDashboard(liveDashboard)
        } else if let cachedDashboard = await diskCache.loadDashboard() {
            self.dashboard = cachedDashboard.dashboard
            self.dashboardCachedAt = cachedDashboard.cachedAt
        } else if self.dashboard == nil, !self.compareItems.isEmpty {
            self.dashboard = CirqueFixtures.sampleDashboard(from: self.compareItems)
        }

        if anyCoreSucceeded {
            self.usingOfflineFallback = false
        } else {
            self.usingOfflineFallback = true
            self.lastError = firstError?.localizedDescription
        }
    }

    public func selectResort(_ slug: String) async {
        activePointLocation = nil
        activePointForecast = nil
        selectedResortSlug = slug
        alerts = []
        await refreshCurrentResort()
    }

    public func refreshCurrentResort() async {
        isLoading = true
        lastError = nil
        defer { isLoading = false }

        if let pointLocation = activePointLocation {
            alerts = []
            do {
                let forecast = try await apiClient.fetchPointForecast(location: pointLocation)
                guard activePointLocation == pointLocation else { return }
                activePointForecast = forecast
                usingOfflineFallback = false
            } catch {
                guard activePointLocation == pointLocation else { return }
                if Task.isCancelled || Self.isCancellation(error) { return }
                usingOfflineFallback = true
                lastError = error.localizedDescription
            }
            return
        }

        let slug = selectedResortSlug
        let client = apiClient
        var forecastResult: Result<ForecastResponse, Error> = .failure(CancellationError())
        var obsResult: Result<ObservationsResponse, Error> = .failure(CancellationError())
        var liveAlerts: [WeatherAlert] = []
        var liveTravel: (String, TravelCorridorResponse)?

        await withTaskGroup(of: InitialFetchOutcome.self) { group in
            group.addTask { .forecast(await Self.settle { try await client.fetchForecast(slug: slug) }) }
            group.addTask { .observations(await Self.settle { try await client.fetchObservations(slug: slug) }) }
            group.addTask { .alerts(await Self.fetchAlerts(client: client, slug: slug)) }
            group.addTask { .travel(await Self.fetchTravelCorridor(client: client, forResort: slug)) }

            for await outcome in group {
                switch outcome {
                case .forecast(let r): forecastResult = r
                case .observations(let r): obsResult = r
                case .alerts(let a): liveAlerts = a
                case .travel(let t): liveTravel = t.map { ($0.corridorId, $0.response) }
                default: break
                }
            }
        }

        // Per-slug dictionaries always take the response. `alerts`, `usingOfflineFallback` and
        // `lastError` are global, so a late response for a resort that is no longer shown leaves them alone.
        let isCurrent = slug == selectedResortSlug && activePointLocation == nil

        switch forecastResult {
        case .success(let liveForecast):
            forecasts[slug] = liveForecast
            forecastCachedAt[slug] = nil
            bundledForecastSlugs.remove(slug)
            // A failed observations fetch leaves the entry as it was; sample data is never shown as live.
            if case .success(let liveObs) = obsResult {
                observations[slug] = liveObs
            }
            if let (corridorId, travel) = liveTravel {
                travelCorridors[corridorId] = travel
            } else if let corridorId = TravelVisibility.corridorId(forResort: slug) {
                travelCorridors[corridorId] = nil
            }
            if isCurrent {
                alerts = liveAlerts
                usingOfflineFallback = false
            }
            try? await diskCache.saveForecast(liveForecast, for: slug)
        case .failure(let error):
            // A cancelled refresh is not an outage: keep the current state.
            if Task.isCancelled || Self.isCancellation(error) { return }
            if isCurrent {
                usingOfflineFallback = true
                lastError = error.localizedDescription
                alerts = []
            }
            if let corridorId = TravelVisibility.corridorId(forResort: slug) {
                travelCorridors[corridorId] = nil
            }
            if let cached = await diskCache.loadForecast(for: slug) {
                forecasts[slug] = cached.forecast
                forecastCachedAt[slug] = cached.cachedAt
                bundledForecastSlugs.remove(slug)
            }
        }
    }

    public func refreshDashboard() async {
        isLoading = true
        lastError = nil
        defer { isLoading = false }

        do {
            let liveDashboard = try await apiClient.fetchDashboard(limit: DashboardRequest.leaderLimit)
            self.dashboard = liveDashboard
            self.dashboardCachedAt = nil
            self.usingOfflineFallback = false
            try? await diskCache.saveDashboard(liveDashboard)
        } catch {
            if Task.isCancelled || Self.isCancellation(error) { return }
            self.usingOfflineFallback = true
            self.lastError = error.localizedDescription
            if let cached = await diskCache.loadDashboard() {
                self.dashboard = cached.dashboard
                self.dashboardCachedAt = cached.cachedAt
            } else if self.dashboard == nil, !compareItems.isEmpty {
                self.dashboard = CirqueFixtures.sampleDashboard(from: compareItems)
                self.dashboardCachedAt = nil
            }
        }
    }

    /// Curated catalog rows for the current query. Empty when the query is blank.
    /// Shown immediately so suggestions do not wait on the network.
    public func catalogSearchResults(limit: Int = 8) -> [SearchLocationResult] {
        let trimmed = searchQuery.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return [] }
        return filteredResorts.prefix(limit).map(Self.catalogSearchResult(for:))
    }

    /// Catalog matches first, then remote rows from the current query only.
    /// A new query shows the catalog alone until its own request returns.
    public var suggestedSearchResults: [SearchLocationResult] {
        let catalog = catalogSearchResults()
        let trimmed = searchQuery.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !searchResults.isEmpty, searchResultsQuery == trimmed else { return catalog }
        var seen = Set(catalog.map(\.id))
        var merged = catalog
        for result in searchResults where seen.insert(result.id).inserted {
            merged.append(result)
        }
        return merged
    }

    public func performSearch() async {
        let trimmed = searchQuery.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else {
            searchResults = []
            searchResultsQuery = ""
            isSearching = false
            return
        }

        isSearching = true
        defer { isSearching = false }

        do {
            let results = try await apiClient.searchLocations(query: trimmed)
            guard searchQuery.trimmingCharacters(in: .whitespacesAndNewlines) == trimmed else {
                return
            }
            searchResults = results
            searchResultsQuery = trimmed
        } catch {
            guard searchQuery.trimmingCharacters(in: .whitespacesAndNewlines) == trimmed else {
                return
            }
            searchResults = catalogSearchResults(limit: filteredResorts.count)
            searchResultsQuery = trimmed
        }
    }

    private static func catalogSearchResult(for resort: Resort) -> SearchLocationResult {
        SearchLocationResult(
            slug: resort.slug,
            name: resort.name,
            region: resort.region,
            country: resort.country,
            latitude: resort.latitude,
            longitude: resort.longitude,
            elevationM: resort.bands.mid.elevationM,
            timezone: resort.timezone,
            isCurated: true
        )
    }

    public func selectSearchResult(_ location: SearchLocationResult) async {
        if location.isCurated, let slug = location.slug, !slug.isEmpty {
            await selectResort(slug)
            return
        }

        activePointLocation = location
        activePointForecast = nil
        alerts = []
        isLoading = true
        lastError = nil
        defer { isLoading = false }

        do {
            let forecast = try await apiClient.fetchPointForecast(location: location)
            // A slower response for an earlier pick must not replace the location shown now.
            guard activePointLocation == location else { return }
            activePointForecast = forecast
            usingOfflineFallback = false
        } catch {
            guard activePointLocation == location else { return }
            if Task.isCancelled || Self.isCancellation(error) { return }
            usingOfflineFallback = true
            lastError = error.localizedDescription
        }
    }

    private struct TravelOutcome: Sendable {
        let corridorId: String
        let response: TravelCorridorResponse
    }

    private enum InitialFetchOutcome: Sendable {
        case resorts(Result<[Resort], Error>)
        case compare(Result<[CompareResortItem], Error>)
        case accuracy(Result<AccuracyScorecard, Error>)
        case liveVerification(Result<LiveVerificationSummary, Error>)
        case forecast(Result<ForecastResponse, Error>)
        case observations(Result<ObservationsResponse, Error>)
        case alerts([WeatherAlert])
        case travel(TravelOutcome?)
        case dashboard(DashboardResponse?)
    }

    private nonisolated static func settle<T: Sendable>(
        _ body: @Sendable () async throws -> T
    ) async -> Result<T, Error> {
        do { return .success(try await body()) } catch { return .failure(error) }
    }

    private nonisolated static func isCancellation(_ error: Error) -> Bool {
        if error is CancellationError { return true }
        if let urlError = error as? URLError, urlError.code == .cancelled { return true }
        return false
    }

    private nonisolated static func fetchAlerts(client: CirqueAPIClient, slug: String) async -> [WeatherAlert] {
        (try? await client.fetchAlerts(slug: slug).alerts) ?? []
    }

    private nonisolated static func fetchTravelCorridor(
        client: CirqueAPIClient,
        forResort slug: String
    ) async -> TravelOutcome? {
        guard let corridorId = TravelVisibility.corridorId(forResort: slug),
              let response = try? await client.fetchTravelCorridor(id: corridorId) else {
            return nil
        }
        return TravelOutcome(corridorId: corridorId, response: response)
    }

    public func requestNotificationAuthorization() async -> Bool {
        #if canImport(UserNotifications) && !os(tvOS)
        do {
            return try await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge])
        } catch {
            return false
        }
        #else
        return false
        #endif
    }

    // MARK: - Formatting Convenience

    public func formatSnow(_ cm: Double, decimals: Int = 1) -> String {
        CirqueUnits.formatSnow(cm, unit: unitSystem, decimals: decimals)
    }

    public func formatSnowRange(_ range: SnowRange) -> String {
        CirqueUnits.formatSnowRange(range, unit: unitSystem)
    }

    public func formatTemp(_ tempC: Double) -> String {
        CirqueUnits.formatTemp(tempC, unit: unitSystem)
    }

    public func formatWind(_ windKph: Double) -> String {
        CirqueUnits.formatWind(windKph, unit: unitSystem)
    }

    public func formatElevation(_ meters: Double) -> String {
        CirqueUnits.formatElevation(meters, unit: unitSystem)
    }

    // MARK: - Private

    private func seedBundledFixtures() {
        if let loadedResorts = try? CirqueFixtures.loadResorts() {
            self.resorts = loadedResorts
        }
        if let altaForecast = try? CirqueFixtures.loadAltaForecast() {
            self.forecasts[altaForecast.resortSlug] = altaForecast
            self.bundledForecastSlugs.insert(altaForecast.resortSlug)
            if !resorts.isEmpty, compareItems.isEmpty {
                self.compareItems = CirqueFixtures.sampleCompareItems(resorts: resorts, altaForecast: altaForecast)
            }
        }
        if dashboard == nil, !compareItems.isEmpty {
            self.dashboard = CirqueFixtures.sampleDashboard(from: compareItems)
        }
        if let scorecard = try? CirqueFixtures.loadAccuracyScorecard() {
            self.accuracyScorecard = scorecard
        }
        if liveVerificationSummary == nil, let liveSummary = try? CirqueFixtures.loadLiveVerificationSummary() {
            self.liveVerificationSummary = liveSummary
        }
        if let alta = resorts.first(where: { $0.slug == "alta" }), observations["alta"] == nil {
            self.observations["alta"] = CirqueFixtures.sampleObservations(for: alta)
        }
    }

    private func persistAlertRules() {
        if let data = try? JSONEncoder().encode(alertRules) {
            defaults.set(data, forKey: DefaultsKey.alertRules)
        }
    }
}
