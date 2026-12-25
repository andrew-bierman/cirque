import Foundation

/// What the tvOS dashboard shows: sections, ordering, provenance and spoken text, without SwiftUI.
///
/// `ResortStore` keeps bundled sample rows until a request replaces them, and a request can fail on
/// its own. This model tracks which rows are samples so they are never mixed with live ones.
public struct TVDashboardModel: Sendable {
    public static let leaderCount = 12
    /// Live data older than this is refreshed when the app is active.
    public static let refreshInterval: TimeInterval = 30 * 60
    /// Cached or bundled data is retried sooner, but not on every activation.
    public static let retryInterval: TimeInterval = 60

    public struct Entry: Sendable, Equatable, Identifiable {
        public let slug: String
        public let name: String
        public let region: String
        public let country: String
        public let summitElevationM: Double?
        public let forecast: CompareResortItem?

        public var id: String { slug }
    }

    public struct RegionSection: Sendable, Equatable, Identifiable {
        public let region: String
        public let country: String
        public let entries: [Entry]

        public var id: String { "\(country)|\(region)" }
    }

    public enum Source: Sendable, Equatable {
        case live(generatedAt: Date?)
        case cached(at: Date)
        case bundled
        case none
    }

    public struct Status: Sendable, Equatable {
        public let text: String
        public let systemImage: String

        public init(text: String, systemImage: String) {
            self.text = text
            self.systemImage = systemImage
        }
    }

    public let favorites: [Entry]
    public let leaders: [Entry]
    public let regions: [RegionSection]
    /// Nil when the only summary available is a sample but the leaders are live.
    public let summary: DashboardResponse?
    public let source: Source

    private let catalog: [Entry]

    public var isEmpty: Bool { catalog.isEmpty && leaders.isEmpty && summary == nil }

    /// - Parameter bundledItems: sample rows, recognised by value because the store does not mark them.
    public init(
        resorts: [Resort],
        favoriteSlugs: Set<String>,
        dashboard: DashboardResponse?,
        dashboardCachedAt: Date?,
        compareItems: [CompareResortItem],
        bundledItems: Set<CompareResortItem> = Self.bundledCompareItems
    ) {
        let realDashboard = dashboard.flatMap { Self.isBundled($0) ? nil : $0 }
        let realCompare = compareItems.filter { !bundledItems.contains($0) }

        let rows: [CompareResortItem]
        let rankedRows: [CompareResortItem]
        if let realDashboard {
            rows = realDashboard.leaders + realCompare
            rankedRows = realDashboard.leaders.isEmpty ? Self.ranked(realCompare) : realDashboard.leaders
            summary = realDashboard
            source = dashboardCachedAt.map { .cached(at: $0) }
                ?? .live(generatedAt: Self.date(fromTimestamp: realDashboard.generatedAt))
        } else if !realCompare.isEmpty {
            rows = realCompare
            rankedRows = Self.ranked(realCompare)
            summary = nil
            source = .live(generatedAt: nil)
        } else {
            let sampleLeaders = dashboard?.leaders ?? []
            rows = sampleLeaders + compareItems
            rankedRows = sampleLeaders.isEmpty ? Self.ranked(compareItems) : sampleLeaders
            summary = dashboard
            source = rows.isEmpty && dashboard == nil ? .none : .bundled
        }

        let rowsBySlug = Dictionary(rows.map { ($0.slug, $0) }, uniquingKeysWith: { first, _ in first })
        let resortsBySlug = Dictionary(resorts.map { ($0.slug, $0) }, uniquingKeysWith: { first, _ in first })

        func entry(_ slug: String) -> Entry? {
            let row = rowsBySlug[slug]
            if let resort = resortsBySlug[slug] {
                return Entry(
                    slug: slug, name: resort.name, region: resort.region, country: resort.country,
                    summitElevationM: resort.bands.summit.elevationM, forecast: row
                )
            }
            // Not in the catalog: the forecast row still names it.
            return row.map {
                Entry(
                    slug: slug, name: $0.name, region: $0.region, country: $0.country,
                    summitElevationM: nil, forecast: $0
                )
            }
        }

        var seenLeaders = Set<String>()
        leaders = rankedRows
            .filter { seenLeaders.insert($0.slug).inserted }
            .prefix(Self.leaderCount)
            .compactMap { entry($0.slug) }
        favorites = favoriteSlugs.compactMap(entry).sorted(by: Self.byName)
        catalog = resortsBySlug.keys.compactMap(entry).sorted(by: Self.byName)
        regions = Dictionary(grouping: catalog) { [$0.region, $0.country] }
            .values
            .map { RegionSection(region: $0[0].region, country: $0[0].country, entries: $0) }
            .sorted {
                let order = $0.region.localizedStandardCompare($1.region)
                return order == .orderedSame ? $0.country < $1.country : order == .orderedAscending
            }
    }

    @MainActor
    public init(store: ResortStore) {
        self.init(
            resorts: store.resorts,
            favoriteSlugs: store.favoriteSlugs,
            dashboard: store.dashboard,
            dashboardCachedAt: store.dashboardCachedAt,
            compareItems: store.compareItems
        )
    }

    // MARK: - Search

    /// Catalog resorts where every word matches the name, region or country. A blank query matches all.
    public func search(_ query: String, locale: Locale = .current) -> [Entry] {
        let words = Self.folded(query, locale: locale).split(whereSeparator: \.isWhitespace)
        guard !words.isEmpty else { return catalog }
        return catalog.filter { entry in
            let text = Self.folded(
                [entry.name, entry.region, Self.countryName(entry.country, locale: locale)].joined(separator: "\n"),
                locale: locale
            )
            let code = Self.folded(entry.country, locale: locale)
            return words.allSatisfy { text.contains($0) || $0 == code }
        }
    }

    public static func countryName(_ code: String, locale: Locale = .current) -> String {
        locale.localizedString(forRegionCode: code) ?? code
    }

    // MARK: - Status

    @MainActor
    public func status(isLoading: Bool, isOffline: Bool, now: Date = Date()) -> Status {
        if isLoading {
            let text = source == .bundled ? "Loading live forecasts… · Showing bundled preview" : "Refreshing…"
            return Status(text: text, systemImage: "arrow.clockwise")
        }
        let prefix = isOffline ? "Offline" : "Couldn't refresh"
        let staleImage = isOffline ? "icloud.slash" : "clock.arrow.circlepath"
        switch source {
        case .cached(let date):
            return Status(
                text: "\(prefix) · Cached \(ResortStore.formatCachedAge(since: date, now: now))",
                systemImage: staleImage
            )
        case .bundled:
            return Status(text: "\(prefix) · Bundled preview", systemImage: staleImage)
        case .live(let date):
            let age = date.map { "Updated \(ResortStore.formatCachedAge(since: $0, now: now))" }
            if isOffline {
                return Status(text: "Offline · \(age ?? "Showing last loaded forecasts")", systemImage: staleImage)
            }
            return Status(text: age ?? "Live forecasts", systemImage: "checkmark.icloud")
        case .none:
            return Status(text: isOffline ? "Offline · No saved forecasts" : "No forecasts available", systemImage: staleImage)
        }
    }

    /// Where the forecast on a resort screen came from. Nil when there is nothing to qualify:
    /// no forecast, or a live one.
    @MainActor
    public static func forecastStatus(store: ResortStore, slug: String, isLoading: Bool, now: Date = Date()) -> Status? {
        guard let forecast = store.forecasts[slug] else { return nil }
        let isClimatology = forecast.provenance.cacheStatus == .fallback
        let isBundled = !isClimatology && !store.hasLiveForecast(for: slug)
        if isLoading {
            return Status(
                text: isBundled ? "Loading live forecast… · Showing bundled preview" : "Refreshing…",
                systemImage: "arrow.clockwise"
            )
        }
        let isOffline = store.usingOfflineFallback
        let prefix = isOffline ? "Offline" : "Couldn't refresh"
        let image = isOffline ? "icloud.slash" : "clock.arrow.circlepath"
        if isBundled {
            return Status(text: "\(prefix) · Bundled preview", systemImage: image)
        }
        if let cachedAt = store.forecastCachedAt[slug] {
            return Status(
                text: "\(prefix) · Cached \(ResortStore.formatCachedAge(since: cachedAt, now: now))",
                systemImage: image
            )
        }
        if isClimatology {
            return Status(text: "Weather models unavailable · Climatology estimate", systemImage: "exclamationmark.icloud")
        }
        return isOffline ? Status(text: "Offline · Showing last loaded forecast", systemImage: image) : nil
    }

    public func needsRefresh(lastAttempt: Date?, isOffline: Bool, now: Date = Date()) -> Bool {
        guard let lastAttempt else { return true }
        let isLive = if case .live = source { !isOffline } else { false }
        return now.timeIntervalSince(lastAttempt) >= (isLive ? Self.refreshInterval : Self.retryInterval)
    }

    // MARK: - Days

    /// "Thursday, Dec 10" for "2026-12-10". Forecast days are calendar dates at the resort, so they are
    /// parsed and printed in one fixed zone. Text that is not a date is returned unchanged.
    public static func dayLabel(_ isoDate: String, locale: Locale = .current) -> String {
        let parts = isoDate.split(separator: "-", omittingEmptySubsequences: false)
        guard parts.count == 3, let year = Int(parts[0]), let month = Int(parts[1]), let day = Int(parts[2]) else {
            return isoDate
        }
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = .gmt
        let components = DateComponents(year: year, month: month, day: day)
        guard components.isValidDate(in: calendar), let date = calendar.date(from: components) else {
            return isoDate
        }
        return date.formatted(
            Date.FormatStyle(locale: locale, calendar: calendar, timeZone: .gmt)
                .weekday(.wide).month(.abbreviated).day()
        )
    }

    // MARK: - Spoken text

    public static func spokenSnow(_ cm: Double, unit: UnitSystem, decimals: Int = 0) -> String {
        let number = String(format: "%.\(decimals)f", CirqueUnits.snowValue(cm, unit: unit))
        return "\(number) \(spokenUnit(unit, isOne: Double(number) == 1))"
    }

    public static func spokenSnowRange(_ range: SnowRange, unit: UnitSystem) -> String {
        let low = Int(CirqueUnits.snowValue(range.p10Cm, unit: unit).rounded())
        let high = Int(CirqueUnits.snowValue(range.p90Cm, unit: unit).rounded())
        let amount = low == high ? "\(low)" : "\(low) to \(high)"
        return "\(amount) \(spokenUnit(unit, isOne: low == high && low == 1))"
    }

    public static func spokenLabel(for entry: Entry, unit: UnitSystem) -> String {
        let place = "\(entry.name), \(entry.region), \(countryName(entry.country))"
        guard let forecast = entry.forecast else { return place }
        return [
            place,
            "\(spokenSnow(forecast.snow7d.p50Cm, unit: unit)) of snow expected in the next 7 days",
            "\(spokenSnowRange(forecast.snow24h, unit: unit)) in the next 24 hours",
            "Temperature \(CirqueUnits.formatTemp(forecast.currentTempC, unit: unit))"
        ].joined(separator: ". ")
    }

    // MARK: - Private

    /// The rows `ResortStore` seeds before anything is fetched.
    public static let bundledCompareItems: Set<CompareResortItem> = {
        guard let resorts = try? CirqueFixtures.loadResorts(),
              let forecast = try? CirqueFixtures.loadAltaForecast() else { return [] }
        return Set(CirqueFixtures.sampleCompareItems(resorts: resorts, altaForecast: forecast))
    }()

    private static let bundledEngineVersion = CirqueFixtures.sampleDashboard(from: []).engineVersion

    private static func isBundled(_ dashboard: DashboardResponse) -> Bool {
        dashboard.engineVersion == bundledEngineVersion
    }

    private static func ranked(_ items: [CompareResortItem]) -> [CompareResortItem] {
        items.sorted {
            if $0.snow7d.p50Cm != $1.snow7d.p50Cm { return $0.snow7d.p50Cm > $1.snow7d.p50Cm }
            if $0.powderScore != $1.powderScore { return $0.powderScore > $1.powderScore }
            return $0.slug < $1.slug
        }
    }

    private static func byName(_ lhs: Entry, _ rhs: Entry) -> Bool {
        let order = lhs.name.localizedStandardCompare(rhs.name)
        return order == .orderedSame ? lhs.slug < rhs.slug : order == .orderedAscending
    }

    private static func folded(_ text: String, locale: Locale) -> String {
        text.folding(options: [.caseInsensitive, .diacriticInsensitive, .widthInsensitive], locale: locale)
    }

    private static func spokenUnit(_ unit: UnitSystem, isOne: Bool) -> String {
        switch unit {
        case .imperial: isOne ? "inch" : "inches"
        case .metric: isOne ? "centimeter" : "centimeters"
        }
    }

    private static func date(fromTimestamp text: String) -> Date? {
        (try? Date.ISO8601FormatStyle().parse(text))
            ?? (try? Date.ISO8601FormatStyle(includingFractionalSeconds: true).parse(text))
    }
}
