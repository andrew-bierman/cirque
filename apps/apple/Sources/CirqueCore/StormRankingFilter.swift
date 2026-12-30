import Foundation

/// Region buckets used for Compare filtering without allocating country arrays per item.
public enum StormRegionCategory: String, CaseIterable, Identifiable, Sendable {
    case all
    case northAmerica
    case europe
    case japan
    case southernHemisphere
    case saved

    public var id: String { rawValue }
}

/// Ranking metric used to sort resort comparison lists.
public enum StormSortKey: String, CaseIterable, Identifiable, Sendable {
    case snow24h
    case snow48h
    case snow7d
    case powderScore

    public var id: String { rawValue }
}

/// Zero-allocation region filtering, diacritic-insensitive search, and deterministic ranking helpers.
public enum StormRankingFilter: Sendable {
    private static let northAmericaCountries: Set<String> = [
        "US", "CA", "MX", "USA", "CANADA"
    ]
    private static let europeCountries: Set<String> = [
        "FR", "AT", "CH", "IT", "SE", "NO", "ES", "AD", "DE",
        "FI", "GB", "SI", "BG", "RO", "PL", "SK", "CZ"
    ]
    private static let southernHemisphereCountries: Set<String> = [
        "CL", "AR", "NZ", "AU"
    ]

    public static func matchesRegion(
        _ region: StormRegionCategory,
        country: String,
        slug: String,
        favorites: Set<String>
    ) -> Bool {
        switch region {
        case .all:
            return true
        case .northAmerica:
            return northAmericaCountries.contains(normalizedCountry(country))
        case .europe:
            return europeCountries.contains(normalizedCountry(country))
        case .japan:
            let bytes = country.utf8
            guard bytes.count == 2 else { return false }
            var iter = bytes.makeIterator()
            guard let b0 = iter.next(), let b1 = iter.next() else { return false }
            return (b0 | 0x20) == UInt8(ascii: "j") && (b1 | 0x20) == UInt8(ascii: "p")
        case .southernHemisphere:
            return southernHemisphereCountries.contains(normalizedCountry(country))
        case .saved:
            return favorites.contains(slug)
        }
    }

    private static func normalizedCountry(_ country: String) -> String {
        if country.utf8.allSatisfy({ $0 < UInt8(ascii: "a") || $0 > UInt8(ascii: "z") }) {
            return country
        }
        return country.uppercased()
    }

    public static func matchesQuery(
        _ trimmedQuery: String,
        name: String,
        region: String,
        country: String
    ) -> Bool {
        guard !trimmedQuery.isEmpty else { return true }
        let options: String.CompareOptions = [.caseInsensitive, .diacriticInsensitive]
        return name.range(of: trimmedQuery, options: options) != nil
            || region.range(of: trimmedQuery, options: options) != nil
            || country.range(of: trimmedQuery, options: options) != nil
    }

    public static func filterAndSort(
        items: [CompareResortItem],
        region: StormRegionCategory,
        sort: StormSortKey,
        query: String = "",
        favorites: Set<String>
    ) -> [CompareResortItem] {
        guard !items.isEmpty else { return [] }
        if region == .saved && favorites.isEmpty { return [] }
        let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
        var filtered = items.filter { item in
            matchesRegion(region, country: item.country, slug: item.slug, favorites: favorites)
                && matchesQuery(trimmed, name: item.name, region: item.region, country: item.country)
        }
        filtered.sort { lhs, rhs in
            let primaryLHS = sortMetric(lhs, by: sort)
            let primaryRHS = sortMetric(rhs, by: sort)
            if primaryLHS != primaryRHS {
                return primaryLHS > primaryRHS
            }
            if lhs.powderScore != rhs.powderScore {
                return lhs.powderScore > rhs.powderScore
            }
            return lhs.slug < rhs.slug
        }
        return filtered
    }

    public static func filterUnavailable(
        resorts: [Resort],
        region: StormRegionCategory,
        query: String = "",
        favorites: Set<String>
    ) -> [Resort] {
        guard !resorts.isEmpty else { return [] }
        if region == .saved && favorites.isEmpty { return [] }
        let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
        return resorts.filter { resort in
            matchesRegion(region, country: resort.country, slug: resort.slug, favorites: favorites)
                && matchesQuery(trimmed, name: resort.name, region: resort.region, country: resort.country)
        }
    }

    /// Merges dashboard leaders over compare items and returns pinned favorites ranked by 7-day snowfall.
    public static func savedCompareItems(
        dashboardLeaders: [CompareResortItem],
        compareItems: [CompareResortItem],
        favoriteSlugs: Set<String>
    ) -> [CompareResortItem] {
        guard !favoriteSlugs.isEmpty else { return [] }
        var bySlug: [String: CompareResortItem] = Dictionary(minimumCapacity: favoriteSlugs.count)
        for item in compareItems where favoriteSlugs.contains(item.slug) {
            bySlug[item.slug] = item
        }
        for leader in dashboardLeaders where favoriteSlugs.contains(leader.slug) {
            bySlug[leader.slug] = leader
        }
        return bySlug.values.sorted { lhs, rhs in
            if lhs.snow7d.p50Cm != rhs.snow7d.p50Cm {
                return lhs.snow7d.p50Cm > rhs.snow7d.p50Cm
            }
            return lhs.slug < rhs.slug
        }
    }

    private static func sortMetric(_ item: CompareResortItem, by sort: StormSortKey) -> Double {
        switch sort {
        case .snow24h: item.snow24h.p50Cm
        case .snow48h: item.snow48h.p50Cm
        case .snow7d: item.snow7d.p50Cm
        case .powderScore: item.powderScore
        }
    }
}
