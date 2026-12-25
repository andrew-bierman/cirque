import Foundation

/// The changing half of a storm Live Activity: one elevation band of one forecast.
///
/// Lives in `CirqueCore` without ActivityKit so the app, the widget extension and the unit
/// tests on every platform share one definition.
public struct StormActivityState: Codable, Sendable, Equatable, Hashable {
    /// How long after its forecast was generated an activity still counts as current.
    public static let freshnessInterval: TimeInterval = 3 * 60 * 60

    public let band: ElevationBandKey
    public let snow24h: SnowRange
    public let snow48h: SnowRange
    public let powderScore: Double
    public let snowQuality: SnowQuality
    public let windHoldRisk: WindHoldRisk
    public let currentTempC: Double
    public let bestWindow: String
    public let unitSystem: UnitSystem
    /// When the forecast was generated, not when the activity was drawn.
    public let updatedAt: Date

    public init(
        band: ElevationBandKey,
        snow24h: SnowRange,
        snow48h: SnowRange,
        powderScore: Double,
        snowQuality: SnowQuality,
        windHoldRisk: WindHoldRisk,
        currentTempC: Double,
        bestWindow: String,
        unitSystem: UnitSystem,
        updatedAt: Date
    ) {
        self.band = band
        self.snow24h = snow24h
        self.snow48h = snow48h
        self.powderScore = powderScore
        self.snowQuality = snowQuality
        self.windHoldRisk = windHoldRisk
        self.currentTempC = currentTempC
        self.bestWindow = bestWindow
        self.unitSystem = unitSystem
        self.updatedAt = updatedAt
    }

    /// - Parameter fallbackDate: used only when the forecast's own timestamp cannot be parsed.
    public init(
        forecast: ForecastResponse,
        band: ElevationBandKey,
        unitSystem: UnitSystem,
        fallbackDate: Date
    ) {
        let bandForecast = forecast.bands[band]
        self.init(
            band: band,
            snow24h: bandForecast.snow24h,
            snow48h: bandForecast.snow48h,
            powderScore: bandForecast.powderScore,
            snowQuality: bandForecast.snowQuality,
            windHoldRisk: forecast.briefing.windHoldRisk,
            currentTempC: bandForecast.currentTempC,
            bestWindow: forecast.briefing.bestWindow,
            unitSystem: unitSystem,
            updatedAt: forecast.provenance.generatedDate ?? fallbackDate
        )
    }

    public var staleDate: Date {
        updatedAt.addingTimeInterval(Self.freshnessInterval)
    }
}

extension Provenance {
    /// `generatedAt` as a date, or nil when it is not ISO 8601.
    public var generatedDate: Date? {
        (try? Date.ISO8601FormatStyle().parse(generatedAt))
            ?? (try? Date.ISO8601FormatStyle(includingFractionalSeconds: true).parse(generatedAt))
    }
}

#if os(iOS)
import ActivityKit

public struct StormActivityAttributes: ActivityAttributes, Sendable {
    public typealias ContentState = StormActivityState

    public let resortSlug: String
    public let resortName: String
    public let region: String

    public init(resortSlug: String, resortName: String, region: String) {
        self.resortSlug = resortSlug
        self.resortName = resortName
        self.region = region
    }
}
#endif
