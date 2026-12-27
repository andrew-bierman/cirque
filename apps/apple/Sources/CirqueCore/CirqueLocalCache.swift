import Foundation
import Sharing

/// Snapshot of compare rankings cached locally for instant stale-while-revalidate hydration.
public struct CachedCompareEntry: Codable, Sendable, Equatable {
    public let items: [CompareResortItem]
    public let unavailableSlugs: [String]
    public let cachedAt: Date

    public init(items: [CompareResortItem], unavailableSlugs: [String], cachedAt: Date) {
        self.items = items
        self.unavailableSlugs = unavailableSlugs
        self.cachedAt = cachedAt
    }
}

/// Snapshot of user preferences cached locally alongside forecast/location data.
public struct CachedPreferences: Codable, Sendable, Equatable {
    public var selectedResortSlug: String
    public var selectedBand: ElevationBandKey
    public var favoriteSlugs: [String]
    public var unitSystem: UnitSystem
    public var alertRules: [PowderAlertRule]

    public init(
        selectedResortSlug: String,
        selectedBand: ElevationBandKey,
        favoriteSlugs: [String],
        unitSystem: UnitSystem,
        alertRules: [PowderAlertRule]
    ) {
        self.selectedResortSlug = selectedResortSlug
        self.selectedBand = selectedBand
        self.favoriteSlugs = favoriteSlugs
        self.unitSystem = unitSystem
        self.alertRules = alertRules
    }
}

/// Single cohesive SWR cache payload stored via `pointfreeco/swift-sharing` `.fileStorage`.
public struct CirqueLocalSnapshot: Codable, Sendable, Equatable {
    public var resorts: [Resort]
    public var compare: CachedCompareEntry?
    public var dashboard: CachedDashboardEntry?
    public var forecasts: [String: CachedForecastEntry]
    public var preferences: CachedPreferences?

    public init(
        resorts: [Resort] = [],
        compare: CachedCompareEntry? = nil,
        dashboard: CachedDashboardEntry? = nil,
        forecasts: [String: CachedForecastEntry] = [:],
        preferences: CachedPreferences? = nil
    ) {
        self.resorts = resorts
        self.compare = compare
        self.dashboard = dashboard
        self.forecasts = forecasts
        self.preferences = preferences
    }
}

/// Synchronous local cache backed by `pointfreeco/swift-sharing` (`.fileStorage`),
/// enabling instant cold-launch and location-switch hydration with background network revalidation.
@MainActor
public final class CirqueLocalCache {
    @Shared public var snapshot: CirqueLocalSnapshot

    public init(fileURL: URL) {
        _snapshot = Shared(wrappedValue: CirqueLocalSnapshot(), .fileStorage(fileURL))
    }

    public func saveResorts(_ resorts: [Resort]) {
        $snapshot.withLock { $0.resorts = resorts }
    }

    public func saveCompare(_ items: [CompareResortItem], unavailableSlugs: [String], cachedAt: Date = Date()) {
        $snapshot.withLock {
            $0.compare = CachedCompareEntry(items: items, unavailableSlugs: unavailableSlugs, cachedAt: cachedAt)
        }
    }

    public func saveDashboard(_ dashboard: DashboardResponse, cachedAt: Date = Date()) {
        $snapshot.withLock {
            $0.dashboard = CachedDashboardEntry(dashboard: dashboard, cachedAt: cachedAt)
        }
    }

    public func saveForecast(_ forecast: ForecastResponse, for slug: String, cachedAt: Date = Date()) {
        guard forecast.provenance.cacheStatus != .fallback else { return }
        $snapshot.withLock {
            $0.forecasts[slug] = CachedForecastEntry(forecast: forecast, cachedAt: cachedAt)
        }
    }

    public func savePreferences(_ preferences: CachedPreferences) {
        $snapshot.withLock {
            $0.preferences = preferences
        }
    }
}
