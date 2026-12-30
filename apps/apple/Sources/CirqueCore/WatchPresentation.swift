import Foundation

/// Which resorts the watch dashboard lists, and in what order.
public struct WatchDashboardContent: Sendable, Equatable {
    public static let topSnowLimit = 5

    public let topSnow: [CompareResortItem]
    public let favorites: [Resort]
    public let others: [Resort]
    public let snow7dBySlug: [String: Double]

    public init(
        dashboard: DashboardResponse?,
        compareItems: [CompareResortItem],
        resorts: [Resort],
        favoriteSlugs: Set<String>
    ) {
        topSnow = Self.topSnow(dashboard: dashboard, compareItems: compareItems)

        var favs: [Resort] = []
        var rest: [Resort] = []
        favs.reserveCapacity(favoriteSlugs.count)
        rest.reserveCapacity(max(0, resorts.count - favoriteSlugs.count))
        for resort in resorts {
            if favoriteSlugs.contains(resort.slug) {
                favs.append(resort)
            } else {
                rest.append(resort)
            }
        }
        favorites = favs
        others = rest

        var totals: [String: Double] = Dictionary(minimumCapacity: compareItems.count)
        for item in compareItems {
            totals[item.slug] = item.snow7d.p50Cm
        }
        if let leaders = dashboard?.leaders {
            for leader in leaders {
                totals[leader.slug] = leader.snow7d.p50Cm
            }
        }
        snow7dBySlug = totals
    }

    public func snow7dCm(for slug: String) -> Double? {
        snow7dBySlug[slug]
    }

    public var isEmpty: Bool {
        topSnow.isEmpty && favorites.isEmpty && others.isEmpty
    }

    /// The dashboard's own leaders, in server order. `compareItems` arrives in catalog order and can
    /// be bundled sample rows, so it is ranked here and only used when there is no dashboard at all.
    private static func topSnow(
        dashboard: DashboardResponse?,
        compareItems: [CompareResortItem]
    ) -> [CompareResortItem] {
        if let dashboard {
            return Array(dashboard.leaders.prefix(topSnowLimit))
        }
        guard !compareItems.isEmpty else { return [] }
        var top: [CompareResortItem] = []
        top.reserveCapacity(min(compareItems.count, topSnowLimit))
        for candidate in compareItems {
            if top.count == topSnowLimit, !ranksBefore(candidate, top[topSnowLimit - 1]) {
                continue
            }
            var insertAt = top.count
            while insertAt > 0 && ranksBefore(candidate, top[insertAt - 1]) {
                insertAt -= 1
            }
            if top.count == topSnowLimit {
                top.removeLast()
            }
            top.insert(candidate, at: insertAt)
        }
        return top
    }

    private static func ranksBefore(_ lhs: CompareResortItem, _ rhs: CompareResortItem) -> Bool {
        if lhs.snow7d.p50Cm != rhs.snow7d.p50Cm {
            return lhs.snow7d.p50Cm > rhs.snow7d.p50Cm
        }
        if lhs.powderScore != rhs.powderScore {
            return lhs.powderScore > rhs.powderScore
        }
        return lhs.slug < rhs.slug
    }
}

/// Text that tells the wearer when the numbers on screen are not live.
@MainActor
public enum WatchDataStatus {
    /// Nil only for live data. Sample data is always labeled, including while a refresh runs.
    public static func label(
        for source: ForecastSource,
        isRefreshing: Bool,
        now: Date = Date()
    ) -> String? {
        switch source {
        case .live:
            return nil
        case .stale:
            return isRefreshing ? "Old forecast · Updating…" : ForecastStatus.modelsDownText
        case .cached(let date):
            let age = "Cached \(ResortStore.formatCachedAge(since: date, now: now))"
            return isRefreshing ? "\(age) · Updating…" : "Couldn't refresh · \(age)"
        case .bundledPreview:
            return isRefreshing ? "Sample data · Updating…" : "Sample data · Not a live forecast"
        }
    }

    /// Nil when there is no dashboard to describe.
    public static func dashboardSource(
        hasDashboard: Bool,
        isSample: Bool,
        cachedAt: Date?
    ) -> ForecastSource? {
        guard hasDashboard else { return nil }
        if isSample { return .bundledPreview }
        if let cachedAt { return .cached(cachedAt) }
        return .live
    }
}

/// Tracks the loads one detail screen started. `ResortStore.isLoading` is shared by every
/// refresh, so it cannot say whether this resort is the one loading.
public struct WatchDetailLoad: Sendable, Equatable {
    private var latestAttempt = 0
    private var loadingSlug: String?
    private var finishedSlug: String?

    public init() {}

    /// Returns the attempt to pass to `end`. A newer attempt supersedes any still in flight.
    public mutating func begin(_ slug: String) -> Int {
        latestAttempt += 1
        loadingSlug = slug
        finishedSlug = nil
        return latestAttempt
    }

    /// Superseded attempts are ignored. A cancelled attempt does not count as finished, so the
    /// screen never reports a failure for it.
    public mutating func end(_ attempt: Int, cancelled: Bool) {
        guard attempt == latestAttempt, let slug = loadingSlug else { return }
        loadingSlug = nil
        if !cancelled {
            finishedSlug = slug
        }
    }

    public func isRefreshing(_ slug: String) -> Bool {
        loadingSlug == slug
    }

    /// Without a forecast to show, false means "still loading" and true means "unavailable".
    public func hasFinished(_ slug: String) -> Bool {
        finishedSlug == slug
    }
}

/// Compact storm, wind-hold, storm waves, and active weather alert summary for Apple Watch detail views.
public struct WatchResortStormSummary: Sendable, Equatable {
    public let powderScoreText: String
    public let snowQualityText: String
    public let isPowderDayAlert: Bool
    public let windHoldRisk: WindHoldRisk
    public let activeAlerts: [WeatherAlert]
    public let stormWaves: [StormWave]
    public let modelAgreementPct: Int
    public let formattedHeadline: String
    public let formattedBestWindow: String?

    public init(
        forecast: ForecastResponse,
        band: ElevationBandKey,
        activeAlerts: [WeatherAlert],
        unitSystem: UnitSystem
    ) {
        let bandForecast = forecast.bands[band]
        powderScoreText = String(format: "%.1f / 10", bandForecast.powderScore)
        snowQualityText = bandForecast.snowQuality.displayName
        isPowderDayAlert = forecast.briefing.powderDayAlert
        windHoldRisk = forecast.briefing.windHoldRisk
        self.activeAlerts = activeAlerts
        stormWaves = StormWaveAnalyzer.detectWaves(in: bandForecast.hourly)
        modelAgreementPct = Int(forecast.briefing.modelAgreementPct.rounded())
        formattedHeadline = CirqueUnits.formatText(forecast.briefing.headline, unit: unitSystem)
        let window = CirqueUnits.formatText(forecast.briefing.bestWindow, unit: unitSystem)
            .trimmingCharacters(in: .whitespacesAndNewlines)
        formattedBestWindow = window.isEmpty ? nil : window
    }

    public var hasSevereAlert: Bool {
        activeAlerts.contains { $0.severity == .extreme || $0.severity == .severe }
    }
}
