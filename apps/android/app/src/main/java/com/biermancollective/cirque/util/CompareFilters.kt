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

enum class CompareWindFilter(val label: String) {
    ALL("Any Wind"),
    LOW_ONLY("Low Wind"),
}

object CompareFilters {
    val activeSnowThresholds: List<CompareSnowThreshold> = listOf(
        CompareSnowThreshold.MODERATE,
        CompareSnowThreshold.DEEP,
    )

    private val northAmericaCountries = setOf("US", "CA", "MX", "USA", "CANADA")
    private val europeCountries = setOf(
        "FR", "AT", "CH", "IT", "SE", "NO", "ES", "AD", "DE",
        "FI", "GB", "SI", "BG", "RO", "PL", "SK", "CZ",
    )
    private val southernHemisphereCountries = setOf("CL", "AR", "NZ", "AU")

    fun matchesRegion(country: String, filter: CompareRegionFilter): Boolean {
        if (filter == CompareRegionFilter.ALL) return true
        val normalized = if (
            country.length == 2 &&
            country[0] in 'A'..'Z' &&
            country[1] in 'A'..'Z'
        ) {
            country
        } else {
            country.trim().uppercase(Locale.US)
        }
        return when (filter) {
            CompareRegionFilter.ALL -> true
            CompareRegionFilter.NORTH_AMERICA -> normalized in northAmericaCountries
            CompareRegionFilter.EUROPE -> normalized in europeCountries
            CompareRegionFilter.JAPAN -> normalized == "JP"
            CompareRegionFilter.SOUTHERN_HEMISPHERE -> normalized in southernHemisphereCountries
        }
    }

    private fun matchesTrimmedQuery(item: CompareResortItem, needle: String): Boolean =
        item.name.contains(needle, ignoreCase = true) ||
            item.region.contains(needle, ignoreCase = true) ||
            item.country.contains(needle, ignoreCase = true) ||
            item.slug.contains(needle, ignoreCase = true)

    fun matchesQuery(item: CompareResortItem, rawQuery: String): Boolean {
        val needle = rawQuery.trim()
        if (needle.isEmpty()) return true
        return matchesTrimmedQuery(item, needle)
    }

    fun matchesWind(windHoldRisk: String, filter: CompareWindFilter): Boolean {
        if (filter == CompareWindFilter.ALL) return true
        return windHoldRisk.equals("low", ignoreCase = true)
    }

    fun relativeSnowFraction(item: CompareResortItem, maxSnow48hCm: Double): Float {
        if (!maxSnow48hCm.isFinite() || maxSnow48hCm <= 0.0) return 0f
        val value = item.snow48h.p50Cm
        if (!value.isFinite() || value <= 0.0) return 0f
        return (value / maxSnow48hCm).toFloat().coerceIn(0f, 1f)
    }

    fun filter(
        items: List<CompareResortItem>,
        query: String,
        region: CompareRegionFilter,
        snowThreshold: CompareSnowThreshold,
        windFilter: CompareWindFilter = CompareWindFilter.ALL,
    ): List<CompareResortItem> {
        val trimmedQuery = query.trim()
        val hasQuery = trimmedQuery.isNotEmpty()
        val hasRegion = region != CompareRegionFilter.ALL
        val hasThreshold = snowThreshold != CompareSnowThreshold.NONE
        val hasWind = windFilter != CompareWindFilter.ALL
        if (!hasQuery && !hasRegion && !hasThreshold && !hasWind) {
            return items
        }
        val minSnow48hCm = snowThreshold.minSnow48hCm
        return items.filter { item ->
            (!hasThreshold || item.snow48h.p50Cm >= minSnow48hCm) &&
                (!hasWind || matchesWind(item.windHoldRisk, windFilter)) &&
                (!hasRegion || matchesRegion(item.country, region)) &&
                (!hasQuery || matchesTrimmedQuery(item, trimmedQuery))
        }
    }
}
