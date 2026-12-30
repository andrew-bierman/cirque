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
        guard !forecasts.isEmpty, !rules.isEmpty else { return [] }
        let indexedEnabled: [(index: Int, rule: PowderAlertRule)] = rules.enumerated().compactMap { index, rule in
            rule.isEnabled ? (index, rule) : nil
        }
        guard !indexedEnabled.isEmpty else { return [] }

        if forecasts.count == 1 {
            let forecast = forecasts[0]
            return indexedEnabled.compactMap { matches(forecast: forecast, rule: $0.rule) }
        }

        var globalRules: [(index: Int, rule: PowderAlertRule)] = []
        var bySlug: [String: [(index: Int, rule: PowderAlertRule)]] = [:]
        for item in indexedEnabled {
            if let slug = item.rule.resortSlug, !slug.isEmpty {
                bySlug[slug, default: []].append(item)
            } else {
                globalRules.append(item)
            }
        }

        var allMatches: [PowderAlertMatch] = []
        for forecast in forecasts {
            let specific = bySlug[forecast.resortSlug]
            if let specific, !globalRules.isEmpty {
                var globalIndex = 0
                var specificIndex = 0
                while globalIndex < globalRules.count && specificIndex < specific.count {
                    if globalRules[globalIndex].index < specific[specificIndex].index {
                        if let match = matches(forecast: forecast, rule: globalRules[globalIndex].rule) {
                            allMatches.append(match)
                        }
                        globalIndex += 1
                    } else {
                        if let match = matches(forecast: forecast, rule: specific[specificIndex].rule) {
                            allMatches.append(match)
                        }
                        specificIndex += 1
                    }
                }
                while globalIndex < globalRules.count {
                    if let match = matches(forecast: forecast, rule: globalRules[globalIndex].rule) {
                        allMatches.append(match)
                    }
                    globalIndex += 1
                }
                while specificIndex < specific.count {
                    if let match = matches(forecast: forecast, rule: specific[specificIndex].rule) {
                        allMatches.append(match)
                    }
                    specificIndex += 1
                }
            } else if let specific {
                for item in specific {
                    if let match = matches(forecast: forecast, rule: item.rule) {
                        allMatches.append(match)
                    }
                }
            } else if !globalRules.isEmpty {
                for item in globalRules {
                    if let match = matches(forecast: forecast, rule: item.rule) {
                        allMatches.append(match)
                    }
                }
            }
        }
        return allMatches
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
