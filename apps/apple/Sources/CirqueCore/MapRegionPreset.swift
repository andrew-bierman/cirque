import Foundation

/// Region chips on the map screen. The camera definitions here are the single
/// source of truth for both the chip taps and the chip that follows the camera.
public enum MapRegionPreset: String, CaseIterable, Identifiable, Sendable {
    case northAmerica = "N. America"
    case europe = "Europe"
    case japan = "Japan"
    case southernHemisphere = "S. Hemisphere"
    case global = "Global"

    public var id: String { rawValue }

    public var centerLatitude: Double {
        switch self {
        case .northAmerica: 44.5
        case .europe: 53.5
        case .japan: 40.0
        case .southernHemisphere: -36.5
        case .global: 22.0
        }
    }

    public var centerLongitude: Double {
        switch self {
        case .northAmerica: -98.5
        case .europe: 10.0
        case .japan: 140.0
        case .southernHemisphere: -135.0
        case .global: 10.0
        }
    }

    public var latitudeDelta: Double {
        switch self {
        case .northAmerica: 26.0
        case .europe: 22.0
        case .japan: 9.5
        case .southernHemisphere: 42.0
        case .global: 130.0
        }
    }

    public var longitudeDelta: Double {
        switch self {
        case .northAmerica: 56.0
        case .europe: 16.0
        case .japan: 8.5
        case .southernHemisphere: 165.0
        case .global: 340.0
        }
    }

    /// Resolves which chip to highlight after the camera settles.
    ///
    /// - Zoomed out to (about) the Global span or beyond -> Global.
    /// - A center inside a chip's geographic box (the same boxes that match a
    ///   selected resort to a chip) -> that chip. The boxes are wide and
    ///   disjoint, which is what keeps the chip stable while panning.
    /// - A center in no box with a regional span (< `regionalSpanLimit`), e.g. a
    ///   resort focused outside every box -> keep the current chip, so the
    ///   country-based chip set at selection time is not overridden.
    /// - Otherwise -> Global.
    public static func resolve(
        centerLatitude: Double,
        centerLongitude: Double,
        latitudeDelta: Double,
        current: MapRegionPreset
    ) -> MapRegionPreset {
        if latitudeDelta >= MapRegionPreset.global.latitudeDelta * globalSpanTolerance {
            return .global
        }
        for candidate in regionalPresets
        where candidate.contains(latitude: centerLatitude, longitude: centerLongitude) {
            return candidate
        }
        if latitudeDelta < regionalSpanLimit {
            return current
        }
        return .global
    }

    /// Latitude span (degrees) below which a center outside every box is
    /// treated as a focused regional view and keeps the current chip.
    static let regionalSpanLimit: Double = 60.0

    /// MapKit may adjust a requested span slightly to fit the viewport.
    static let globalSpanTolerance: Double = 0.95

    /// Priority order matches resort-to-chip matching (south, Japan, Europe, N. America).
    private static let regionalPresets: [MapRegionPreset] = [
        .southernHemisphere, .japan, .europe, .northAmerica,
    ]

    /// Geographic box that maps a coordinate to a chip. Deliberately wider than
    /// each chip's camera so panning around a region does not flip the chip.
    func contains(latitude: Double, longitude: Double) -> Bool {
        switch self {
        case .southernHemisphere: latitude < 0
        case .japan: (30.0...46.0).contains(latitude) && (128.0...146.0).contains(longitude)
        case .europe: (35.0...71.0).contains(latitude) && (-15.0...40.0).contains(longitude)
        case .northAmerica: (15.0...72.0).contains(latitude) && (-170.0 ... -50.0).contains(longitude)
        case .global: true
        }
    }
}
