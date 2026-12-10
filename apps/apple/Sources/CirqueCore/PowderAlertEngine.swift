import Foundation

public struct PowderAlertRule: Codable, Sendable, Equatable, Hashable, Identifiable {
    public let id: UUID
    public var resortSlug: String?
    public var preferredBand: ElevationBandKey
    public var minSnow24hCm: Double
    public var minPowderScore: Double
    public var isEnabled: Bool

    public init(
        id: UUID = UUID(),
        resortSlug: String? = nil,
        preferredBand: ElevationBandKey = .mid,
        minSnow24hCm: Double = 15.0,
        minPowderScore: Double = 7.5,
        isEnabled: Bool = true
    ) {
        self.id = id
        self.resortSlug = resortSlug
        self.preferredBand = preferredBand
        self.minSnow24hCm = minSnow24hCm
        self.minPowderScore = minPowderScore
        self.isEnabled = isEnabled
    }
}

public struct PowderAlertMatch: Sendable, Equatable, Hashable, Identifiable {
    public var id: String { "\(rule.id.uuidString)-\(resortSlug)-\(band.rawValue)" }

    public let rule: PowderAlertRule
    public let resortSlug: String
    public let resortName: String
    public let band: ElevationBandKey
    public let snow24hCm: Double
    public let powderScore: Double
    public let headline: String
    public let bestWindow: String

    public init(
        rule: PowderAlertRule,
        resortSlug: String,
        resortName: String,
        band: ElevationBandKey,
        snow24hCm: Double,
        powderScore: Double,
        headline: String,
        bestWindow: String
    ) {
        self.rule = rule
        self.resortSlug = resortSlug
        self.resortName = resortName
        self.band = band
        self.snow24hCm = snow24hCm
        self.powderScore = powderScore
        self.headline = headline
        self.bestWindow = bestWindow
    }
}

public enum PowderAlertEngine: Sendable {
    public static func evaluate(
        forecast: ForecastResponse,
        rules: [PowderAlertRule]
    ) -> [PowderAlertMatch] {
        rules.compactMap { matches(forecast: forecast, rule: $0) }
    }

    public static func evaluate(
        forecasts: [ForecastResponse],
        rules: [PowderAlertRule]
    ) -> [PowderAlertMatch] {
        forecasts.flatMap { evaluate(forecast: $0, rules: rules) }
    }

    public static func matches(
        forecast: ForecastResponse,
        rule: PowderAlertRule
    ) -> PowderAlertMatch? {
        guard rule.isEnabled else { return nil }
        if let targetSlug = rule.resortSlug, !targetSlug.isEmpty, targetSlug != forecast.resortSlug {
            return nil
        }
        let bandForecast = forecast.bands[rule.preferredBand]
        guard bandForecast.snow24h.p50Cm >= rule.minSnow24hCm,
              bandForecast.powderScore >= rule.minPowderScore else {
            return nil
        }
        return PowderAlertMatch(
            rule: rule,
            resortSlug: forecast.resortSlug,
            resortName: forecast.resortName,
            band: rule.preferredBand,
            snow24hCm: bandForecast.snow24h.p50Cm,
            powderScore: bandForecast.powderScore,
            headline: forecast.briefing.headline,
            bestWindow: forecast.briefing.bestWindow
        )
    }
}
