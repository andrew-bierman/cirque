import CirqueCore
import MapKit
import Observation

/// Choices made on each screen. Unfolding, rotating or resizing swaps the tab bar for the sidebar
/// and rebuilds the screens, so anything that should survive the change lives here, above both.
@MainActor
@Observable
public final class CirqueScreenState {
    var hourlyHorizon: HourlyHorizon = .h24
    var atmosphericChartMode: AtmosphericChartMode = .tempChill
    var alertsExpanded = false
    var didScrollToInitialCharts = false

    var compareSort: CompareSortOption = .snow24h
    var compareRegion: CompareRegionFilter = .all

    var mapHorizon: MapSnowHorizon = .h48
    /// The place the map last moved to, so it recentres only when the selection has changed.
    var mapFocusID: String?
    /// What the map showed when last moved.
    var mapRegion: MKCoordinateRegion?

    public init() {}
}

enum HourlyHorizon: String, CaseIterable, Identifiable {
    case h24 = "24h"
    case h48 = "48h"
    case h72 = "72h"
    case d7 = "7d"

    var id: String { rawValue }

    var hourLimit: Int {
        switch self {
        case .h24: 24
        case .h48: 48
        case .h72: 72
        case .d7: 168
        }
    }
}

enum AtmosphericChartMode: String, CaseIterable, Identifiable, Sendable {
    case tempChill = "Temp & Chill"
    case windGusts = "Wind & Gusts"

    var id: String { rawValue }
}
