import Foundation

/// Text used in place of a value that is not known. Never show 0 for a missing reading.
public let unknownValueText = "—"

/// Reads API timestamps and writes them in resort time with their age.
public enum CirqueTime {
    private static let hour: TimeInterval = 3600
    private static let day: TimeInterval = 24 * hour
    private static let isoStyle = Date.ISO8601FormatStyle()
    private static let isoFractionalStyle = Date.ISO8601FormatStyle(includingFractionalSeconds: true)
    private static let isoDateCache = ParsedDateCache(countLimit: 1024)
    private static let hourlyDateCache = ParsedDateCache(countLimit: 2048)
    private static let timeZoneCache = TimeZoneCache(countLimit: 128)

    public static func date(from text: String) -> Date? {
        if let cached = isoDateCache.value(forKey: text) {
            return cached
        }
        let parsed = parseISO8601(text)
        isoDateCache.set(parsed, forKey: text)
        return parsed
    }

    /// Parses API hourly timestamps, supporting both ISO-8601 with timezone and Open-Meteo local
    /// `YYYY-MM-DDTHH:MM(:SS)` strings, with bounded caching to avoid per-frame re-parsing.
    public static func hourlyDate(from text: String, timeZone: TimeZone = .current) -> Date? {
        if hasExplicitTimeZone(text) {
            return date(from: text)
        }
        let cacheKey = "\(timeZone.identifier)|\(text)"
        if let cached = hourlyDateCache.value(forKey: cacheKey) {
            return cached
        }
        let parsed = parseLocalHourlyTimestamp(text, timeZone: timeZone) ?? parseISO8601(text)
        hourlyDateCache.set(parsed, forKey: cacheKey)
        return parsed
    }

    private static func parseISO8601(_ text: String) -> Date? {
        if text.contains(".") {
            return (try? isoFractionalStyle.parse(text)) ?? (try? isoStyle.parse(text))
        }
        return (try? isoStyle.parse(text)) ?? (try? isoFractionalStyle.parse(text))
    }

    private static func hasExplicitTimeZone(_ text: String) -> Bool {
        if text.hasSuffix("Z") || text.hasSuffix("z") {
            return true
        }
        guard let tIndex = text.firstIndex(of: "T") ?? text.firstIndex(of: "t") else {
            return false
        }
        let timePart = text[text.index(after: tIndex)...]
        return timePart.contains("+") || timePart.contains("-")
    }

    private static func parseLocalHourlyTimestamp(_ text: String, timeZone: TimeZone) -> Date? {
        let bytes = Array(text.utf8)
        let hasSeconds: Bool
        if bytes.count == 16 {
            hasSeconds = false
        } else if bytes.count == 19 {
            hasSeconds = true
        } else {
            return nil
        }

        // Validate separators: YYYY-MM-DDTHH:MM(:SS)
        guard bytes[4] == 45, bytes[7] == 45, (bytes[10] == 84 || bytes[10] == 116), bytes[13] == 58 else {
            return nil
        }
        if hasSeconds, bytes[16] != 58 {
            return nil
        }

        guard let year = parseDigits(bytes, start: 0, count: 4),
              let month = parseDigits(bytes, start: 5, count: 2),
              let day = parseDigits(bytes, start: 8, count: 2),
              let hour = parseDigits(bytes, start: 11, count: 2),
              let minute = parseDigits(bytes, start: 14, count: 2)
        else {
            return nil
        }
        let second: Int
        if hasSeconds {
            guard let parsedSecond = parseDigits(bytes, start: 17, count: 2) else {
                return nil
            }
            second = parsedSecond
        } else {
            second = 0
        }

        guard (1...12).contains(month),
              (1...31).contains(day),
              (0...23).contains(hour),
              (0...59).contains(minute),
              (0...59).contains(second)
        else {
            return nil
        }

        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        var components = DateComponents()
        components.calendar = calendar
        components.timeZone = timeZone
        components.year = year
        components.month = month
        components.day = day
        components.hour = hour
        components.minute = minute
        components.second = second

        guard let date = calendar.date(from: components) else {
            return nil
        }
        let resolved = calendar.dateComponents([.year, .month, .day, .hour, .minute, .second], from: date)
        guard resolved.year == year,
              resolved.month == month,
              resolved.day == day,
              resolved.hour == hour,
              resolved.minute == minute,
              resolved.second == second
        else {
            return nil
        }
        return date
    }

    private static func parseDigits(_ bytes: [UInt8], start: Int, count: Int) -> Int? {
        var value = 0
        for index in start..<(start + count) {
            let byte = bytes[index]
            guard byte >= 48 && byte <= 57 else { return nil }
            value = value * 10 + Int(byte - 48)
        }
        return value
    }

    private final class CachedDateBox: NSObject {
        let date: Date?
        init(_ date: Date?) {
            self.date = date
        }
    }

    private final class ParsedDateCache: @unchecked Sendable {
        private let cache = NSCache<NSString, CachedDateBox>()

        init(countLimit: Int) {
            cache.countLimit = countLimit
        }

        func value(forKey key: String) -> Date?? {
            guard let box = cache.object(forKey: key as NSString) else {
                return nil
            }
            return .some(box.date)
        }

        func set(_ date: Date?, forKey key: String) {
            cache.setObject(CachedDateBox(date), forKey: key as NSString)
        }
    }

    private final class CachedTimeZoneBox: NSObject {
        let timeZone: TimeZone
        init(_ timeZone: TimeZone) {
            self.timeZone = timeZone
        }
    }

    private final class TimeZoneCache: @unchecked Sendable {
        private let cache = NSCache<NSString, CachedTimeZoneBox>()

        init(countLimit: Int) {
            cache.countLimit = countLimit
        }

        func resolve(_ identifier: String) -> TimeZone {
            let key = identifier as NSString
            if let box = cache.object(forKey: key) {
                return box.timeZone
            }
            let resolved = TimeZone(identifier: identifier) ?? .gmt
            cache.setObject(CachedTimeZoneBox(resolved), forKey: key)
            return resolved
        }
    }

    /// "12 min", "5 h" or "3 days". A date in the future comes from a clock change and counts as now.
    public static func duration(since date: Date, now: Date) -> String {
        let elapsed = max(0, now.timeIntervalSince(date))
        if elapsed < hour { return "\(max(1, Int(elapsed / 60))) min" }
        if elapsed < 2 * day { return "\(Int(elapsed / hour)) h" }
        return "\(Int(elapsed / day)) days"
    }

    /// "2:00 AM MST (5 h ago)", with the date once it is over a day old.
    public static func timeWithAge(
        _ date: Date,
        timezone: String,
        now: Date,
        locale: Locale = .current
    ) -> String {
        var style = Date.FormatStyle(locale: locale, timeZone: timeZoneCache.resolve(timezone))
            .hour()
            .minute()
            .timeZone(.specificName(.short))
        if now.timeIntervalSince(date) >= day {
            style = style.month(.abbreviated).day()
        }
        // The formatter puts a narrow no-break space before AM and PM.
        let time = date.formatted(style).replacingOccurrences(of: "\u{202F}", with: " ")
        return "\(time) (\(duration(since: date, now: now)) ago)"
    }
}

/// What a screen says about the forecast it shows. Views use this and never read `cacheStatus`.
public struct ForecastStatus: Sendable, Equatable {
    public enum State: Sendable, Equatable {
        case current
        case old
        case sample
    }

    public struct Connection: Sendable, Equatable {
        public var isRefreshing: Bool
        public var isOffline: Bool
        /// The API answered, but it has no current forecast.
        public var areModelsDown: Bool

        public init(isRefreshing: Bool = false, isOffline: Bool = false, areModelsDown: Bool = false) {
            self.isRefreshing = isRefreshing
            self.isOffline = isOffline
            self.areModelsDown = areModelsDown
        }
    }

    /// The API refreshes a forecast at least this often, so an older one is out of date.
    public static let freshInterval: TimeInterval = 3 * 3600
    static let modelsDownText = "Weather models could not be reached."
    static let sampleText = "Sample data, not a forecast."

    public let state: State
    /// "Made 2:00 AM MST (5 h ago)"
    public let madeLabel: String
    /// The sentence a banner opens with. Nil when the forecast is current.
    public let warning: String?

    public init(
        forecast: ForecastResponse,
        source: ForecastSource,
        connection: Connection,
        now: Date,
        locale: Locale = .current
    ) {
        if source == .bundledPreview {
            state = .sample
            madeLabel = Self.sampleText
            if connection.isRefreshing {
                warning = "\(Self.sampleText) Loading the live one…"
            } else if connection.areModelsDown {
                warning = "\(Self.modelsDownText) \(Self.sampleText)"
            } else {
                warning = connection.isOffline ? "Offline. \(Self.sampleText)" : Self.sampleText
            }
            return
        }

        let madeAt = forecast.provenance.generatedDate
        madeLabel = madeAt.map {
            "Made \(CirqueTime.timeWithAge($0, timezone: forecast.timezone, now: now, locale: locale))"
        } ?? "Made at an unknown time"

        let isOutOfDate = madeAt.map { now.timeIntervalSince($0) > Self.freshInterval } ?? false
        switch source {
        case .cached where connection.isRefreshing:
            warning = "Saved forecast, updating now."
        case .cached where connection.areModelsDown:
            warning = Self.modelsDownText
        case .cached where connection.isOffline:
            warning = "Offline, showing a saved forecast."
        case .cached:
            warning = "Couldn't refresh this forecast."
        case .stale:
            warning = Self.modelsDownText
        case .live where connection.isOffline:
            warning = "Offline, showing the last loaded forecast."
        case .live, .bundledPreview:
            warning = isOutOfDate ? "This forecast is out of date." : nil
        }
        state = warning == nil ? .current : .old
    }

    /// The whole banner: what is wrong, then when the forecast was made. Nil when it is current.
    public var bannerText: String? {
        guard let warning else { return nil }
        return state == .sample ? warning : "\(warning) \(madeLabel)"
    }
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

/// What a ranking says about the age of its rows.
public enum RankingStatus {
    /// "Forecasts made 12 min to 2 h ago". Nil when no row says when it was made.
    public static func ageText(_ items: [CompareResortItem], now: Date) -> String? {
        var newest: Date?
        var oldest: Date?
        for item in items {
            guard let raw = item.generatedAt, let date = CirqueTime.date(from: raw) else { continue }
            if let currentNewest = newest {
                if date > currentNewest { newest = date }
            } else {
                newest = date
            }
            if let currentOldest = oldest {
                if date < currentOldest { oldest = date }
            } else {
                oldest = date
            }
        }
        guard let newest, let oldest else { return nil }
        let from = CirqueTime.duration(since: newest, now: now)
        let to = CirqueTime.duration(since: oldest, now: now)
        return from == to ? "Forecasts made \(from) ago" : "Forecasts made \(from) to \(to) ago"
    }

    /// "5 h old", or nil when the row's forecast is current or its age is unknown.
    public static func oldText(_ item: CompareResortItem, now: Date) -> String? {
        oldText(madeAt: item.generatedAt.flatMap(CirqueTime.date(from:)), isStale: item.stale ?? false, now: now)
    }

    static func oldText(madeAt: Date?, isStale: Bool, now: Date) -> String? {
        guard let madeAt else { return isStale ? "Old forecast" : nil }
        guard isStale || now.timeIntervalSince(madeAt) > ForecastStatus.freshInterval else { return nil }
        return "\(CirqueTime.duration(since: madeAt, now: now)) old"
    }
}

extension AlertsResponse {
    /// Nil and unknown statuses mean the answer may be incomplete, so they never read as an all-clear.
    public func state(receivedAt: Date) -> AlertsState {
        let updated = CirqueTime.date(from: updatedAt)
        switch status {
        case .current:
            return .current(checkedAt: updated ?? receivedAt)
        case .notCovered:
            return .notCovered
        case .unavailable, .unknown, nil:
            // With no earlier check to report, the API stamps the answer with the time it was sent.
            let wasCheckedBefore = updated.map { !alerts.isEmpty || receivedAt.timeIntervalSince($0) > 300 }
            return .unavailable(lastCheckedAt: wasCheckedBefore == true ? updated : nil)
        }
    }
}

extension AlertsState {
    /// The sentence shown beside the alerts. Nil when the alerts speak for themselves.
    public func message(
        hasAlerts: Bool,
        timezone: String,
        now: Date,
        locale: Locale = .current
    ) -> String? {
        switch self {
        case .loading, .notOffered:
            return nil
        case .current:
            return hasAlerts ? nil : "No active weather alerts."
        case .notCovered:
            return "No official alert service covers this mountain."
        case .unavailable(let lastCheckedAt):
            let text = "Weather alerts could not be checked."
            guard let lastCheckedAt else { return text }
            let time = CirqueTime.timeWithAge(lastCheckedAt, timezone: timezone, now: now, locale: locale)
            return "\(text) Last checked \(time)"
        }
    }
}

extension SnotelObservation {
    static let maxReadingAge: TimeInterval = 24 * 3600

    private func value(of reading: StationReading) -> Double {
        switch reading {
        case .sweMm: sweMm
        case .snow24hCm: snow24hCm
        case .snow72hCm: snow72hCm
        case .tempC: tempC
        }
    }

    /// One value, or a dash when the station did not report it.
    public func text(_ reading: StationReading, format: (Double) -> String) -> String {
        isMissing(reading) ? unknownValueText : format(value(of: reading))
    }

    /// The same value for VoiceOver, which would read a dash as punctuation.
    public func spokenText(_ reading: StationReading, format: (Double) -> String) -> String {
        isMissing(reading) ? "not reported" : format(value(of: reading))
    }
}

extension ObservationsResponse {
    /// Moves stations whose last reading is over a day old to `unavailableStations`.
    public func keepingRecentReadings(now: Date) -> ObservationsResponse {
        var recent: [SnotelObservation]?
        var newlySilent: [UnavailableStation] = []

        for (index, station) in stations.enumerated() {
            let isRecent: Bool
            if let observedAt = CirqueTime.date(from: station.observedAt) {
                isRecent = now.timeIntervalSince(observedAt) <= SnotelObservation.maxReadingAge
            } else {
                isRecent = false
            }
            if isRecent {
                recent?.append(station)
            } else {
                if recent == nil {
                    var prefix: [SnotelObservation] = []
                    prefix.reserveCapacity(stations.count - 1)
                    prefix.append(contentsOf: stations[..<index])
                    recent = prefix
                }
                newlySilent.append(UnavailableStation(stationId: station.stationId, stationName: station.stationName))
            }
        }

        guard !newlySilent.isEmpty else { return self }
        return ObservationsResponse(
            resortSlug: resortSlug,
            resortName: resortName,
            stations: recent ?? [],
            updatedAt: updatedAt,
            unavailableStations: (unavailableStations ?? []) + newlySilent
        )
    }

    /// "No recent reading from Atwater, Brighton." Nil when every station reports.
    public var silentStationsText: String? {
        guard let unavailableStations, !unavailableStations.isEmpty else { return nil }
        return "No recent reading from \(unavailableStations.map(\.stationName).joined(separator: ", "))."
    }
}
