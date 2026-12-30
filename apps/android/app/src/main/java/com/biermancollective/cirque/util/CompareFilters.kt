package com.biermancollective.cirque.util

import com.biermancollective.cirque.model.CompareResortItem
import java.util.Locale

enum class CompareRegionFilter(val label: String) {
    ALL("All Regions"),
    NORTH_AMERICA("N. America"),
    EUROPE("Europe"),
    JAPAN("Japan"),
    SOUTHERN_HEMISPHERE("S. Hemisphere"),
}

enum class CompareSnowThreshold(val minSnow48hCm: Double) {
    NONE(0.0),
    MODERATE(15.0),
    DEEP(30.0),
    ;

    fun label(unitSystem: UnitSystem): String = when (this) {
        NONE -> "Any 48h"
        MODERATE -> if (unitSystem == UnitSystem.IMPERIAL) "6\"+ 48h" else "15cm+ 48h"
        DEEP -> if (unitSystem == UnitSystem.IMPERIAL) "12\"+ 48h" else "30cm+ 48h"
    }
}

object CompareFilters {
    private val northAmericaCountries = setOf("US", "CA", "MX", "USA", "CANADA")
    private val europeCountries = setOf(
        "FR", "AT", "CH", "IT", "SE", "NO", "ES", "AD", "DE",
        "FI", "GB", "SI", "BG", "RO", "PL", "SK", "CZ",
    )
    private val southernHemisphereCountries = setOf("CL", "AR", "NZ", "AU")

    fun matchesRegion(country: String, filter: CompareRegionFilter): Boolean {
        if (filter == CompareRegionFilter.ALL) return true
        val normalized = country.trim().uppercase(Locale.US)
        return when (filter) {
            CompareRegionFilter.ALL -> true
            CompareRegionFilter.NORTH_AMERICA -> normalized in northAmericaCountries
            CompareRegionFilter.EUROPE -> normalized in europeCountries
            CompareRegionFilter.JAPAN -> normalized == "JP"
            CompareRegionFilter.SOUTHERN_HEMISPHERE -> normalized in southernHemisphereCountries
        }
    }

    fun matchesQuery(item: CompareResortItem, rawQuery: String): Boolean {
        val needle = rawQuery.trim().lowercase(Locale.US)
        if (needle.isEmpty()) return true
        return item.name.lowercase(Locale.US).contains(needle) ||
            item.region.lowercase(Locale.US).contains(needle) ||
            item.country.lowercase(Locale.US).contains(needle) ||
            item.slug.lowercase(Locale.US).contains(needle)
    }

    fun filter(
        items: List<CompareResortItem>,
        query: String,
        region: CompareRegionFilter,
        snowThreshold: CompareSnowThreshold,
    ): List<CompareResortItem> {
        val trimmedQuery = query.trim()
        if (
            trimmedQuery.isEmpty() &&
            region == CompareRegionFilter.ALL &&
            snowThreshold == CompareSnowThreshold.NONE
        ) {
            return items
        }
        return items.filter { item ->
            (snowThreshold == CompareSnowThreshold.NONE || item.snow48h.p50Cm >= snowThreshold.minSnow48hCm) &&
                matchesRegion(item.country, region) &&
                matchesQuery(item, trimmedQuery)
        }
    }
}
