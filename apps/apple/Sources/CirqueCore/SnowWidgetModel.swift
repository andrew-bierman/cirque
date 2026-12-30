import Foundation

/// The resort a snow widget is configured for.
public struct SnowWidgetResort: Sendable, Equatable, Hashable, Identifiable {
    public let slug: String
    public let name: String
    public let region: String

    public var id: String { slug }

    public static let fallback = SnowWidgetResort(slug: "alta", name: "Alta Ski Area", region: "Utah Wasatch")

    public init(slug: String, name: String, region: String) {
        self.slug = slug
        self.name = name
        self.region = region
    }

    public init(_ resort: Resort) {
        self.init(slug: resort.slug, name: resort.name, region: resort.region)
    }

    /// Stands in for a configured slug that no reachable catalog lists, so the widget keeps
    /// its resort instead of silently switching to the default one.
    init(unlistedSlug slug: String) {
        self.init(
            slug: slug,
            name: slug.split(separator: "-").map(\.capitalized).joined(separator: " "),
            region: ""
        )
    }
}

public enum SnowWidgetUnits: String, Sendable, CaseIterable {
    case automatic
    case imperial
    case metric

    /// The UK system counts as metric: it differs for road distances, not for snowfall.
    public func resolved(for locale: Locale = .autoupdatingCurrent) -> UnitSystem {
        switch self {
        case .automatic: locale.measurementSystem == .us ? .imperial : .metric
        case .imperial: .imperial
        case .metric: .metric
        }
    }
}

public struct SnowWidgetRequest: Sendable, Equatable {
    public let resort: SnowWidgetResort
    public let band: ElevationBandKey
    public let unitSystem: UnitSystem

    public init(resort: SnowWidgetResort, band: ElevationBandKey, unitSystem: UnitSystem) {
        self.resort = resort
        self.band = band
        self.unitSystem = unitSystem
    }
}

/// Everything a snow widget shows, for one resort and elevation band.
public struct SnowWidgetModel: Sendable, Equatable {
    public enum Source: Sendable, Equatable {
        case live
        case cached
        /// Bundled numbers for the widget gallery only.
        case sample
        case unavailable
    }

    public struct Report: Sendable, Equatable {
        public let snow24h: SnowRange
        public let snow48h: SnowRange
        public let snow7d: SnowRange
        public let powderScore: Double
        public let snowQuality: SnowQuality
        public let currentTempC: Double
        public let currentWindKph: Double
        public let windHoldRisk: WindHoldRisk
        public let powderDayAlert: Bool
        public let bestWindow: String
        public let headline: String
    }

    /// After this long the whole 24h window has passed, so the numbers no longer describe a forecast.
    public static let maximumAge: TimeInterval = 24 * 60 * 60
    private static let hour: TimeInterval = 60 * 60

    public let resort: SnowWidgetResort
    public let band: ElevationBandKey
    public let unitSystem: UnitSystem
    public let source: Source
    /// When the forecast was generated. Nil for sample and unavailable content.
    public let updatedAt: Date?
    /// Nil exactly when `source` is `.unavailable`.
    public let report: Report?

    private init(
        resort: SnowWidgetResort,
        band: ElevationBandKey,
        unitSystem: UnitSystem,
        source: Source,
        updatedAt: Date?,
        report: Report?
    ) {
        self.resort = resort
        self.band = band
        self.unitSystem = unitSystem
        self.source = source
        self.updatedAt = updatedAt
        self.report = report
    }

    init(
        forecast: ForecastResponse,
        band: ElevationBandKey,
        unitSystem: UnitSystem,
        source: Source,
        updatedAt: Date?
    ) {
        let values = forecast.bands[band]
        self.init(
            resort: SnowWidgetResort(
                slug: forecast.resortSlug,
                name: forecast.resortName,
                region: forecast.region
            ),
            band: band,
            unitSystem: unitSystem,
            source: source,
            updatedAt: updatedAt,
            report: Report(
                snow24h: values.snow24h,
                snow48h: values.snow48h,
                snow7d: values.snow7d,
                powderScore: values.powderScore,
                snowQuality: values.snowQuality,
                currentTempC: values.currentTempC,
                currentWindKph: values.currentWindKph,
                windHoldRisk: forecast.briefing.windHoldRisk,
                powderDayAlert: forecast.briefing.powderDayAlert,
                bestWindow: CirqueUnits.formatText(forecast.briefing.bestWindow, unit: unitSystem)
                    .trimmingCharacters(in: .whitespacesAndNewlines),
                headline: Self.headline(for: forecast, band: band, unitSystem: unitSystem)
            )
        )
    }

    public static func unavailable(_ request: SnowWidgetRequest) -> SnowWidgetModel {
        SnowWidgetModel(
            resort: request.resort,
            band: request.band,
            unitSystem: request.unitSystem,
            source: .unavailable,
            updatedAt: nil,
            report: nil
        )
    }

    /// Gallery content. It always carries the sample's own resort name, whatever is configured.
    public static func sample(band: ElevationBandKey, unitSystem: UnitSystem) -> SnowWidgetModel {
        guard let forecast = try? CirqueFixtures.loadAltaForecast() else {
            return unavailable(SnowWidgetRequest(resort: .fallback, band: band, unitSystem: unitSystem))
        }
        return SnowWidgetModel(
            forecast: forecast,
            band: band,
            unitSystem: unitSystem,
            source: .sample,
            updatedAt: nil
        )
    }

    // MARK: Time

    /// The model as it should read at `date`: content past `maximumAge` becomes unavailable.
    public func resolved(at date: Date) -> SnowWidgetModel {
        guard let updatedAt, date.timeIntervalSince(updatedAt) >= Self.maximumAge else { return self }
        return .unavailable(SnowWidgetRequest(resort: resort, band: band, unitSystem: unitSystem))
    }

    /// Whole hours since the forecast was generated, or nil when there is no age worth showing:
    /// a live forecast only shows one after the system has skipped refreshes for a while.
    public func displayedAgeHours(at date: Date) -> Int? {
        guard let updatedAt else { return nil }
        let age = max(0, date.timeIntervalSince(updatedAt))
        if source == .live, age < StormActivityState.freshnessInterval { return nil }
        return Int(age / Self.hour)
    }

    public func ageText(at date: Date) -> String? {
        displayedAgeHours(at: date).map { $0 == 0 ? "<1h ago" : "\($0)h ago" }
    }

    /// `now`, then each moment the displayed age changes, ending when the content expires.
    /// WidgetKit may refresh late, and a frozen "1h ago" would understate the real age.
    public func timelineDates(from now: Date) -> [Date] {
        guard let updatedAt else { return [now] }
        var dates: [Date] = [now]
        dates.reserveCapacity(Int(Self.maximumAge / Self.hour) + 1)
        var offset = Self.hour
        while offset <= Self.maximumAge {
            let candidate = updatedAt.addingTimeInterval(offset)
            if candidate > now {
                dates.append(candidate)
            }
            offset += Self.hour
        }
        return dates
    }

    // MARK: Text

    public func snow24hText(decimals: Int = 1) -> String {
        snowText(report?.snow24h, decimals: decimals)
    }

    public func snow48hText(decimals: Int = 1) -> String {
        snowText(report?.snow48h, decimals: decimals)
    }

    public func snow7dText(decimals: Int = 1) -> String {
        snowText(report?.snow7d, decimals: decimals)
    }

    public func snowRangeText(_ range: SnowRange?) -> String {
        range.map { CirqueUnits.formatSnowRange($0, unit: unitSystem) } ?? "–"
    }

    public func tempText() -> String {
        report.map { CirqueUnits.formatTemp($0.currentTempC, unit: unitSystem) } ?? "–"
    }

    public func windText() -> String {
        report.map { CirqueUnits.formatWind($0.currentWindKph, unit: unitSystem) } ?? "–"
    }

    public var windHoldWarning: String? {
        guard let risk = report?.windHoldRisk, risk != .low else { return nil }
        return "Wind hold: \(risk.displayName)"
    }

    public var bestWindowText: String? {
        guard let window = report?.bestWindow, !window.isEmpty else { return nil }
        return window
    }

    private func snowText(_ range: SnowRange?, decimals: Int) -> String {
        range.map { CirqueUnits.formatSnow($0.p50Cm, unit: unitSystem, decimals: decimals) } ?? "–"
    }

    /// One spoken sentence group for families whose visuals are too terse to read out piecemeal.
    public func accessibilityLabel(at date: Date) -> String {
        guard let report else {
            return "\(resort.name), \(band.title). Forecast unavailable."
        }
        var parts = [
            "\(resort.name), \(band.title)",
            "\(spokenSnow(report.snow24h)) in 24 hours, \(spokenSnow(report.snow48h)) in 48 hours",
            String(format: "Powder score %.1f out of 10, ", report.powderScore) + report.snowQuality.displayName
        ]
        if source == .sample {
            parts.append("Sample data")
        }
        switch displayedAgeHours(at: date) {
        case nil: break
        case 0: parts.append("Updated less than an hour ago")
        case 1: parts.append("Updated 1 hour ago")
        case let hours?: parts.append("Updated \(hours) hours ago")
        }
        return parts.joined(separator: ". ") + "."
    }

    private func spokenSnow(_ range: SnowRange) -> String {
        let value = String(format: "%.1f", CirqueUnits.snowValue(range.p50Cm, unit: unitSystem))
        return "\(value) \(unitSystem == .imperial ? "inches" : "centimeters")"
    }

    /// The API writes its headline about the mid band.
    private static func headline(
        for forecast: ForecastResponse,
        band: ElevationBandKey,
        unitSystem: UnitSystem
    ) -> String {
        guard band == .mid else {
            let range = CirqueUnits.formatSnowRange(forecast.bands[band].snow24h, unit: unitSystem)
            return "\(range) likely at \(band.title.lowercased()) elevation over the next 24h."
        }
        return CirqueUnits.formatText(forecast.briefing.headline, unit: unitSystem)
    }
}

public enum SnowWidgetRefreshPolicy: Sendable {
    public static let regularInterval: TimeInterval = 30 * 60
    /// Widgets get a limited daily reload budget, so a retry is sooner but not aggressive.
    public static let retryInterval: TimeInterval = 15 * 60

    public static func nextRefresh(after now: Date, source: SnowWidgetModel.Source) -> Date {
        switch source {
        case .live, .sample: now.addingTimeInterval(regularInterval)
        case .cached, .unavailable: now.addingTimeInterval(retryInterval)
        }
    }
}

extension CirqueAPIClient {
    /// A client for widget extensions, which the system suspends soon after waking them.
    /// The resource timeout caps the whole transfer; the client's own per-request timeout is
    /// only an idle limit.
    public static func forWidgets() -> CirqueAPIClient {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.timeoutIntervalForResource = 8
        return CirqueAPIClient(session: URLSession(configuration: configuration))
    }
}

public struct SnowWidgetLoader: Sendable {
    private let client: CirqueAPIClient
    private let cache: ForecastDiskCache

    public init(client: CirqueAPIClient = .forWidgets(), cache: ForecastDiskCache = ForecastDiskCache()) {
        self.client = client
        self.cache = cache
    }

    /// Live forecast, else the cached one for the same resort, else unavailable.
    public func load(_ request: SnowWidgetRequest, now: Date = Date()) async -> SnowWidgetModel {
        let slug = request.resort.slug

        if let forecast = try? await client.fetchForecast(slug: slug),
           let model = model(from: forecast, request: request, source: .live, receivedAt: now, now: now) {
            try? await cache.saveForecast(forecast, for: slug, cachedAt: now)
            return model
        }

        if let entry = await cache.loadForecast(for: slug),
           let model = model(
               from: entry.forecast,
               request: request,
               source: .cached,
               receivedAt: entry.cachedAt,
               now: now
           ) {
            return model
        }

        return .unavailable(request)
    }

    /// Nil when the forecast is for another resort, expired, or the API's synthetic stand-in
    /// for an upstream outage.
    private func model(
        from forecast: ForecastResponse,
        request: SnowWidgetRequest,
        source: SnowWidgetModel.Source,
        receivedAt: Date,
        now: Date
    ) -> SnowWidgetModel? {
        guard forecast.resortSlug == request.resort.slug,
              forecast.provenance.cacheStatus != .fallback else {
            return nil
        }
        let model = SnowWidgetModel(
            forecast: forecast,
            band: request.band,
            unitSystem: request.unitSystem,
            source: source,
            updatedAt: min(forecast.provenance.generatedDate ?? receivedAt, receivedAt)
        ).resolved(at: now)
        return model.source == .unavailable ? nil : model
    }
}

/// Resorts offered by the widget's configuration picker.
public struct SnowWidgetCatalog: Sendable {
    private static let cachedBundledResorts: [SnowWidgetResort] = {
        let resorts = (try? CirqueFixtures.loadResorts()) ?? []
        return resorts.isEmpty ? [.fallback] : resorts.map(SnowWidgetResort.init)
    }()

    private static let cachedBundledIndex: [String: SnowWidgetResort] = index(cachedBundledResorts)

    private let client: CirqueAPIClient

    public init(client: CirqueAPIClient = .forWidgets()) {
        self.client = client
    }

    public static func bundled() -> [SnowWidgetResort] {
        cachedBundledResorts
    }

    public func resorts() async -> [SnowWidgetResort] {
        guard let live = try? await client.fetchResorts(), !live.isEmpty else {
            return Self.bundled()
        }
        return live.map(SnowWidgetResort.init)
    }

    public func resorts(matching query: String) async -> [SnowWidgetResort] {
        let resorts = await resorts()
        let query = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !query.isEmpty else { return resorts }
        let options: String.CompareOptions = [.caseInsensitive, .diacriticInsensitive]
        return resorts.filter { resort in
            resort.name.range(of: query, options: options) != nil
                || resort.region.range(of: query, options: options) != nil
                || resort.slug.range(of: query, options: options) != nil
        }
    }

    /// Resolves configured slugs. The system asks on every timeline reload, so the network is
    /// only used for slugs the bundled catalog does not know.
    public func resorts(for slugs: [String]) async -> [SnowWidgetResort] {
        var resolved: [SnowWidgetResort] = []
        resolved.reserveCapacity(slugs.count)
        var missingAny = false
        for slug in slugs {
            if let resort = Self.cachedBundledIndex[slug] {
                resolved.append(resort)
            } else {
                missingAny = true
                break
            }
        }
        if !missingAny {
            return resolved
        }
        var known = Self.cachedBundledIndex
        known.merge(Self.index(await resorts())) { bundled, _ in bundled }
        return slugs.map { known[$0] ?? SnowWidgetResort(unlistedSlug: $0) }
    }

    private static func index(_ resorts: [SnowWidgetResort]) -> [String: SnowWidgetResort] {
        Dictionary(resorts.map { ($0.slug, $0) }) { first, _ in first }
    }
}
