import Foundation

/// Decides what a storm Live Activity should show. Free of ActivityKit so the rules are testable everywhere.
public enum StormActivityPlanner {
    /// How old the followed forecast may get before returning to the app refetches it.
    public static let refetchInterval: TimeInterval = 60 * 60

    public struct Running: Sendable, Equatable {
        public let slug: String
        public let state: StormActivityState

        public init(slug: String, state: StormActivityState) {
            self.slug = slug
            self.state = state
        }
    }

    /// The first state of a new activity, or nil when there is no live forecast to follow.
    public static func initialState(
        slug: String,
        forecast: ForecastResponse?,
        isLive: Bool,
        band: ElevationBandKey,
        unitSystem: UnitSystem,
        now: Date
    ) -> StormActivityState? {
        guard isLive, let forecast, forecast.resortSlug == slug else { return nil }
        return StormActivityState(forecast: forecast, band: band, unitSystem: unitSystem, fallbackDate: now)
    }

    /// The state a running activity should move to, or nil when it is already right.
    ///
    /// The activity keeps the band it was started with. A forecast without a readable timestamp
    /// cannot be shown to be newer, so it never replaces what is on screen.
    public static func updatedState(
        for running: Running,
        forecast: ForecastResponse?,
        isLive: Bool,
        unitSystem: UnitSystem
    ) -> StormActivityState? {
        var next = running.state.with(unitSystem: unitSystem)
        if isLive,
           let forecast,
           forecast.resortSlug == running.slug,
           let generatedDate = forecast.provenance.generatedDate,
           generatedDate >= running.state.updatedAt {
            next = StormActivityState(
                forecast: forecast,
                band: running.state.band,
                unitSystem: unitSystem,
                fallbackDate: generatedDate
            )
        }
        return next == running.state ? nil : next
    }

    public static func needsRefetch(_ running: Running, now: Date) -> Bool {
        now.timeIntervalSince(running.state.updatedAt) >= refetchInterval
    }
}

private extension StormActivityState {
    func with(unitSystem: UnitSystem) -> StormActivityState {
        StormActivityState(
            band: band,
            snow24h: snow24h,
            snow48h: snow48h,
            powderScore: powderScore,
            snowQuality: snowQuality,
            windHoldRisk: windHoldRisk,
            currentTempC: currentTempC,
            bestWindow: bestWindow,
            unitSystem: unitSystem,
            updatedAt: updatedAt
        )
    }
}
