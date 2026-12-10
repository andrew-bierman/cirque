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
    public var compareItems: [CompareResortItem] = []
    public var accuracyScorecard: AccuracyScorecard?
    public var alerts: [WeatherAlert] = []

    public var isLoading: Bool = false
    public var isSearching: Bool = false
    public var lastError: String?
    public var usingOfflineFallback: Bool = false
    public var searchQuery: String = ""
    public var searchResults: [SearchLocationResult] = []
    public var activePointLocation: SearchLocationResult?
    private var activePointForecast: ForecastResponse?

    private let apiClient: CirqueAPIClient
    private let defaults: UserDefaults

    public init(
        apiClient: CirqueAPIClient = CirqueAPIClient(),
        defaults: UserDefaults = .standard
    ) {
        self.apiClient = apiClient
        self.defaults = defaults

        self.selectedResortSlug = defaults.string(forKey: DefaultsKey.selectedResort) ?? "alta"
        if let rawBand = defaults.string(forKey: DefaultsKey.selectedBand),
           let band = ElevationBandKey(rawValue: rawBand) {
            self.selectedBand = band
        } else {
            self.selectedBand = .mid
        }

        let savedFavs = defaults.stringArray(forKey: DefaultsKey.favorites) ?? ["alta", "snowbird"]
        self.favoriteSlugs = Set(savedFavs)

        if let rawUnit = defaults.string(forKey: DefaultsKey.unitSystem),
           let unit = UnitSystem(rawValue: rawUnit) {
            self.unitSystem = unit
        } else {
            self.unitSystem = .imperial
        }

        if let data = defaults.data(forKey: DefaultsKey.alertRules),
           let decoded = try? JSONDecoder().decode([PowderAlertRule].self, from: data),
           !decoded.isEmpty {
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
        let activeForecasts = Array(forecasts.values)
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

        do {
            async let fetchedResorts = apiClient.fetchResorts()
            async let fetchedCompare = apiClient.fetchCompare()
            async let fetchedAccuracy = apiClient.fetchAccuracy()
            async let fetchedForecast = apiClient.fetchForecast(slug: selectedResortSlug)
            async let fetchedObservations = apiClient.fetchObservations(slug: selectedResortSlug)
            async let fetchedAlerts = fetchAlertsSafely(slug: selectedResortSlug)

            let (liveResorts, liveCompare, liveAccuracy, liveForecast, liveObservations, liveAlerts) = try await (
                fetchedResorts,
                fetchedCompare,
                fetchedAccuracy,
                fetchedForecast,
                fetchedObservations,
                fetchedAlerts
            )
            self.resorts = liveResorts
            self.compareItems = liveCompare
            self.accuracyScorecard = liveAccuracy
            self.forecasts[selectedResortSlug] = liveForecast
            self.observations[selectedResortSlug] = liveObservations
            self.alerts = liveAlerts
            self.usingOfflineFallback = false
        } catch {
            self.usingOfflineFallback = true
            self.lastError = error.localizedDescription
            self.alerts = []
            if resorts.isEmpty {
                seedBundledFixtures()
            }
        }
    }

    public func selectResort(_ slug: String) async {
        activePointLocation = nil
        activePointForecast = nil
        selectedResortSlug = slug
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
                activePointForecast = forecast
                usingOfflineFallback = false
            } catch {
                usingOfflineFallback = true
                lastError = error.localizedDescription
            }
            return
        }

        let slug = selectedResortSlug
        do {
            async let forecastTask = apiClient.fetchForecast(slug: slug)
            async let obsTask = apiClient.fetchObservations(slug: slug)
            async let alertsTask = fetchAlertsSafely(slug: slug)
            let (liveForecast, liveObs, liveAlerts) = try await (forecastTask, obsTask, alertsTask)
            forecasts[slug] = liveForecast
            observations[slug] = liveObs
            alerts = liveAlerts
            usingOfflineFallback = false
        } catch {
            usingOfflineFallback = true
            lastError = error.localizedDescription
            alerts = []
            if observations[slug] == nil, let resort = resorts.first(where: { $0.slug == slug }) {
                observations[slug] = CirqueFixtures.sampleObservations(for: resort)
            }
        }
    }

    public func performSearch() async {
        let trimmed = searchQuery.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else {
            searchResults = []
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
        } catch {
            guard searchQuery.trimmingCharacters(in: .whitespacesAndNewlines) == trimmed else {
                return
            }
            searchResults = filteredResorts.map { resort in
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
        }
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
            activePointForecast = forecast
            usingOfflineFallback = false
        } catch {
            usingOfflineFallback = true
            lastError = error.localizedDescription
        }
    }

    private func fetchAlertsSafely(slug: String) async -> [WeatherAlert] {
        do {
            return try await apiClient.fetchAlerts(slug: slug).alerts
        } catch {
            return []
        }
    }

    public func requestNotificationAuthorization() async -> Bool {
        #if canImport(UserNotifications)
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
            if !resorts.isEmpty, compareItems.isEmpty {
                self.compareItems = CirqueFixtures.sampleCompareItems(resorts: resorts, altaForecast: altaForecast)
            }
        }
        if let scorecard = try? CirqueFixtures.loadAccuracyScorecard() {
            self.accuracyScorecard = scorecard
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
