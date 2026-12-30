import Foundation

/// Current system permission state for local powder alert notifications.
public enum NotificationAuthorizationState: String, Sendable, Equatable {
    case unknown
    case notDetermined
    case authorized
    case denied
}

/// Curated one-tap storm alert presets for the rule editor.
public enum PowderAlertPreset: String, CaseIterable, Identifiable, Sendable {
    case powderDay
    case deepStorm
    case summitWatch
    case freshRefill

    public var id: String { rawValue }

    public var title: String {
        switch self {
        case .powderDay: "Powder Day"
        case .deepStorm: "Deep Storm"
        case .summitWatch: "Summit Watch"
        case .freshRefill: "Fresh Refill"
        }
    }

    public var systemImage: String {
        switch self {
        case .powderDay: "snowflake"
        case .deepStorm: "cloud.snow.fill"
        case .summitWatch: "mountain.2.fill"
        case .freshRefill: "sparkles"
        }
    }

    public var band: ElevationBandKey {
        switch self {
        case .powderDay: .mid
        case .deepStorm: .mid
        case .summitWatch: .summit
        case .freshRefill: .base
        }
    }

    public var minSnow24hCm: Double {
        switch self {
        case .powderDay: 15.0
        case .deepStorm: 30.0
        case .summitWatch: 20.0
        case .freshRefill: 7.5
        }
    }

    public var minPowderScore: Double {
        switch self {
        case .powderDay: 7.5
        case .deepStorm: 8.5
        case .summitWatch: 8.0
        case .freshRefill: 6.5
        }
    }

    public func summary(unit: UnitSystem) -> String {
        let snow = CirqueUnits.formatSnow(minSnow24hCm, unit: unit, decimals: 0)
        return "\(band.title) • ≥ \(snow) • \(String(format: "%.1f", minPowderScore))+"
    }
}

/// A ready-to-deliver local notification planned from one or more triggered powder alerts.
public struct PowderAlertNotificationPlan: Sendable, Equatable, Identifiable {
    public var id: String { identifier }

    public let identifier: String
    public let cooldownKey: String
    public let resortSlug: String
    public let resortName: String
    public let band: ElevationBandKey
    public let title: String
    public let subtitle: String
    public let body: String
    public let deepLinkURLString: String

    public init(
        identifier: String,
        cooldownKey: String,
        resortSlug: String,
        resortName: String,
        band: ElevationBandKey,
        title: String,
        subtitle: String,
        body: String,
        deepLinkURLString: String
    ) {
        self.identifier = identifier
        self.cooldownKey = cooldownKey
        self.resortSlug = resortSlug
        self.resortName = resortName
        self.band = band
        self.title = title
        self.subtitle = subtitle
        self.body = body
        self.deepLinkURLString = deepLinkURLString
    }
}

/// Turns triggered powder alert matches into deduplicated, cooldown-throttled local notifications.
public enum PowderAlertNotificationPlanner: Sendable {
    /// Minimum time between repeated notifications for the same resort and elevation band.
    public static let defaultCooldown: TimeInterval = 6 * 60 * 60
    /// Retention window for persisted cooldown timestamps so UserDefaults stays bounded.
    public static let maxHistoryAge: TimeInterval = 7 * 24 * 60 * 60

    public static func cooldownKey(resortSlug: String, band: ElevationBandKey) -> String {
        "\(resortSlug)::\(band.rawValue)"
    }

    public static func plan(
        matches: [PowderAlertMatch],
        unit: UnitSystem,
        lastNotifiedAt: [String: Date],
        now: Date,
        cooldown: TimeInterval = defaultCooldown
    ) -> [PowderAlertNotificationPlan] {
        guard !matches.isEmpty else { return [] }

        // Multiple user rules can match the same resort and band; skip cooldown-throttled pairs
        // up front and send one notification per pair keeping the highest snowfall (ties by score).
        var bestByKey: [String: PowderAlertMatch] = [:]
        for match in matches {
            let key = cooldownKey(resortSlug: match.resortSlug, band: match.band)
            if let previous = lastNotifiedAt[key], now.timeIntervalSince(previous) < cooldown {
                continue
            }
            if let existing = bestByKey[key] {
                if match.snow24hCm > existing.snow24hCm
                    || (match.snow24hCm == existing.snow24hCm && match.powderScore > existing.powderScore) {
                    bestByKey[key] = match
                }
            } else {
                bestByKey[key] = match
            }
        }

        guard !bestByKey.isEmpty else { return [] }

        let ordered = bestByKey.sorted { lhs, rhs in
            let (a, b) = (lhs.value, rhs.value)
            if a.snow24hCm != b.snow24hCm { return a.snow24hCm > b.snow24hCm }
            if a.powderScore != b.powderScore { return a.powderScore > b.powderScore }
            if a.resortSlug != b.resortSlug { return a.resortSlug < b.resortSlug }
            return a.band.rawValue < b.band.rawValue
        }

        return ordered.map { key, match in
            let snowText = CirqueUnits.formatSnow(match.snow24hCm, unit: unit)
            let subtitle = "\(snowText) / 24h (\(match.band.title)) • Score \(String(format: "%.1f", match.powderScore))"
            let headline = CirqueUnits.formatText(match.headline, unit: unit)
                .trimmingCharacters(in: .whitespacesAndNewlines)
            let bestWindow = CirqueUnits.formatText(match.bestWindow, unit: unit)
                .trimmingCharacters(in: .whitespacesAndNewlines)
            let body: String
            if headline.isEmpty {
                body = bestWindow.isEmpty ? subtitle : "Best window: \(bestWindow)"
            } else if bestWindow.isEmpty {
                body = headline
            } else {
                body = "\(headline) Best window: \(bestWindow)"
            }

            return PowderAlertNotificationPlan(
                identifier: "cirque.powder-alert.\(match.resortSlug).\(match.band.rawValue)",
                cooldownKey: key,
                resortSlug: match.resortSlug,
                resortName: match.resortName,
                band: match.band,
                title: "Powder Alert: \(match.resortName)",
                subtitle: subtitle,
                body: body,
                deepLinkURLString: CirqueDeepLink.resort(slug: match.resortSlug).url?.absoluteString ?? ""
            )
        }
    }

    /// Stamps newly delivered cooldown keys and prunes stale entries older than `maxAge`.
    public static func recordingDeliveries(
        _ deliveredKeys: [String],
        into history: [String: Date],
        now: Date,
        maxAge: TimeInterval = maxHistoryAge
    ) -> [String: Date] {
        var updated = history.filter { _, timestamp in
            now.timeIntervalSince(timestamp) < maxAge
        }
        for key in deliveredKeys {
            updated[key] = now
        }
        return updated
    }
}
