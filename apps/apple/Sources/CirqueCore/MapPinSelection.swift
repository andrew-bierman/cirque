import Foundation

/// A resort that could be plotted on the map, with its snow total for the
/// currently selected horizon (nil when no compare item or forecast band exists).
public struct MapPinCandidate: Sendable, Equatable {
    public let slug: String
    public let snowCm: Double?

    public init(slug: String, snowCm: Double?) {
        self.slug = slug
        self.snowCm = snowCm
    }
}

/// Pure pin-selection rules for the resort map.
public enum MapPinSelection {
    /// Map span (degrees of latitude) above which pins render in compact form.
    public static let compactLatitudeDelta: Double = 1.0

    /// Slugs to plot, in input order. Resorts without snow data are hidden
    /// (matching web), except the selected resort which is always kept.
    public static func visibleSlugs(
        candidates: [MapPinCandidate],
        selectedSlug: String?
    ) -> [String] {
        candidates.compactMap { candidate in
            candidate.snowCm != nil || candidate.slug == selectedSlug ? candidate.slug : nil
        }
    }

    /// Whether pins should drop secondary detail (score chip) at this zoom level.
    public static func usesCompactPins(latitudeDelta: Double) -> Bool {
        latitudeDelta > compactLatitudeDelta
    }

    /// True when no resort other than the selected one has snow data, i.e.
    /// compare/forecast data is missing (offline, API failure, first launch).
    public static func isSnowDataUnavailable(
        candidates: [MapPinCandidate],
        selectedSlug: String?
    ) -> Bool {
        !candidates.contains { $0.slug != selectedSlug && $0.snowCm != nil }
    }

    /// Returns up to `limit` slugs with positive finite snowfall, ranked descending by snowfall
    /// with deterministic slug tie-breaking.
    public static func topStormSlugs(
        candidates: [MapPinCandidate],
        limit: Int = 3
    ) -> [String] {
        guard limit > 0 else { return [] }
        let snowing = candidates.compactMap { candidate -> (slug: String, snowCm: Double)? in
            guard let snowCm = candidate.snowCm, snowCm.isFinite, snowCm > 0 else { return nil }
            return (candidate.slug, snowCm)
        }
        return snowing
            .sorted { lhs, rhs in
                if lhs.snowCm != rhs.snowCm {
                    return lhs.snowCm > rhs.snowCm
                }
                return lhs.slug < rhs.slug
            }
            .prefix(limit)
            .map(\.slug)
    }
}
