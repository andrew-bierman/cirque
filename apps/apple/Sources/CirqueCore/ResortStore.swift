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
        let format: String
        switch decimals {
        case 0: format = "%.0f"
        case 1: format = "%.1f"
        case 2: format = "%.2f"
        default: format = "%.\(decimals)f"
        }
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

    private struct CompiledMetricRegex: @unchecked Sendable {
        let regex: NSRegularExpression?

        init(pattern: String) {
            self.regex = try? NSRegularExpression(pattern: pattern)
        }
    }

    private static let metricRangeRegex = CompiledMetricRegex(
        pattern: #"(?<![A-Za-z0-9.,–-])(\d[\d,]*(?:\.\d+)?)\s*([–-])\s*(\d[\d,]*(?:\.\d+)?)\s*(cm|m)(?![A-Za-z])"#
    )
    private static let metricSingleRegex = CompiledMetricRegex(
        pattern: #"(?<![A-Za-z0-9.,–-])(\d[\d,]*(?:\.\d+)?)\s*(cm|m)(?![A-Za-z])"#
    )

    /// Converts the centimetres and metres in prose from the API, which writes metric only.
    public static func formatText(_ text: String, unit: UnitSystem) -> String {
        guard unit == .imperial, text.contains("m") else { return text }

        let withConvertedRanges = replacingMetricMatches(
            in: text,
            compiled: metricRangeRegex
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
            compiled: metricSingleRegex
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
        compiled: CompiledMetricRegex,
        transform: (String, NSTextCheckingResult) -> String?
    ) -> String {
        guard let regex = compiled.regex else { return text }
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

@MainActor
@Observable
public final class ResortStore {
    private enum DefaultsKey {
        static let selectedResort = "cirque.selectedResortSlug"
        static let selectedBand = "cirque.selectedBand"
        static let favorites = "cirque.favoriteSlugs"
        static let unitSystem = "cirque.unitSystem"
        static let alertRules = "cirque.alertRules"
        static let alertNotificationHistory = "cirque.alertNotificationHistory"

        static let allSynced: [String] = [
            selectedResort,
            selectedBand,
            favorites,
            unitSystem,
            alertRules
        ]

        static func timestampKey(for key: String) -> String {
            "\(key).updatedAt"
        }
    }

    /// Matches web and Android, which request the full leaderboard instead of the API default of 20.
    enum DashboardRequest {
        static let leaderLimit = 100
    }

    private static let alertRulesEncoder = JSONEncoder()
    private static let alertRulesDecoder = JSONDecoder()

    public var resorts: [Resort] = [] {
        didSet { rebuildResortIndex() }
    }
    @ObservationIgnored private var resortsBySlug: [String: Resort] = [:]
    public var selectedResortSlug: String {
        didSet {
            persistLocalAndCloud(selectedResortSlug, forKey: DefaultsKey.selectedResort)
            if selectedResortSlug != oldValue {
                hydrateResortFromCache(selectedResortSlug)
            }
        }
    }
    public var selectedBand: ElevationBandKey {
        didSet {
            persistLocalAndCloud(selectedBand.rawValue, forKey: DefaultsKey.selectedBand)
        }
    }
    public var favoriteSlugs: Set<String> {
        didSet {
            let sorted = Array(favoriteSlugs).sorted()
            persistLocalAndCloud(sorted, forKey: DefaultsKey.favorites)
        }
    }
    public var unitSystem: UnitSystem {
        didSet {
            persistLocalAndCloud(unitSystem.rawValue, forKey: DefaultsKey.unitSystem)
        }
    }
    public var alertRules: [PowderAlertRule] {
        didSet { persistAlertRules() }
    }
    public var notificationAuthorizationState: NotificationAuthorizationState = .unknown

    public var forecasts: [String: ForecastResponse] = [:]
    public var observations: [String: ObservationsResponse] = [:]
    public var travelCorridors: [String: TravelCorridorResponse] = [:]
    var failedTravelCorridors: Set<String> = []
    public var compareItems: [CompareResortItem] = []
    public var dashboard: DashboardResponse?
    public var accuracyScorecard: AccuracyScorecard?
    public var liveVerificationSummary: LiveVerificationSummary?
    /// Alerts for the place on screen, as last received. Show `activeAlerts`, which drops expired ones.
    public var alerts: [WeatherAlert] = []
    var alertsState: AlertsState = .loading
    public internal(set) var trackRecords: [String: TrackRecordState] = [:]
    /// Resorts the last rankings answer left out because they have no current forecast.
    var compareUnavailableSlugs: [String] = []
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
    var activePointForecast: ForecastResponse?
    /// Slugs whose `forecasts` entry is the bundled preview fixture, not live or disk-cached data.
    /// Powder alerts never evaluate these.
    var bundledForecastSlugs: Set<String> = []
    var sampleObservationSlugs: Set<String> = []
    var compareItemsAreSample = false
    var dashboardIsSample = false
    var accuracyIsSample = false
    var liveVerificationIsSample = false
    /// Resorts whose last refresh failed because the API had no forecast, not because it was unreachable.
    var modelsDownSlugs: Set<String> = []
    /// When the real forecast or dashboard held in memory was fetched.
    var forecastFetchedAt: [String: Date] = [:]
    var dashboardFetchedAt: Date?
    /// Count of live results applied, so a failure that started earlier can tell it has been superseded.
    var liveForecastRevisions: [String: Int] = [:]
    var liveDashboardRevision = 0
    /// Forecast requests in flight per resort. `isLoading` also covers slower optional requests.
    var forecastLoads: [String: Int] = [:]
    /// Loads overlap (launch plus a resort tap), so `isLoading` clears only when the last one ends.
    var activeLoads = 0 {
        didSet { isLoading = activeLoads > 0 }
    }
    var activeSearches = 0 {
        didSet { isSearching = activeSearches > 0 }
    }

    let apiClient: CirqueAPIClient
    private let defaults: UserDefaults
    let diskCache: ForecastDiskCache
    let localCache: any LocalCache
    private let cloudStore: (any CloudKeyValueStoring)?
    private let now: () -> Date
    private var isApplyingCloudSync = false

    public init(
        apiClient: CirqueAPIClient = CirqueAPIClient(),
        defaults: UserDefaults = .standard,
        diskCache: ForecastDiskCache = ForecastDiskCache(),
        localCache: (any LocalCache)? = nil,
        cloudStore: (any CloudKeyValueStoring)? = nil,
        now: @escaping () -> Date = Date.init
    ) {
        self.apiClient = apiClient
        self.defaults = defaults
        self.diskCache = diskCache
        self.localCache = localCache ?? SharingLocalCache(
            directory: SharingLocalCache.defaultDirectory(root: diskCache.directoryURL, baseURL: apiClient.baseURL)
        )
        let resolvedCloudStore = cloudStore ?? (defaults === UserDefaults.standard ? UbiquitousKeyValueStoreBridge.shared : nil)
        self.cloudStore = resolvedCloudStore
        self.now = now
        _ = resolvedCloudStore?.synchronize()

        self.selectedResortSlug = defaults.string(forKey: DefaultsKey.selectedResort)
            ?? resolvedCloudStore?.string(forKey: DefaultsKey.selectedResort)
            ?? "alta"
        if let rawBand = defaults.string(forKey: DefaultsKey.selectedBand)
            ?? resolvedCloudStore?.string(forKey: DefaultsKey.selectedBand),
           let band = ElevationBandKey(rawValue: rawBand) {
            self.selectedBand = band
        } else {
            self.selectedBand = .mid
        }

        let savedFavs = defaults.stringArray(forKey: DefaultsKey.favorites)
            ?? (resolvedCloudStore?.array(forKey: DefaultsKey.favorites) as? [String])
            ?? []
        self.favoriteSlugs = Set(savedFavs)

        if let rawUnit = defaults.string(forKey: DefaultsKey.unitSystem)
            ?? resolvedCloudStore?.string(forKey: DefaultsKey.unitSystem),
           let unit = UnitSystem(rawValue: rawUnit) {
            self.unitSystem = unit
        } else {
            self.unitSystem = .imperial
        }

        if let data = defaults.data(forKey: DefaultsKey.alertRules)
            ?? resolvedCloudStore?.data(forKey: DefaultsKey.alertRules),
           let decoded = try? Self.alertRulesDecoder.decode([PowderAlertRule].self, from: data) {
            // A stored empty list is the user's choice (every rule deleted), not a missing value.
            self.alertRules = decoded
        } else {
            self.alertRules = [
                PowderAlertRule(resortSlug: "alta", preferredBand: .mid, minSnow24hCm: 15.0, minPowderScore: 8.0, isEnabled: true),
                PowderAlertRule(resortSlug: nil, preferredBand: .summit, minSnow24hCm: 20.0, minPowderScore: 8.5, isEnabled: true)
            ]
        }

        reconcileCloudOnLaunch()
        resolvedCloudStore?.startObservingExternalChanges { [weak self] keys in
            self?.applyCloudChanges(keys: keys)
        }
        hydrateLaunchFromCache()
        seedBundledFixtures()
    }

    private func rebuildResortIndex() {
        var index: [String: Resort] = [:]
        index.reserveCapacity(resorts.count)
        for resort in resorts where index[resort.slug] == nil {
            index[resort.slug] = resort
        }
        resortsBySlug = index
    }

    /// O(1) catalog lookup by slug while registering an `@Observable` dependency on `resorts`.
    public func resort(for slug: String) -> Resort? {
        guard !resorts.isEmpty else { return nil }
        return resortsBySlug[slug]
    }

    public var selectedResort: Resort? {
        resort(for: selectedResortSlug) ?? resorts.first
    }

    /// The resort on screen when it has a catalog slug a Live Activity can follow.
    /// Unlike `selectedResort`, never substitutes another resort for a missing slug.
    public var followableResort: Resort? {
        guard activePointLocation == nil else { return nil }
        return resort(for: selectedResortSlug)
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

    /// True when the road to the mountain on screen has an official feed that could not be read.
    public var hasTravelCheckFailed: Bool {
        guard activePointLocation == nil,
              let corridorId = TravelVisibility.corridorId(forResort: selectedResortSlug) else { return false }
        return failedTravelCorridors.contains(corridorId)
    }

    /// Nil when no forecast is held for `slug`.
    public func forecastSource(for slug: String) -> ForecastSource? {
        guard forecasts[slug] != nil else { return nil }
        if bundledForecastSlugs.contains(slug) { return .bundledPreview }
        if let cachedAt = forecastCachedAt[slug] { return .cached(cachedAt) }
        return forecasts[slug]?.provenance.cacheStatus == .stale ? .stale : .live
    }

    /// "5 h old", or nil when the forecast held for `slug` is current or there is none.
    public func oldForecastText(for slug: String, now: Date = Date()) -> String? {
        guard let forecast = forecasts[slug], let source = forecastSource(for: slug), source != .bundledPreview else {
            return nil
        }
        return RankingStatus.oldText(
            madeAt: forecast.provenance.generatedDate, isStale: source == .stale, now: now
        )
    }

    /// True while a newer forecast for `slug` is on its way.
    public func isRefreshingForecast(for slug: String) -> Bool {
        forecastLoads[slug, default: 0] > 0
    }

    /// The same for the place on screen, a resort or a point on the map.
    public var isRefreshingCurrentForecast: Bool {
        activePointLocation == nil ? isRefreshingForecast(for: selectedResortSlug) : isLoading
    }

    /// What to say about the forecast held for `slug`. Nil when there is none.
    public func forecastStatus(for slug: String, now: Date = Date()) -> ForecastStatus? {
        guard let forecast = forecasts[slug], let source = forecastSource(for: slug) else { return nil }
        return ForecastStatus(
            forecast: forecast,
            source: source,
            connection: ForecastStatus.Connection(
                isRefreshing: isRefreshingForecast(for: slug),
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

    /// Resorts the dashboard has no current forecast for, so it can list them instead of leaving them out.
    public var dashboardResortsWithoutForecast: [Resort] {
        resorts(in: dashboard?.unavailableSlugs ?? [], missingFrom: dashboard?.leaders ?? [])
    }

    /// The same for the rows behind Compare and the map, which can be from another time than the dashboard.
    public var compareResortsWithoutForecast: [Resort] {
        resorts(in: compareUnavailableSlugs, missingFrom: compareItems)
    }

    private func resorts(in slugs: [String], missingFrom rows: [CompareResortItem]) -> [Resort] {
        guard !slugs.isEmpty else { return [] }
        var missing = Set(slugs)
        for row in rows {
            missing.remove(row.slug)
            if missing.isEmpty { return [] }
        }
        return resorts.filter { missing.contains($0.slug) }
    }

    /// True while `observations[slug]` is the bundled sample, not station data.
    public func hasSampleObservations(for slug: String) -> Bool {
        observations[slug] != nil && sampleObservationSlugs.contains(slug)
    }

    /// True while `dashboard` is built from the bundled sample compare items.
    public var isDashboardSample: Bool {
        dashboard != nil && dashboardIsSample
    }

    /// "2 h ago", in the same words as the time a forecast was made.
    public static func formatCachedAge(since date: Date, now: Date = Date()) -> String {
        "\(CirqueTime.duration(since: date, now: now)) ago"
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

    private static func resortMatchesQuery(_ resort: Resort, query: String) -> Bool {
        resort.name.localizedCaseInsensitiveContains(query)
            || resort.region.localizedCaseInsensitiveContains(query)
            || resort.country.localizedCaseInsensitiveContains(query)
    }

    public var filteredResorts: [Resort] {
        let trimmed = searchQuery.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return resorts }
        return resorts.filter { Self.resortMatchesQuery($0, query: trimmed) }
    }

    public var alertMatches: [PowderAlertMatch] {
        guard alertRules.contains(where: \.isEnabled), !forecasts.isEmpty else { return [] }
        var activePairs: [(slug: String, forecast: ForecastResponse)] = []
        activePairs.reserveCapacity(forecasts.count)
        for (slug, forecast) in forecasts
        where !bundledForecastSlugs.contains(slug) && forecast.provenance.cacheStatus != .fallback {
            activePairs.append((slug, forecast))
        }
        guard !activePairs.isEmpty else { return [] }
        if activePairs.count > 1 {
            activePairs.sort { $0.slug < $1.slug }
        }
        return PowderAlertEngine.evaluate(
            forecasts: activePairs.map(\.forecast),
            rules: alertRules
        )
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

    public func updateAlertRule(_ updated: PowderAlertRule) {
        guard let index = alertRules.firstIndex(where: { $0.id == updated.id }) else { return }
        alertRules[index] = updated
    }

    /// Counts currently loaded live forecasts that satisfy a candidate rule (for editor previews).
    public func matchingForecastCount(for rule: PowderAlertRule) -> Int {
        guard !forecasts.isEmpty else { return 0 }
        var candidate = rule
        candidate.isEnabled = true
        let targetSlug = candidate.resortSlug
        var count = 0
        for (slug, forecast) in forecasts
        where !bundledForecastSlugs.contains(slug) && forecast.provenance.cacheStatus != .fallback {
            if let targetSlug, forecast.resortSlug != targetSlug { continue }
            if PowderAlertEngine.matches(forecast: forecast, rule: candidate) != nil {
                count += 1
            }
        }
        return count
    }

    public func toggleAlertRule(_ id: UUID) {
        guard let index = alertRules.firstIndex(where: { $0.id == id }) else { return }
        alertRules[index].isEnabled.toggle()
    }

    public func removeAlertRule(_ id: UUID) {
        alertRules.removeAll { $0.id == id }
    }

    /// Curated catalog rows for the current query. Empty when the query is blank.
    /// Shown immediately so suggestions do not wait on the network.
    public func catalogSearchResults(limit: Int = 8) -> [SearchLocationResult] {
        let trimmed = searchQuery.trimmingCharacters(in: .whitespacesAndNewlines)
        return catalogSearchResults(matching: trimmed, limit: limit)
    }

    private func catalogSearchResults(matching trimmed: String, limit: Int) -> [SearchLocationResult] {
        guard limit > 0, !trimmed.isEmpty else { return [] }
        var matches: [SearchLocationResult] = []
        matches.reserveCapacity(min(limit, resorts.count))
        for resort in resorts where Self.resortMatchesQuery(resort, query: trimmed) {
            matches.append(Self.catalogSearchResult(for: resort))
            if matches.count == limit { break }
        }
        return matches
    }

    /// Catalog matches first, then remote rows from the current query only.
    /// A new query shows the catalog alone until its own request returns.
    public var suggestedSearchResults: [SearchLocationResult] {
        let trimmed = searchQuery.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return [] }
        let catalog = catalogSearchResults(matching: trimmed, limit: 8)
        guard !searchResults.isEmpty, searchResultsQuery == trimmed else { return catalog }
        var seen = Set<String>(minimumCapacity: catalog.count + searchResults.count)
        for item in catalog { seen.insert(item.id) }
        var merged = catalog
        merged.reserveCapacity(catalog.count + searchResults.count)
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

        activeSearches += 1
        defer { activeSearches = max(0, activeSearches - 1) }

        do {
            let results = try await apiClient.searchLocations(query: trimmed)
            guard !Task.isCancelled, searchQuery.trimmingCharacters(in: .whitespacesAndNewlines) == trimmed else {
                return
            }
            searchResults = results
            searchResultsQuery = trimmed
        } catch {
            guard !Task.isCancelled, !Self.isCancellation(error),
                  searchQuery.trimmingCharacters(in: .whitespacesAndNewlines) == trimmed else {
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

    /// `UNUserNotificationCenter.current()` asserts inside non-bundled processes such as `swift test`.
    private static var supportsUserNotificationCenter: Bool {
        #if canImport(UserNotifications) && !os(tvOS)
        let ext = Bundle.main.bundleURL.pathExtension
        return ext == "app" || ext == "appex"
        #else
        return false
        #endif
    }

    public func refreshNotificationAuthorizationState() async {
        #if canImport(UserNotifications) && !os(tvOS)
        guard Self.supportsUserNotificationCenter else {
            notificationAuthorizationState = .notDetermined
            return
        }
        notificationAuthorizationState = await Self.fetchNotificationAuthorizationState()
        #else
        notificationAuthorizationState = .denied
        #endif
    }

    public func requestNotificationAuthorization() async -> Bool {
        #if canImport(UserNotifications) && !os(tvOS)
        guard Self.supportsUserNotificationCenter else {
            notificationAuthorizationState = .denied
            return false
        }
        let granted = await Self.requestSystemNotificationAuthorization()
        await refreshNotificationAuthorizationState()
        if granted {
            await deliverPendingAlertNotifications()
        }
        return granted
        #else
        notificationAuthorizationState = .denied
        return false
        #endif
    }

    /// Schedules deduplicated, cooldown-throttled local notifications for currently triggered rules.
    public func deliverPendingAlertNotifications(now date: Date? = nil) async {
        #if canImport(UserNotifications) && !os(tvOS)
        guard Self.supportsUserNotificationCenter, !alertRules.isEmpty else { return }
        let matches = alertMatches
        guard !matches.isEmpty else { return }
        let currentNow = date ?? now()
        let history = loadAlertNotificationHistory()
        let plans = PowderAlertNotificationPlanner.plan(
            matches: matches,
            unit: unitSystem,
            lastNotifiedAt: history,
            now: currentNow
        )
        guard !plans.isEmpty else { return }
        let delivered = await Self.postLocalNotifications(plans)
        guard !delivered.isEmpty else { return }
        let updated = PowderAlertNotificationPlanner.recordingDeliveries(
            delivered,
            into: history,
            now: currentNow
        )
        saveAlertNotificationHistory(updated)
        #endif
    }

    #if canImport(UserNotifications) && !os(tvOS)
    private nonisolated static func fetchNotificationAuthorizationState() async -> NotificationAuthorizationState {
        let settings = await UNUserNotificationCenter.current().notificationSettings()
        switch settings.authorizationStatus {
        case .authorized, .provisional:
            return .authorized
        case .denied:
            return .denied
        case .notDetermined:
            return .notDetermined
        default:
            return .unknown
        }
    }

    private nonisolated static func requestSystemNotificationAuthorization() async -> Bool {
        do {
            return try await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge])
        } catch {
            return false
        }
    }

    private nonisolated static func postLocalNotifications(_ plans: [PowderAlertNotificationPlan]) async -> [String] {
        let center = UNUserNotificationCenter.current()
        let settings = await center.notificationSettings()
        guard settings.authorizationStatus == .authorized
                || settings.authorizationStatus == .provisional else {
            return []
        }
        var deliveredKeys: [String] = []
        for plan in plans {
            let content = UNMutableNotificationContent()
            content.title = plan.title
            content.subtitle = plan.subtitle
            content.body = plan.body
            content.sound = .default
            content.userInfo = [
                "resortSlug": plan.resortSlug,
                "band": plan.band.rawValue,
                "deepLink": plan.deepLinkURLString
            ]
            let request = UNNotificationRequest(
                identifier: plan.identifier,
                content: content,
                trigger: nil
            )
            if (try? await center.add(request)) != nil {
                deliveredKeys.append(plan.cooldownKey)
            }
        }
        return deliveredKeys
    }

    private func loadAlertNotificationHistory() -> [String: Date] {
        guard let raw = defaults.dictionary(forKey: DefaultsKey.alertNotificationHistory) as? [String: Double] else {
            return [:]
        }
        return raw.mapValues { Date(timeIntervalSince1970: $0) }
    }

    private func saveAlertNotificationHistory(_ history: [String: Date]) {
        let encoded = history.mapValues { $0.timeIntervalSince1970 }
        defaults.set(encoded, forKey: DefaultsKey.alertNotificationHistory)
    }
    #endif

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
    func seedBundledFixtures() {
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
        if let data = try? Self.alertRulesEncoder.encode(alertRules) {
            persistLocalAndCloud(data, forKey: DefaultsKey.alertRules)
        }
    }

    private func persistLocalAndCloud(_ value: Any?, forKey key: String) {
        defaults.set(value, forKey: key)
        guard !isApplyingCloudSync else { return }
        let timestamp = now().timeIntervalSince1970
        defaults.set(timestamp, forKey: DefaultsKey.timestampKey(for: key))
        pushToCloud(value, timestamp: timestamp, forKey: key)
    }

    private func pushToCloud(_ value: Any?, timestamp: TimeInterval, forKey key: String) {
        guard !isApplyingCloudSync, let cloudStore else { return }
        cloudStore.set(value, forKey: key)
        cloudStore.set(timestamp, forKey: DefaultsKey.timestampKey(for: key))
        _ = cloudStore.synchronize()
    }

    private func reconcileCloudOnLaunch() {
        guard let cloudStore else { return }
        var keysToPull: [String] = []
        var pushedLocal = false

        for key in DefaultsKey.allSynced {
            let tsKey = DefaultsKey.timestampKey(for: key)
            let localTs = defaults.double(forKey: tsKey)
            let cloudTs = cloudStore.double(forKey: tsKey)
            let hasLocalValue = defaults.object(forKey: key) != nil

            if !hasLocalValue {
                if cloudTs > 0 || cloudHasValue(forKey: key) {
                    keysToPull.append(key)
                }
                continue
            }

            if cloudTs > localTs {
                keysToPull.append(key)
            } else if localTs > cloudTs, let localValue = defaults.object(forKey: key) {
                cloudStore.set(localValue, forKey: key)
                cloudStore.set(localTs, forKey: tsKey)
                pushedLocal = true
            }
        }

        if !keysToPull.isEmpty {
            applyCloudChanges(keys: keysToPull)
        }
        if pushedLocal {
            _ = cloudStore.synchronize()
        }
    }

    private func cloudHasValue(forKey key: String) -> Bool {
        guard let cloudStore else { return false }
        return cloudStore.string(forKey: key) != nil
            || cloudStore.array(forKey: key) != nil
            || cloudStore.data(forKey: key) != nil
    }

    private func shouldAdoptCloudChange(forKey key: String) -> (adopt: Bool, cloudTimestamp: TimeInterval) {
        guard let cloudStore else { return (false, 0) }
        let tsKey = DefaultsKey.timestampKey(for: key)
        let cloudTs = cloudStore.double(forKey: tsKey)
        let localTs = defaults.double(forKey: tsKey)
        if cloudTs > localTs {
            return (true, cloudTs)
        }
        if cloudTs == 0 && localTs == 0 {
            return (true, 0)
        }
        return (false, cloudTs)
    }

    func applyCloudChanges(keys: [String]) {
        guard let cloudStore else { return }
        let targetKeys = keys.isEmpty ? DefaultsKey.allSynced : keys

        isApplyingCloudSync = true
        defer { isApplyingCloudSync = false }

        for key in targetKeys {
            let (shouldAdopt, cloudTs) = shouldAdoptCloudChange(forKey: key)
            guard shouldAdopt else { continue }
            let tsKey = DefaultsKey.timestampKey(for: key)

            switch key {
            case DefaultsKey.selectedResort:
                if let slug = cloudStore.string(forKey: key), !slug.isEmpty {
                    if slug != selectedResortSlug {
                        selectedResortSlug = slug
                    }
                    defaults.set(slug, forKey: key)
                    if cloudTs > 0 { defaults.set(cloudTs, forKey: tsKey) }
                }
            case DefaultsKey.selectedBand:
                if let rawBand = cloudStore.string(forKey: key),
                   let band = ElevationBandKey(rawValue: rawBand) {
                    if band != selectedBand {
                        selectedBand = band
                    }
                    defaults.set(rawBand, forKey: key)
                    if cloudTs > 0 { defaults.set(cloudTs, forKey: tsKey) }
                }
            case DefaultsKey.favorites:
                if let favs = cloudStore.array(forKey: key) as? [String] {
                    let next = Set(favs)
                    if next != favoriteSlugs {
                        favoriteSlugs = next
                    }
                    defaults.set(Array(next).sorted(), forKey: key)
                    if cloudTs > 0 { defaults.set(cloudTs, forKey: tsKey) }
                }
            case DefaultsKey.unitSystem:
                if let rawUnit = cloudStore.string(forKey: key),
                   let unit = UnitSystem(rawValue: rawUnit) {
                    if unit != unitSystem {
                        unitSystem = unit
                    }
                    defaults.set(rawUnit, forKey: key)
                    if cloudTs > 0 { defaults.set(cloudTs, forKey: tsKey) }
                }
            case DefaultsKey.alertRules:
                if let data = cloudStore.data(forKey: key),
                   let decoded = try? Self.alertRulesDecoder.decode([PowderAlertRule].self, from: data) {
                    if decoded != alertRules {
                        alertRules = decoded
                    }
                    defaults.set(data, forKey: key)
                    if cloudTs > 0 { defaults.set(cloudTs, forKey: tsKey) }
                }
            default:
                break
            }
        }
    }

    /// Synchronously hydrates saved locations, forecasts, alerts, and dashboard state on init
    /// so cold launch renders cached data immediately without a blank or sample flash.
    private func hydrateLaunchFromCache() {
        if let cachedResorts = localCache.load([Resort].self, for: .resorts), !cachedResorts.isEmpty {
            resorts = cachedResorts
        }
        if let cachedCompare = localCache.load(CompareAnswer.self, for: .compare) {
            compareItems = cachedCompare.items
            compareUnavailableSlugs = cachedCompare.unavailableSlugs
            compareItemsAreSample = false
        }
        if let cachedDashboard = localCache.loadEntry(DashboardResponse.self, for: .dashboard) {
            applySavedDashboard(
                CachedDashboardEntry(dashboard: cachedDashboard.value, cachedAt: cachedDashboard.savedAt)
            )
        }
        if let cachedAccuracy = localCache.load(AccuracyScorecard.self, for: .accuracy) {
            accuracyScorecard = cachedAccuracy
            accuracyIsSample = false
        }
        if let cachedLiveVerification = localCache.load(LiveVerificationSummary.self, for: .liveVerification) {
            liveVerificationSummary = cachedLiveVerification
            liveVerificationIsSample = false
        }
        hydrateResortFromCache(selectedResortSlug)
    }

    /// Synchronously hydrates per-resort forecast, alerts, observations, travel, and track record
    /// on cold launch and location switch while background refresh revalidates.
    func hydrateResortFromCache(_ slug: String) {
        if !hasLiveForecast(for: slug),
           let cachedForecast = localCache.loadEntry(ForecastResponse.self, for: .forecast(slug: slug)) {
            applySavedForecast(
                CachedForecastEntry(forecast: cachedForecast.value, cachedAt: cachedForecast.savedAt),
                for: slug
            )
        }

        if activePointLocation == nil {
            if let cachedAlerts = localCache.load(CachedAlerts.self, for: .alerts(slug: slug)) {
                alerts = cachedAlerts.alerts
                alertsState = cachedAlerts.alertsState()
            } else {
                clearAlerts()
            }
        }

        if observations[slug] == nil || sampleObservationSlugs.contains(slug),
           let cachedObservations = localCache.load(ObservationsResponse.self, for: .observations(slug: slug)) {
            observations[slug] = cachedObservations
            sampleObservationSlugs.remove(slug)
        }

        if let corridorId = TravelVisibility.corridorId(forResort: slug),
           travelCorridors[corridorId] == nil,
           let cachedTravel = localCache.load(TravelCorridorResponse.self, for: .travelCorridor(id: corridorId)) {
            travelCorridors[corridorId] = cachedTravel
        }

        if case .loaded = trackRecords[slug] {
            return
        }
        if let cachedTrackRecord = localCache.load(TrackRecordResponse.self, for: .trackRecord(slug: slug)) {
            trackRecords[slug] = .loaded(cachedTrackRecord)
        }
    }
}
