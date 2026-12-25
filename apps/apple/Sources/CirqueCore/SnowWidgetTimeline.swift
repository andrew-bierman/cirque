import Foundation

/// What a snow widget or watch complication shows at one moment. Free of WidgetKit so it can be tested.
public struct SnowWidgetContent: Sendable, Equatable {
    public let resortName: String
    public let bandTitle: String
    public let snow24hCm: Double
    public let snow48hCm: Double
    /// Always within `0...10`.
    public let powderScore: Double
    public let snowQuality: String
    public let headline: String
    public let unitSystem: UnitSystem
    /// Whole hours since the forecast was fetched. `nil` when it is live.
    public let cachedAgeHours: Int?
    /// True when there is no usable forecast. The values are zeros and the view redacts them.
    public let isPlaceholder: Bool

    private init(
        resortName: String,
        bandTitle: String,
        snow24hCm: Double,
        snow48hCm: Double,
        powderScore: Double,
        snowQuality: String,
        headline: String,
        unitSystem: UnitSystem,
        cachedAgeHours: Int?,
        isPlaceholder: Bool
    ) {
        self.resortName = resortName
        self.bandTitle = bandTitle
        self.snow24hCm = snow24hCm
        self.snow48hCm = snow48hCm
        self.powderScore = powderScore
        self.snowQuality = snowQuality
        self.headline = headline
        self.unitSystem = unitSystem
        self.cachedAgeHours = cachedAgeHours
        self.isPlaceholder = isPlaceholder
    }

    /// Fails when a displayed number is not finite: showing it as 0 would read as a real "no snow" forecast.
    public init?(
        forecast: ForecastResponse,
        band: ElevationBandKey = .mid,
        unitSystem: UnitSystem = .imperial,
        cachedAgeHours: Int? = nil
    ) {
        let values = forecast.bands[band]
        let snow24h = values.snow24h.p50Cm
        let snow48h = values.snow48h.p50Cm
        let score = values.powderScore
        guard snow24h.isFinite, snow48h.isFinite, score.isFinite else { return nil }
        self.init(
            resortName: forecast.resortName,
            bandTitle: band.title,
            snow24hCm: snow24h > 0 ? snow24h : 0,
            snow48hCm: snow48h > 0 ? snow48h : 0,
            powderScore: score > 0 ? min(score, 10) : 0,
            snowQuality: values.snowQuality.displayName,
            headline: forecast.briefing.headline,
            unitSystem: unitSystem,
            cachedAgeHours: cachedAgeHours,
            isPlaceholder: false
        )
    }

    /// Holds no sample numbers, so nothing misleading shows even where redaction does not reach
    /// (gauge fill, VoiceOver).
    public static let placeholder = SnowWidgetContent(
        resortName: "Cirque",
        bandTitle: ElevationBandKey.mid.title,
        snow24hCm: 0,
        snow48hCm: 0,
        powderScore: 0,
        snowQuality: "Unavailable",
        headline: "Forecast unavailable",
        unitSystem: .imperial,
        cachedAgeHours: nil,
        isPlaceholder: true
    )

    /// Readable bundled sample. Only for the widget gallery, which previews the design.
    public static func gallerySample() -> SnowWidgetContent {
        (try? CirqueFixtures.loadAltaForecast()).flatMap { SnowWidgetContent(forecast: $0) } ?? .placeholder
    }

    /// "2h ago", or `nil` when live.
    public var compactAgeLabel: String? {
        cachedAgeHours.map { $0 < 1 ? "<1h ago" : "\($0)h ago" }
    }

    /// "Cached 2h ago", or `nil` when live.
    public var ageLabel: String? {
        compactAgeLabel.map { "Cached \($0)" }
    }

    /// One spoken sentence for every family. The circular gauge has no other usable description.
    public var accessibilitySummary: String {
        if isPlaceholder { return "Cirque snow forecast unavailable" }
        let unit = unitSystem == .imperial ? "inches" : "centimeters"
        func spoken(_ cm: Double) -> String {
            String(format: "%.1f %@", CirqueUnits.snowValue(cm, unit: unitSystem), unit)
        }
        var parts = [
            resortName,
            "\(bandTitle) elevation",
            "24 hour snowfall \(spoken(snow24hCm))",
            "48 hour snowfall \(spoken(snow48hCm))",
            String(format: "powder score %.1f out of 10", powderScore),
            snowQuality
        ]
        if let cachedAgeHours {
            switch cachedAgeHours {
            case ..<1: parts.append("cached less than 1 hour ago")
            case 1: parts.append("cached 1 hour ago")
            default: parts.append("cached \(cachedAgeHours) hours ago")
            }
        }
        return parts.joined(separator: ", ")
    }
}

public struct SnowWidgetTimelineEntry: Sendable, Equatable {
    public let date: Date
    public let content: SnowWidgetContent

    public init(date: Date, content: SnowWidgetContent) {
        self.date = date
        self.content = content
    }
}

public struct SnowWidgetTimeline: Sendable, Equatable {
    /// Ascending by date and never empty.
    public let entries: [SnowWidgetTimelineEntry]
    /// When WidgetKit should ask for a new timeline.
    public let refreshAfter: Date
}

/// Loads a forecast for the widget extension and plans what it shows until the next reload.
public struct SnowWidgetTimelineLoader: Sendable {
    /// Time between reloads after a live fetch.
    public static let refreshInterval: TimeInterval = 30 * 60
    /// Time until the next attempt after a failed fetch.
    public static let retryInterval: TimeInterval = 15 * 60
    /// Oldest forecast still shown. The numbers cover the 24h and 48h after the forecast was made, so at 6h a
    /// quarter of the 24h window has passed, and the global models have usually published a new run.
    public static let maxForecastAge: TimeInterval = 6 * 3600
    /// Allowed clock drift. A cache entry from further in the future has an unknown age and is not used.
    public static let clockTolerance: TimeInterval = 5 * 60

    private static let hour: TimeInterval = 3600

    private let client: CirqueAPIClient
    private let diskCache: ForecastDiskCache
    private let slug: String
    private let fetchDeadline: Duration
    private let now: @Sendable () -> Date

    /// - Parameter fetchDeadline: Total time for the live fetch. The client's 12s request timeout restarts
    ///   whenever data arrives, so alone it does not bound a slow response, and an extension stopped
    ///   mid-fetch delivers no timeline at all.
    public init(
        client: CirqueAPIClient = CirqueAPIClient(),
        diskCache: ForecastDiskCache = ForecastDiskCache(),
        slug: String = "alta",
        fetchDeadline: Duration = .seconds(10),
        now: @escaping @Sendable () -> Date = { Date() }
    ) {
        self.client = client
        self.diskCache = diskCache
        self.slug = slug
        self.fetchDeadline = fetchDeadline
        self.now = now
    }

    public func loadTimeline() async -> SnowWidgetTimeline {
        if let forecast = await fetchLiveForecast(), let live = SnowWidgetContent(forecast: forecast) {
            let fetchedAt = now()
            try? await diskCache.saveForecast(forecast, for: slug, cachedAt: fetchedAt)
            let first = SnowWidgetTimelineEntry(date: fetchedAt, content: live)
            return SnowWidgetTimeline(
                entries: [first] + Self.agingEntries(for: forecast, fetchedAt: fetchedAt, after: fetchedAt),
                refreshAfter: fetchedAt.addingTimeInterval(Self.refreshInterval)
            )
        }

        let current = now()
        let refreshAfter = current.addingTimeInterval(Self.retryInterval)
        guard let cached = await usableCachedForecast(at: current, maxAge: Self.maxForecastAge) else {
            return SnowWidgetTimeline(
                entries: [SnowWidgetTimelineEntry(date: current, content: .placeholder)],
                refreshAfter: refreshAfter
            )
        }
        let first = SnowWidgetTimelineEntry(date: current, content: cached.content)
        return SnowWidgetTimeline(
            entries: [first] + Self.agingEntries(
                for: cached.entry.forecast,
                fetchedAt: cached.entry.cachedAt,
                after: current
            ),
            refreshAfter: refreshAfter
        )
    }

    /// Current content for a snapshot outside the gallery. A recent cached forecast is used without the
    /// network, because the system expects snapshots quickly.
    public func loadSnapshot() async -> SnowWidgetTimelineEntry {
        let current = now()
        if let cached = await usableCachedForecast(at: current, maxAge: Self.refreshInterval) {
            return SnowWidgetTimelineEntry(date: current, content: cached.content)
        }
        let timeline = await loadTimeline()
        return timeline.entries.first ?? SnowWidgetTimelineEntry(date: current, content: .placeholder)
    }

    /// WidgetKit can run a reload hours late, and entry text is fixed once delivered. These entries keep the
    /// age label right each hour, then replace the forecast with the placeholder at `maxForecastAge`.
    private static func agingEntries(
        for forecast: ForecastResponse,
        fetchedAt: Date,
        after start: Date
    ) -> [SnowWidgetTimelineEntry] {
        let lastHour = Int(maxForecastAge / hour)
        return (1 ... lastHour).compactMap { age in
            let date = fetchedAt.addingTimeInterval(Double(age) * hour)
            guard date > start else { return nil }
            let content = age < lastHour
                ? SnowWidgetContent(forecast: forecast, cachedAgeHours: age) ?? .placeholder
                : .placeholder
            return SnowWidgetTimelineEntry(date: date, content: content)
        }
    }

    private func usableCachedForecast(
        at current: Date,
        maxAge: TimeInterval
    ) async -> (entry: CachedForecastEntry, content: SnowWidgetContent)? {
        guard let entry = await diskCache.loadForecast(for: slug) else { return nil }
        let age = current.timeIntervalSince(entry.cachedAt)
        guard age >= -Self.clockTolerance, age < maxAge else { return nil }
        let hours = max(0, Int(age / Self.hour))
        guard let content = SnowWidgetContent(forecast: entry.forecast, cachedAgeHours: hours) else { return nil }
        return (entry, content)
    }

    private func fetchLiveForecast() async -> ForecastResponse? {
        let client = client
        let slug = slug
        let deadline = fetchDeadline
        return await withTaskGroup(of: ForecastResponse?.self) { group in
            group.addTask { try? await client.fetchForecast(slug: slug) }
            group.addTask {
                try? await Task.sleep(for: deadline)
                return nil
            }
            let first: ForecastResponse? = await group.next() ?? nil
            group.cancelAll()
            return first
        }
    }
}
