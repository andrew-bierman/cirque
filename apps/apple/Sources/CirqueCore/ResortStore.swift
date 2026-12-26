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
    /// Shown for values that are not a displayable number (NaN, infinity, or beyond `Int`).
    private static let unavailable = "—"

    private static func whole(_ value: Double) -> Int? {
        Int(exactly: value.rounded())
    }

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
        guard value.isFinite else { return unavailable }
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
        guard let low = whole(snowValue(range.p10Cm, unit: unit)),
              let high = whole(snowValue(range.p90Cm, unit: unit)) else {
            return unavailable
        }
        switch unit {
        case .imperial:
            return "\(low)–\(high)\""
        case .metric:
            return "\(low)–\(high) cm"
        }
    }

    public static func formatTemp(_ tempC: Double, unit: UnitSystem) -> String {
        guard let degrees = whole(unit == .imperial ? celsiusToFahrenheit(tempC) : tempC) else {
            return unavailable
        }
        return unit == .imperial ? "\(degrees)°F" : "\(degrees)°C"
    }

    public static func formatWind(_ windKph: Double, unit: UnitSystem) -> String {
        guard let speed = whole(unit == .imperial ? kphToMph(windKph) : windKph) else {
            return unavailable
        }
        return unit == .imperial ? "\(speed) mph" : "\(speed) km/h"
    }

    public static func formatElevation(_ meters: Double, unit: UnitSystem) -> String {
        guard let height = whole(unit == .imperial ? metersToFeet(meters) : meters) else {
            return unavailable
        }
        return "\(height.formatted(.number.grouping(.automatic))) \(unit == .imperial ? "ft" : "m")"
    }

    /// Converts the centimetres and metres in prose from the API, which writes metric only.
    public static func formatText(_ text: String, unit: UnitSystem) -> String {
        guard unit == .imperial else { return text }

        let withConvertedRanges = replacingMetricMatches(
            in: text,
            pattern: #"(?<![A-Za-z0-9.,–-])(\d[\d,]*(?:\.\d+)?)\s*([–-])\s*(\d[\d,]*(?:\.\d+)?)\s*(cm|m)(?![A-Za-z])"#
        ) { result, match in
            guard
                let lowRange = Range(match.range(at: 1), in: result),
                let separatorRange = Range(match.range(at: 2), in: result),
                let highRange = Range(match.range(at: 3), in: result),
                let unitRange = Range(match.range(at: 4), in: result),
                let low = parseMetricNumber(result[lowRange]),
                let high = parseMetricNumber(result[highRange])
            else {
                return nil
            }
            if result[unitRange] == "cm" {
                return formatSnowRange(SnowRange(p10Cm: low, p50Cm: (low + high) / 2.0, p90Cm: high), unit: unit)
            }
            return "\(formatElevation(low, unit: unit))\(result[separatorRange])\(formatElevation(high, unit: unit))"
        }

        return replacingMetricMatches(
            in: withConvertedRanges,
            pattern: #"(?<![A-Za-z0-9.,–-])(\d[\d,]*(?:\.\d+)?)\s*(cm|m)(?![A-Za-z])"#
        ) { result, match in
            guard
                let valueRange = Range(match.range(at: 1), in: result),
                let unitRange = Range(match.range(at: 2), in: result),
                let value = parseMetricNumber(result[valueRange])
            else {
                return nil
            }
            if result[unitRange] == "cm" {
                return formatSnow(value, unit: unit)
            }
            return formatElevation(value, unit: unit)
        }
    }

    private static func replacingMetricMatches(
        in text: String,
        pattern: String,
        transform: (String, NSTextCheckingResult) -> String?
    ) -> String {
        guard let regex = try? NSRegularExpression(pattern: pattern) else { return text }
        let fullRange = NSRange(text.startIndex..<text.endIndex, in: text)
        let matches = regex.matches(in: text, range: fullRange)
        guard !matches.isEmpty else { return text }

        var result = text
        for match in matches.reversed() {
            guard
                let matchRange = Range(match.range, in: result),
                let replacement = transform(result, match)
            else {
                continue
            }
            result.replaceSubrange(matchRange, with: replacement)
        }
        return result
    }

    private static func parseMetricNumber(_ substring: Substring) -> Double? {
        Double(substring.replacingOccurrences(of: ",", with: ""))
    }
}

/// Where the forecast held for a resort came from.
public enum ForecastSource: Sendable, Equatable {
    case live
    /// The last real forecast, which the API sent because the weather models could not be reached.
    case stale
    /// Real data from an earlier fetch, shown until a refresh succeeds.
    case cached(Date)
    /// The sample shipped in the app. Never real conditions.
    case bundledPreview
}

/// What is known about official alerts for the place on screen.
public enum AlertsState: Sendable, Equatable {
    case loading
    /// The list is complete, so an empty one means no alerts.
    case current(checkedAt: Date)
    /// The alert service could not be checked. The date is its last answer, when there was one.
    case unavailable(lastCheckedAt: Date?)
    /// No alert service covers this mountain.
    case notCovered
    /// Cirque does not look up alerts for a point on the map.
    case notOffered
}

/// Whether past forecasts for a resort could be read.
public enum TrackRecordState: Sendable, Equatable {
    case loading
    case loaded(TrackRecordResponse)
    case unavailable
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
        didSet {
            defaults.set(selectedResortSlug, forKey: DefaultsKey.selectedResort)
            if selectedResortSlug != oldValue { clearAlerts() }
        }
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
    /// Alerts for the place on screen, as last received. Show `activeAlerts`, which drops expired ones.
    public var alerts: [WeatherAlert] = []
    private var alertsState: AlertsState = .loading
    public private(set) var trackRecords: [String: TrackRecordState] = [:]
    /// Resorts the last rankings answer left out because they have no current forecast.
    private var compareUnavailableSlugs: [String] = []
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
    public var activePointLocation: SearchLocationResult? {
        didSet {
            if activePointLocation != oldValue { clearAlerts() }
        }
    }
    private var activePointForecast: ForecastResponse?
    /// Slugs whose `forecasts` entry is the bundled preview fixture, not live or disk-cached data.
    /// Powder alerts never evaluate these.
    private var bundledForecastSlugs: Set<String> = []
    private var sampleObservationSlugs: Set<String> = []
    private var compareItemsAreSample = false
    private var dashboardIsSample = false
    private var accuracyIsSample = false
    private var liveVerificationIsSample = false
    /// Resorts whose last refresh failed because the API had no forecast, not because it was unreachable.
    private var modelsDownSlugs: Set<String> = []
    /// When the real forecast or dashboard held in memory was fetched.
    private var forecastFetchedAt: [String: Date] = [:]
    private var dashboardFetchedAt: Date?
    /// Count of live results applied, so a failure that started earlier can tell it has been superseded.
    private var liveForecastRevisions: [String: Int] = [:]
    private var liveDashboardRevision = 0
    /// Loads overlap (launch plus a resort tap), so `isLoading` clears only when the last one ends.
    private var activeLoads = 0 {
        didSet { isLoading = activeLoads > 0 }
    }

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

    /// The resort on screen when it has a catalog slug a Live Activity can follow.
    /// Unlike `selectedResort`, never substitutes another resort for a missing slug.
    public var followableResort: Resort? {
        guard activePointLocation == nil else { return nil }
        return resorts.first { $0.slug == selectedResortSlug }
    }

    /// Whether `forecasts[slug]` holds a real forecast, fetched or disk-cached, rather than the
    /// bundled preview or the synthetic climatology the API serves when its weather models are down.
    public func hasLiveForecast(for slug: String) -> Bool {
        guard let forecast = forecasts[slug], !bundledForecastSlugs.contains(slug) else { return false }
        return forecast.provenance.cacheStatus != .fallback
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
        return stationReadings(for: selectedResortSlug)
    }

    /// Recent station readings. Nil while there are none to show, including while only samples are held.
    public func stationReadings(for slug: String, now: Date = Date()) -> ObservationsResponse? {
        guard !hasSampleObservations(for: slug) else { return nil }
        return observations[slug]?.keepingRecentReadings(now: now)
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

    /// Nil when no forecast is held for `slug`.
    public func forecastSource(for slug: String) -> ForecastSource? {
        guard forecasts[slug] != nil else { return nil }
        if bundledForecastSlugs.contains(slug) { return .bundledPreview }
        if let cachedAt = forecastCachedAt[slug] { return .cached(cachedAt) }
        return forecasts[slug]?.provenance.cacheStatus == .stale ? .stale : .live
    }

    /// What to say about the forecast held for `slug`. Nil when there is none.
    public func forecastStatus(for slug: String, now: Date = Date()) -> ForecastStatus? {
        guard let forecast = forecasts[slug], let source = forecastSource(for: slug) else { return nil }
        return ForecastStatus(
            forecast: forecast,
            source: source,
            connection: ForecastStatus.Connection(
                isRefreshing: isLoading,
                isOffline: usingOfflineFallback,
                areModelsDown: modelsDownSlugs.contains(slug)
            ),
            now: now
        )
    }

    /// What to say about the forecast on screen, for a resort or a point on the map.
    public func currentForecastStatus(now: Date = Date()) -> ForecastStatus? {
        guard activePointLocation != nil else { return forecastStatus(for: selectedResortSlug, now: now) }
        guard let forecast = activePointForecast else { return nil }
        return ForecastStatus(
            forecast: forecast,
            source: forecast.provenance.cacheStatus == .stale ? .stale : .live,
            connection: ForecastStatus.Connection(isRefreshing: isLoading, isOffline: usingOfflineFallback),
            now: now
        )
    }

    /// Unexpired alerts for the place on screen.
    public func activeAlerts(now: Date = Date()) -> [WeatherAlert] {
        alerts.filter { alert in
            guard let expiresAt = CirqueTime.date(from: alert.expiresAt) else { return true }
            return expiresAt > now
        }
    }

    /// An all-clear only stands for an hour after the alert service was last checked.
    public func currentAlertsState(now: Date = Date()) -> AlertsState {
        if activePointLocation != nil { return .notOffered }
        if case .current(let checkedAt) = alertsState, now.timeIntervalSince(checkedAt) > 3600 {
            return .unavailable(lastCheckedAt: checkedAt)
        }
        return alertsState
    }

    /// True while `compareItems` are the bundled samples.
    public var isCompareSample: Bool { compareItemsAreSample && !compareItems.isEmpty }
    public var isAccuracySample: Bool { accuracyIsSample && accuracyScorecard != nil }
    public var isLiveVerificationSample: Bool { liveVerificationIsSample && liveVerificationSummary != nil }

    /// Resorts with no current forecast, so a ranking can list them instead of leaving them out.
    public var resortsWithoutForecast: [Resort] {
        let slugs = Set(compareUnavailableSlugs + (dashboard?.unavailableSlugs ?? []))
        let ranked = Set(compareItems.map(\.slug)).union(dashboard?.leaders.map(\.slug) ?? [])
        return resorts.filter { slugs.contains($0.slug) && !ranked.contains($0.slug) }
    }

    /// True while `observations[slug]` is the bundled sample, not station data.
    public func hasSampleObservations(for slug: String) -> Bool {
        observations[slug] != nil && sampleObservationSlugs.contains(slug)
    }

    /// True while `dashboard` is built from the bundled sample compare items.
    public var isDashboardSample: Bool {
        dashboard != nil && dashboardIsSample
    }

    public static func formatCachedAge(since date: Date, now: Date = Date()) -> String {
        let elapsed = max(0, Int(exactly: now.timeIntervalSince(date).rounded(.down)) ?? 0)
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
        return "Offline · Sample data"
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
            .filter { hasLiveForecast(for: $0.key) }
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
        activeLoads += 1
        lastError = nil
        defer { activeLoads -= 1 }

        let client = apiClient
        let slug = selectedResortSlug
        let forecastRevision = liveForecastRevisions[slug, default: 0]
        let dashboardRevision = liveDashboardRevision
        await showSavedForecast(for: slug)
        await showSavedDashboard()

        // Kept to the end, so the error shown does not depend on which request failed first.
        var resortsError: Error?
        var compareError: Error?
        var forecastError: Error?
        var anyCoreSucceeded = false

        // Independent fetches run in a task group (not `async let`, whose stack-allocated
        // children abort on Swift 6.1: "freed pointer was not the last allocation").
        // Each answer is applied when it arrives, so one failed or slow request never holds up the others.
        await withTaskGroup(of: FetchOutcome.self) { group in
            group.addTask { .resorts(await Self.settle { try await client.fetchResorts() }) }
            group.addTask { .compare(await Self.settle { try await client.fetchCompareAnswer() }) }
            group.addTask { .accuracy(await Self.settle { try await client.fetchAccuracy() }) }
            group.addTask {
                .liveVerification(await Self.settle { try await client.fetchLiveVerificationSummary() })
            }
            group.addTask { .forecast(await Self.settle { try await client.fetchForecast(slug: slug) }) }
            group.addTask { .observations(await Self.settle { try await client.fetchObservations(slug: slug) }) }
            group.addTask { .alerts(await Self.settle { try await client.fetchAlerts(slug: slug) }) }
            group.addTask { .travel(await Self.fetchTravelCorridor(client: client, forResort: slug)) }
            group.addTask { .trackRecord(await Self.settle { try await client.fetchTrackRecord(slug: slug) }) }
            group.addTask {
                .dashboard(await Self.settle {
                    try await client.fetchDashboard(limit: DashboardRequest.leaderLimit)
                })
            }

            for await outcome in group {
                switch outcome {
                case .resorts(.success(let live)):
                    resorts = live
                    anyCoreSucceeded = true
                case .resorts(.failure(let error)):
                    resortsError = error
                    if resorts.isEmpty { seedBundledFixtures() }
                case .compare(.success(let live)):
                    compareItems = live.items
                    compareUnavailableSlugs = live.unavailableSlugs
                    compareItemsAreSample = false
                    anyCoreSucceeded = true
                case .compare(.failure(let error)):
                    compareError = error
                case .accuracy(let result):
                    if case .success(let live) = result {
                        accuracyScorecard = live
                        accuracyIsSample = false
                    }
                case .liveVerification(let result):
                    if case .success(let live) = result {
                        liveVerificationSummary = live
                        liveVerificationIsSample = false
                    }
                // Stored under the slug that was fetched: the selection can change while the load is in flight.
                case .forecast(.success(let live)):
                    anyCoreSucceeded = true
                    await applyLiveForecast(live, for: slug)
                case .forecast(.failure(let error)):
                    forecastError = error
                    // A cancelled load is not an outage: live results still apply, failures change nothing.
                    if !Task.isCancelled, !Self.isCancellation(error) {
                        await applyForecastFallback(for: slug, since: forecastRevision, error: error)
                    }
                case .observations(let result):
                    if case .success(let live) = result { applyLiveObservations(live, for: slug) }
                case .alerts(let result):
                    applyAlerts(result, for: slug)
                case .travel(let travel):
                    if let travel { travelCorridors[travel.corridorId] = travel.response }
                case .trackRecord(let result):
                    applyTrackRecord(result, for: slug)
                case .dashboard(.success(let live)):
                    anyCoreSucceeded = true
                    await applyLiveDashboard(live)
                case .dashboard(.failure):
                    break
                }
                if anyCoreSucceeded { usingOfflineFallback = false }
            }
        }

        guard !Task.isCancelled else { return }
        // After every answer is in, because without a saved copy it is built from the compare rows.
        await applyDashboardFallback(since: dashboardRevision)
        if !anyCoreSucceeded {
            usingOfflineFallback = true
            lastError = (resortsError ?? compareError ?? forecastError)?.localizedDescription
        }
    }

    public func selectResort(_ slug: String) async {
        activeLoads += 1
        defer { activeLoads -= 1 }
        activePointLocation = nil
        activePointForecast = nil
        selectedResortSlug = slug
        clearAlerts()
        await showSavedForecast(for: slug)
        // Another mountain can be chosen while the disk is read.
        guard selectedResortSlug == slug, activePointLocation == nil else { return }
        await refreshCurrentResort()
    }

    public func refreshCurrentResort() async {
        activeLoads += 1
        lastError = nil
        defer { activeLoads -= 1 }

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
                usingOfflineFallback = !Self.isUnavailable(error)
                lastError = error.localizedDescription
            }
            return
        }

        let slug = selectedResortSlug
        let forecastRevision = liveForecastRevisions[slug, default: 0]
        let client = apiClient
        var forecastArrived = false
        var waitingObservations: ObservationsResponse?

        await withTaskGroup(of: FetchOutcome.self) { group in
            group.addTask { .forecast(await Self.settle { try await client.fetchForecast(slug: slug) }) }
            group.addTask { .observations(await Self.settle { try await client.fetchObservations(slug: slug) }) }
            group.addTask { .alerts(await Self.settle { try await client.fetchAlerts(slug: slug) }) }
            group.addTask { .travel(await Self.fetchTravelCorridor(client: client, forResort: slug)) }
            group.addTask { .trackRecord(await Self.settle { try await client.fetchTrackRecord(slug: slug) }) }

            for await outcome in group {
                switch outcome {
                case .forecast(.success(let live)):
                    forecastArrived = true
                    // `usingOfflineFallback` and `lastError` are global, so a late answer for a resort
                    // that is no longer shown leaves them alone.
                    if isShowing(slug) { usingOfflineFallback = false }
                    await applyLiveForecast(live, for: slug)
                    if let waitingObservations { applyLiveObservations(waitingObservations, for: slug) }
                case .forecast(.failure(let error)):
                    // A cancelled refresh is not an outage: keep the current state.
                    if Task.isCancelled || Self.isCancellation(error) { continue }
                    // A newer overlapping refresh already delivered live data for this resort.
                    guard liveForecastRevisions[slug, default: 0] == forecastRevision else { continue }
                    if isShowing(slug) {
                        usingOfflineFallback = !Self.isUnavailable(error)
                        lastError = error.localizedDescription
                    }
                    await applyForecastFallback(for: slug, since: forecastRevision, error: error)
                case .observations(let result):
                    // A failed fetch keeps earlier station data. A live one waits for the forecast it sits beside.
                    guard case .success(let live) = result else { continue }
                    if forecastArrived {
                        applyLiveObservations(live, for: slug)
                    } else {
                        waitingObservations = live
                    }
                case .alerts(let result):
                    applyAlerts(result, for: slug)
                case .travel(let travel):
                    if Task.isCancelled { continue }
                    if let corridorId = TravelVisibility.corridorId(forResort: slug) {
                        travelCorridors[corridorId] = travel?.response
                    }
                case .trackRecord(let result):
                    applyTrackRecord(result, for: slug)
                default:
                    break
                }
            }
        }
    }

    /// Refetches one resort's forecast in the background. Selection, loading, error and offline
    /// state stay as they are, and a failure or synthetic fallback keeps the forecast already held.
    public func refreshForecast(for slug: String) async {
        guard let forecast = try? await apiClient.fetchForecast(slug: slug),
              forecast.provenance.cacheStatus != .fallback else { return }
        forecasts[slug] = forecast
        forecastCachedAt[slug] = nil
        bundledForecastSlugs.remove(slug)
        try? await diskCache.saveForecast(forecast, for: slug)
    }

    public func refreshDashboard() async {
        activeLoads += 1
        lastError = nil
        defer { activeLoads -= 1 }

        let dashboardRevision = liveDashboardRevision
        do {
            let liveDashboard = try await apiClient.fetchDashboard(limit: DashboardRequest.leaderLimit)
            self.usingOfflineFallback = false
            await applyLiveDashboard(liveDashboard)
        } catch {
            if Task.isCancelled || Self.isCancellation(error) { return }
            guard liveDashboardRevision == dashboardRevision else { return }
            self.usingOfflineFallback = !Self.isUnavailable(error)
            self.lastError = error.localizedDescription
            await applyDashboardFallback(since: dashboardRevision)
        }
    }

    // MARK: - Applying live and cached results

    private func isShowing(_ slug: String) -> Bool {
        slug == selectedResortSlug && activePointLocation == nil
    }

    private func clearAlerts() {
        alerts = []
        alertsState = .loading
    }

    /// `alerts` is global, so it only takes this resort's alerts while this resort is still shown.
    private func applyAlerts(_ result: Result<AlertsResponse, Error>, for slug: String) {
        guard isShowing(slug), !Task.isCancelled else { return }
        switch result {
        case .success(let answer):
            alerts = answer.alerts
            alertsState = answer.state(receivedAt: Date())
        case .failure(let error):
            if Self.isCancellation(error) { return }
            // Alerts already known stay up while the service cannot be checked.
            switch alertsState {
            case .current(let checkedAt): alertsState = .unavailable(lastCheckedAt: checkedAt)
            case .unavailable: break
            default: alertsState = .unavailable(lastCheckedAt: nil)
            }
        }
    }

    private func applyTrackRecord(_ result: Result<TrackRecordResponse, Error>, for slug: String) {
        switch result {
        case .success(let record):
            trackRecords[slug] = .loaded(record)
        case .failure(let error):
            if Task.isCancelled || Self.isCancellation(error) { return }
            if case .loaded = trackRecords[slug] { return }
            trackRecords[slug] = .unavailable
        }
    }

    /// Refetches only the track record, for its own Retry button.
    public func refreshTrackRecord(for slug: String) async {
        trackRecords[slug] = .loading
        let client = apiClient
        applyTrackRecord(await Self.settle { try await client.fetchTrackRecord(slug: slug) }, for: slug)
    }

    /// Shows the forecast saved on this device, with its age, while a newer one loads.
    private func showSavedForecast(for slug: String) async {
        guard !hasLiveForecast(for: slug), let saved = await diskCache.loadForecast(for: slug),
              // A live result can land while the disk is read.
              !hasLiveForecast(for: slug) else { return }
        applySavedForecast(saved, for: slug)
    }

    private func applySavedForecast(_ saved: CachedForecastEntry, for slug: String) {
        forecasts[slug] = saved.forecast
        forecastFetchedAt[slug] = saved.cachedAt
        forecastCachedAt[slug] = saved.cachedAt
        markForecastReal(slug)
    }

    private func showSavedDashboard() async {
        guard dashboard == nil || dashboardIsSample, let saved = await diskCache.loadDashboard(),
              dashboard == nil || dashboardIsSample else { return }
        applySavedDashboard(saved)
    }

    private func applySavedDashboard(_ saved: CachedDashboardEntry) {
        dashboard = saved.dashboard
        dashboardFetchedAt = saved.cachedAt
        dashboardCachedAt = saved.cachedAt
        dashboardIsSample = false
    }

    private func applyLiveForecast(_ forecast: ForecastResponse, for slug: String) async {
        let fetchedAt = Date()
        forecasts[slug] = forecast
        forecastFetchedAt[slug] = fetchedAt
        forecastCachedAt[slug] = nil
        modelsDownSlugs.remove(slug)
        liveForecastRevisions[slug, default: 0] += 1
        markForecastReal(slug)
        try? await diskCache.saveForecast(forecast, for: slug, cachedAt: fetchedAt)
    }

    /// Shows the newest real forecast after a failed fetch: the disk copy, or the one in memory if that is newer.
    private func applyForecastFallback(for slug: String, since revision: Int, error: Error) async {
        let cached = await diskCache.loadForecast(for: slug)
        // A live result can land while the disk is read.
        guard liveForecastRevisions[slug, default: 0] == revision else { return }
        if Self.isUnavailable(error) {
            modelsDownSlugs.insert(slug)
        } else {
            modelsDownSlugs.remove(slug)
        }
        if forecasts[slug] != nil, let fetchedAt = forecastFetchedAt[slug],
           Self.isMemoryNewer(fetchedAt: fetchedAt, than: cached?.cachedAt) {
            forecastCachedAt[slug] = fetchedAt
        } else if let cached {
            applySavedForecast(cached, for: slug)
        }
    }

    /// Sample stations go away with the sample forecast, so they never sit beside real numbers.
    private func markForecastReal(_ slug: String) {
        bundledForecastSlugs.remove(slug)
        if sampleObservationSlugs.remove(slug) != nil {
            observations[slug] = nil
        }
    }

    private func applyLiveObservations(_ response: ObservationsResponse, for slug: String) {
        observations[slug] = response
        sampleObservationSlugs.remove(slug)
    }

    private func applyLiveDashboard(_ live: DashboardResponse) async {
        let fetchedAt = Date()
        dashboard = live
        dashboardFetchedAt = fetchedAt
        dashboardCachedAt = nil
        dashboardIsSample = false
        liveDashboardRevision += 1
        try? await diskCache.saveDashboard(live, cachedAt: fetchedAt)
    }

    private func applyDashboardFallback(since revision: Int) async {
        let cached = await diskCache.loadDashboard()
        guard liveDashboardRevision == revision else { return }
        if dashboard != nil, let fetchedAt = dashboardFetchedAt,
           Self.isMemoryNewer(fetchedAt: fetchedAt, than: cached?.cachedAt) {
            dashboardCachedAt = fetchedAt
        } else if let cached {
            applySavedDashboard(cached)
        } else if dashboard == nil || dashboardIsSample {
            showDashboardFromCompareItems()
        }
    }

    private func showDashboardFromCompareItems() {
        guard !compareItems.isEmpty else { return }
        dashboard = CirqueFixtures.sampleDashboard(from: compareItems)
        dashboardFetchedAt = nil
        dashboardCachedAt = nil
        dashboardIsSample = compareItemsAreSample
    }

    /// Disk dates are whole seconds, so a sub-second lead is the same entry.
    /// A disk date in the future comes from a clock change and cannot be trusted over memory.
    private static func isMemoryNewer(fetchedAt: Date, than diskDate: Date?) -> Bool {
        guard let diskDate else { return true }
        return fetchedAt.timeIntervalSince(diskDate) >= 1 || diskDate > Date()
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
        activeLoads += 1
        lastError = nil
        defer { activeLoads -= 1 }

        do {
            let forecast = try await apiClient.fetchPointForecast(location: location)
            // A slower response for an earlier pick must not replace the location shown now.
            guard activePointLocation == location else { return }
            activePointForecast = forecast
            usingOfflineFallback = false
        } catch {
            guard activePointLocation == location else { return }
            if Task.isCancelled || Self.isCancellation(error) { return }
            usingOfflineFallback = !Self.isUnavailable(error)
            lastError = error.localizedDescription
        }
    }

    private struct TravelOutcome: Sendable {
        let corridorId: String
        let response: TravelCorridorResponse
    }

    private enum FetchOutcome: Sendable {
        case resorts(Result<[Resort], Error>)
        case compare(Result<CompareAnswer, Error>)
        case accuracy(Result<AccuracyScorecard, Error>)
        case liveVerification(Result<LiveVerificationSummary, Error>)
        case forecast(Result<ForecastResponse, Error>)
        case observations(Result<ObservationsResponse, Error>)
        case alerts(Result<AlertsResponse, Error>)
        case travel(TravelOutcome?)
        case trackRecord(Result<TrackRecordResponse, Error>)
        case dashboard(Result<DashboardResponse, Error>)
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

    /// True when the API answered but had no real data to give.
    private nonisolated static func isUnavailable(_ error: Error) -> Bool {
        if case CirqueAPIError.unavailable = error { return true }
        return false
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

    /// Fills only what is missing. It also runs after a failed load, when live data may already be held.
    private func seedBundledFixtures() {
        if resorts.isEmpty, let loadedResorts = try? CirqueFixtures.loadResorts() {
            self.resorts = loadedResorts
        }
        if let altaForecast = try? CirqueFixtures.loadAltaForecast() {
            if forecasts[altaForecast.resortSlug] == nil {
                self.forecasts[altaForecast.resortSlug] = altaForecast
                self.bundledForecastSlugs.insert(altaForecast.resortSlug)
            }
            if !resorts.isEmpty, compareItems.isEmpty {
                self.compareItems = CirqueFixtures.sampleCompareItems(resorts: resorts, altaForecast: altaForecast)
                self.compareItemsAreSample = true
            }
        }
        if dashboard == nil {
            showDashboardFromCompareItems()
        }
        if accuracyScorecard == nil, let scorecard = try? CirqueFixtures.loadAccuracyScorecard() {
            self.accuracyScorecard = scorecard
            self.accuracyIsSample = true
        }
        if liveVerificationSummary == nil, let liveSummary = try? CirqueFixtures.loadLiveVerificationSummary() {
            self.liveVerificationSummary = liveSummary
            self.liveVerificationIsSample = true
        }
        if observations["alta"] == nil, bundledForecastSlugs.contains("alta"),
           let alta = resorts.first(where: { $0.slug == "alta" }) {
            self.observations["alta"] = CirqueFixtures.sampleObservations(for: alta)
            self.sampleObservationSlugs.insert("alta")
        }
    }

    private func persistAlertRules() {
        if let data = try? JSONEncoder().encode(alertRules) {
            defaults.set(data, forKey: DefaultsKey.alertRules)
        }
    }
}
