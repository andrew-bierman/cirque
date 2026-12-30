import Foundation

// MARK: - Ski-Access Travel Corridors (GET /v1/travel/corridors/:id)

public struct TravelCorridorInfo: Codable, Sendable, Equatable, Hashable {
    public let id: String
    public let name: String
    public let provider: String
    public let roadway: String

    public init(id: String, name: String, provider: String, roadway: String) {
        self.id = id
        self.name = name
        self.provider = provider
        self.roadway = roadway
    }
}

public struct TravelCorridorSource: Codable, Sendable, Equatable, Hashable {
    public let url: String
    public let updatedAt: String?

    public init(url: String, updatedAt: String? = nil) {
        self.url = url
        self.updatedAt = updatedAt
    }
}

public struct TravelCorridorObservation: Codable, Sendable, Equatable, Hashable, Identifiable {
    public let segment: String
    public let condition: String
    public let weather: String?
    public let restriction: String?
    public let updatedAt: String?

    public var id: String {
        "\(segment)-\(condition)-\(updatedAt ?? "")"
    }

    public init(
        segment: String,
        condition: String,
        weather: String? = nil,
        restriction: String? = nil,
        updatedAt: String? = nil
    ) {
        self.segment = segment
        self.condition = condition
        self.weather = weather
        self.restriction = restriction
        self.updatedAt = updatedAt
    }
}

public enum TravelCorridorRoadStatus: String, Codable, Sendable, Equatable, Hashable {
    case reported
    case unknown

    public init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        let raw = try container.decode(String.self)
        self = Self(rawValue: raw) ?? .unknown
    }
}

public struct TravelCorridorRoad: Codable, Sendable, Equatable, Hashable {
    public let status: TravelCorridorRoadStatus
    public let observations: [TravelCorridorObservation]
    public let source: TravelCorridorSource
    public let reason: String?

    public init(
        status: TravelCorridorRoadStatus,
        observations: [TravelCorridorObservation],
        source: TravelCorridorSource,
        reason: String? = nil
    ) {
        self.status = status
        self.observations = observations
        self.source = source
        self.reason = reason
    }
}

public enum TravelTractionStatus: String, Codable, Sendable, Equatable, Hashable {
    case required
    case notRequired = "not_required"
    case unknown

    public init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        let raw = try container.decode(String.self)
        self = Self(rawValue: raw) ?? .unknown
    }
}

public struct TravelPublishedOrder: Codable, Sendable, Equatable, Hashable {
    public let devicesRequired: Bool
    public let type: String
    public let direction: String?

    public init(devicesRequired: Bool, type: String, direction: String? = nil) {
        self.devicesRequired = devicesRequired
        self.type = type
        self.direction = direction
    }
}

public enum TravelTractionScope: String, Codable, Sendable, Equatable, Hashable {
    case sampledCheckpointsOnly = "sampled_checkpoints_only"
    case unknown

    public init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        let raw = try container.decode(String.self)
        self = Self(rawValue: raw) ?? .unknown
    }
}

public struct TravelTractionCheckpoint: Codable, Sendable, Equatable, Hashable, Identifiable {
    public let id: String
    public let name: String
    public let direction: String
    public let milepost: Double
    public let code: String
    public let updatedAt: String?
    public let statusChangedAt: String?
    public let fresh: Bool

    public init(
        id: String,
        name: String,
        direction: String,
        milepost: Double,
        code: String,
        updatedAt: String? = nil,
        statusChangedAt: String? = nil,
        fresh: Bool
    ) {
        self.id = id
        self.name = name
        self.direction = direction
        self.milepost = milepost
        self.code = code
        self.updatedAt = updatedAt
        self.statusChangedAt = statusChangedAt
        self.fresh = fresh
    }
}

public struct TravelCorridorTraction: Codable, Sendable, Equatable, Hashable {
    public let status: TravelTractionStatus
    public let publishedOrder: TravelPublishedOrder?
    public let scope: TravelTractionScope?
    public let checkpoints: [TravelTractionCheckpoint]?
    public let source: TravelCorridorSource
    public let reason: String?

    public init(
        status: TravelTractionStatus,
        publishedOrder: TravelPublishedOrder? = nil,
        scope: TravelTractionScope? = nil,
        checkpoints: [TravelTractionCheckpoint]? = nil,
        source: TravelCorridorSource,
        reason: String? = nil
    ) {
        self.status = status
        self.publishedOrder = publishedOrder
        self.scope = scope
        self.checkpoints = checkpoints
        self.source = source
        self.reason = reason
    }
}

public enum TravelClosureScope: String, Codable, Sendable, Equatable, Hashable {
    case bothDirections = "both_directions"
    case directional
    case unknown

    public init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        let raw = try container.decode(String.self)
        self = Self(rawValue: raw) ?? .unknown
    }
}

public struct TravelClosureEvent: Codable, Sendable, Equatable, Hashable, Identifiable {
    public let id: Int
    public let scope: TravelClosureScope
    public let direction: String?
    public let updatedAt: String?

    public init(
        id: Int,
        scope: TravelClosureScope,
        direction: String? = nil,
        updatedAt: String? = nil
    ) {
        self.id = id
        self.scope = scope
        self.direction = direction
        self.updatedAt = updatedAt
    }
}

public enum TravelClosureStatus: String, Codable, Sendable, Equatable, Hashable {
    case closed
    case directional
    case unknown

    public init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        let raw = try container.decode(String.self)
        self = Self(rawValue: raw) ?? .unknown
    }
}

public struct TravelCorridorClosure: Codable, Sendable, Equatable, Hashable {
    public let status: TravelClosureStatus
    public let events: [TravelClosureEvent]
    public let source: TravelCorridorSource
    public let reason: String?

    public init(
        status: TravelClosureStatus,
        events: [TravelClosureEvent],
        source: TravelCorridorSource,
        reason: String? = nil
    ) {
        self.status = status
        self.events = events
        self.source = source
        self.reason = reason
    }
}

public enum TravelAlertsStatus: String, Codable, Sendable, Equatable, Hashable {
    case reported
    case unknown

    public init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        let raw = try container.decode(String.self)
        self = Self(rawValue: raw) ?? .unknown
    }
}

public struct TravelAlertItem: Codable, Sendable, Equatable, Hashable, Identifiable {
    public let id: Int
    public let message: String
    public let updatedAt: String

    public init(id: Int, message: String, updatedAt: String) {
        self.id = id
        self.message = message
        self.updatedAt = updatedAt
    }
}

public struct TravelCorridorAlerts: Codable, Sendable, Equatable, Hashable {
    public let status: TravelAlertsStatus
    public let items: [TravelAlertItem]
    public let source: TravelCorridorSource
    public let reason: String?

    public init(
        status: TravelAlertsStatus,
        items: [TravelAlertItem],
        source: TravelCorridorSource,
        reason: String? = nil
    ) {
        self.status = status
        self.items = items
        self.source = source
        self.reason = reason
    }
}

public struct TravelCorridorResponse: Codable, Sendable, Equatable, Hashable {
    public let corridor: TravelCorridorInfo
    public let checkedAt: String
    public let road: TravelCorridorRoad
    public let traction: TravelCorridorTraction
    public let closure: TravelCorridorClosure
    public let alerts: TravelCorridorAlerts

    public init(
        corridor: TravelCorridorInfo,
        checkedAt: String,
        road: TravelCorridorRoad,
        traction: TravelCorridorTraction,
        closure: TravelCorridorClosure,
        alerts: TravelCorridorAlerts
    ) {
        self.corridor = corridor
        self.checkedAt = checkedAt
        self.road = road
        self.traction = traction
        self.closure = closure
        self.alerts = alerts
    }
}

// MARK: - Fail-Closed Visibility & Mapping

public enum TravelVisibility: Sendable {
    public static let resortCorridors: [String: String] = [
        "alta": "little-cottonwood-canyon",
        "snowbird": "little-cottonwood-canyon",
        "brighton": "big-cottonwood-canyon",
        "solitude": "big-cottonwood-canyon",
        "palisades-tahoe": "donner-pass-i80"
    ]

    public static func corridorId(forResort slug: String) -> String? {
        resortCorridors[slug]
    }

    /// Fail-closed gate: only show travel corridor data when at least one section
    /// carries verified agency data. Never surface `no_qualified_keyless_feed` or
    /// unknown-only responses.
    public static func hasVerifiedTravelData(_ data: TravelCorridorResponse) -> Bool {
        let hasRoadObservations = data.road.status == .reported && !data.road.observations.isEmpty
        let hasTraction = data.traction.status != .unknown
        let hasClosure = data.closure.status != .unknown
        let hasAlerts = data.alerts.status == .reported && !data.alerts.items.isEmpty
        return hasRoadObservations || hasTraction || hasClosure || hasAlerts
    }

    public static func latestUpdatedTimestamp(in data: TravelCorridorResponse) -> String {
        data.road.source.updatedAt
            ?? data.closure.source.updatedAt
            ?? data.alerts.source.updatedAt
            ?? data.traction.source.updatedAt
            ?? data.checkedAt
    }

    public static func agencyURL(in data: TravelCorridorResponse) -> URL? {
        validWebURL(data.road.source.url)
            ?? validWebURL(data.closure.source.url)
            ?? validWebURL(data.alerts.source.url)
            ?? validWebURL(data.traction.source.url)
    }

    private static func validWebURL(_ candidate: String) -> URL? {
        guard !candidate.isEmpty,
              let url = URL(string: candidate),
              let scheme = url.scheme,
              isHTTPScheme(scheme) else {
            return nil
        }
        return url
    }

    private static func isHTTPScheme(_ scheme: String) -> Bool {
        let bytes = scheme.utf8
        let count = bytes.count
        guard count == 4 || count == 5 else { return false }
        var iterator = bytes.makeIterator()
        guard let b0 = iterator.next(), (b0 | 0x20) == UInt8(ascii: "h"),
              let b1 = iterator.next(), (b1 | 0x20) == UInt8(ascii: "t"),
              let b2 = iterator.next(), (b2 | 0x20) == UInt8(ascii: "t"),
              let b3 = iterator.next(), (b3 | 0x20) == UInt8(ascii: "p") else {
            return false
        }
        if count == 4 { return true }
        return iterator.next().map { ($0 | 0x20) == UInt8(ascii: "s") } ?? false
    }
}
