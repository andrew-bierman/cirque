import Foundation

/// Text used in place of a value that is not known. Never show 0 for a missing reading.
public let unknownValueText = "—"

/// Reads API timestamps and writes them in resort time with their age.
public enum CirqueTime {
    private static let hour: TimeInterval = 3600
    private static let day: TimeInterval = 24 * hour

    public static func date(from text: String) -> Date? {
        (try? Date.ISO8601FormatStyle().parse(text))
            ?? (try? Date.ISO8601FormatStyle(includingFractionalSeconds: true).parse(text))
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
        var style = Date.FormatStyle(locale: locale, timeZone: TimeZone(identifier: timezone) ?? .gmt)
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
        let dates = items.compactMap { $0.generatedAt.flatMap(CirqueTime.date(from:)) }
        guard let newest = dates.max(), let oldest = dates.min() else { return nil }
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
        let isRecent = { (station: SnotelObservation) -> Bool in
            guard let observedAt = CirqueTime.date(from: station.observedAt) else { return false }
            return now.timeIntervalSince(observedAt) <= SnotelObservation.maxReadingAge
        }
        let silent = stations.filter { !isRecent($0) }
        guard !silent.isEmpty else { return self }
        return ObservationsResponse(
            resortSlug: resortSlug,
            resortName: resortName,
            stations: stations.filter(isRecent),
            updatedAt: updatedAt,
            unavailableStations: (unavailableStations ?? []) + silent.map {
                UnavailableStation(stationId: $0.stationId, stationName: $0.stationName)
            }
        )
    }

    /// "No recent reading from Atwater, Brighton." Nil when every station reports.
    public var silentStationsText: String? {
        guard let unavailableStations, !unavailableStations.isEmpty else { return nil }
        return "No recent reading from \(unavailableStations.map(\.stationName).joined(separator: ", "))."
    }
}
