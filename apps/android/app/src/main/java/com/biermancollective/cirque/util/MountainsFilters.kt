package com.biermancollective.cirque.util

import com.biermancollective.cirque.model.CompareResortItem
import com.biermancollective.cirque.model.Resort
import java.util.Locale

const val ACTIVE_STORM_THRESHOLD_CM = 15.0

private val EUROPEAN_COUNTRIES = setOf("FR", "CH", "AT", "IT", "NO", "SE", "DE", "AD", "ES")
private val SOUTHERN_HEMISPHERE_COUNTRIES = setOf("CL", "AR", "NZ", "AU")

enum class MountainsFilter(val label: String) {
    ALL("All"),
    STORMS("Storms"),
    WASATCH("Wasatch"),
    NORTH_AMERICA("North America"),
    EUROPE("Europe"),
    JAPAN("Japan"),
    SOUTHERN("Southern"),
}

enum class MountainsSort(val label: String) {
    CATALOG("Default"),
    SNOW_7D("7d Snow"),
    SNOW_24H("24h Snow"),
    POWDER_SCORE("Powder"),
}

data class MountainsPartition(
    val saved: List<Resort>,
    val other: List<Resort>,
)

fun isActiveStorm(item: CompareResortItem?): Boolean =
    item != null && item.snow7d.p50Cm >= ACTIVE_STORM_THRESHOLD_CM

fun matchesMountainsFilter(
    resort: Resort,
    filter: MountainsFilter,
    leadersBySlug: Map<String, CompareResortItem>,
): Boolean = when (filter) {
    MountainsFilter.ALL -> true
    MountainsFilter.STORMS -> isActiveStorm(leadersBySlug[resort.slug])
    MountainsFilter.WASATCH -> resort.region.contains("wasatch", ignoreCase = true)
    MountainsFilter.NORTH_AMERICA -> resort.country == "US" || resort.country == "CA"
    MountainsFilter.EUROPE -> resort.country in EUROPEAN_COUNTRIES
    MountainsFilter.JAPAN -> resort.country == "JP"
    MountainsFilter.SOUTHERN ->
        resort.latitude < 0.0 || resort.country in SOUTHERN_HEMISPHERE_COUNTRIES
}

fun countActiveStorms(
    resorts: List<Resort>,
    leadersBySlug: Map<String, CompareResortItem>,
): Int {
    var count = 0
    for (resort in resorts) {
        if (isActiveStorm(leadersBySlug[resort.slug])) {
            count += 1
        }
    }
    return count
}

private fun finiteOrNegInf(value: Double): Double =
    if (value.isFinite()) value else Double.NEGATIVE_INFINITY

fun sortResorts(
    resorts: List<Resort>,
    sort: MountainsSort,
    leadersBySlug: Map<String, CompareResortItem>,
): List<Resort> {
    if (sort == MountainsSort.CATALOG || resorts.size <= 1) {
        return resorts
    }
    return resorts.sortedWith(
        Comparator { left, right ->
            val a = leadersBySlug[left.slug]
            val b = leadersBySlug[right.slug]
            if (a == null && b == null) {
                return@Comparator left.name.compareTo(right.name, ignoreCase = true)
            }
            if (a == null) return@Comparator 1
            if (b == null) return@Comparator -1

            val primary = when (sort) {
                MountainsSort.SNOW_7D -> finiteOrNegInf(b.snow7d.p50Cm).compareTo(finiteOrNegInf(a.snow7d.p50Cm))
                MountainsSort.SNOW_24H -> finiteOrNegInf(b.snow24h.p50Cm).compareTo(finiteOrNegInf(a.snow24h.p50Cm))
                MountainsSort.POWDER_SCORE -> finiteOrNegInf(b.powderScore).compareTo(finiteOrNegInf(a.powderScore))
                MountainsSort.CATALOG -> 0
            }
            if (primary != 0) return@Comparator primary

            val secondary = when (sort) {
                MountainsSort.SNOW_7D -> finiteOrNegInf(b.snow24h.p50Cm).compareTo(finiteOrNegInf(a.snow24h.p50Cm))
                MountainsSort.SNOW_24H -> finiteOrNegInf(b.snow7d.p50Cm).compareTo(finiteOrNegInf(a.snow7d.p50Cm))
                MountainsSort.POWDER_SCORE -> finiteOrNegInf(b.snow24h.p50Cm).compareTo(finiteOrNegInf(a.snow24h.p50Cm))
                MountainsSort.CATALOG -> 0
            }
            if (secondary != 0) return@Comparator secondary

            left.name.compareTo(right.name, ignoreCase = true)
        },
    )
}

fun filterAndPartitionResorts(
    resorts: List<Resort>,
    savedSlugs: Set<String>,
    filter: MountainsFilter,
    leadersBySlug: Map<String, CompareResortItem>,
    sort: MountainsSort = MountainsSort.CATALOG,
): MountainsPartition {
    val saved = ArrayList<Resort>()
    val other = ArrayList<Resort>()
    for (resort in resorts) {
        if (!matchesMountainsFilter(resort, filter, leadersBySlug)) continue
        if (resort.slug in savedSlugs) {
            saved.add(resort)
        } else {
            other.add(resort)
        }
    }
    return MountainsPartition(
        saved = sortResorts(saved, sort, leadersBySlug),
        other = sortResorts(other, sort, leadersBySlug),
    )
}

fun topStormLeaders(
    leaders: List<CompareResortItem>,
    limit: Int = 3,
): List<CompareResortItem> {
    if (limit <= 0 || leaders.isEmpty()) return emptyList()
    return leaders
        .filter { it.snow7d.p50Cm >= 1.0 || it.snow24h.p50Cm >= 1.0 }
        .sortedWith(
            compareByDescending<CompareResortItem> { finiteOrNegInf(it.snow7d.p50Cm) }
                .thenByDescending { finiteOrNegInf(it.snow24h.p50Cm) }
                .thenByDescending { finiteOrNegInf(it.powderScore) }
                .thenBy { it.name.lowercase(Locale.US) },
        )
        .take(limit)
}

fun formatPowderBadge(item: CompareResortItem): String {
    val score = if (item.powderScore.isFinite()) item.powderScore.coerceIn(0.0, 10.0) else 0.0
    return String.format(Locale.US, "Powder %.1f", score)
}

fun windHoldLabel(windHoldRisk: String): String? = when (windHoldRisk.trim().lowercase(Locale.US)) {
    "high" -> "High wind hold"
    "moderate" -> "Mod wind hold"
    else -> null
}

fun filterChipLabel(filter: MountainsFilter, activeStormCount: Int): String =
    if (filter == MountainsFilter.STORMS && activeStormCount > 0) {
        "Storms ($activeStormCount)"
    } else {
        filter.label
    }
