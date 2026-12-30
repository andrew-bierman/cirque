package com.biermancollective.cirque.util

import com.biermancollective.cirque.model.CompareResortItem
import com.biermancollective.cirque.model.Resort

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

fun filterAndPartitionResorts(
    resorts: List<Resort>,
    savedSlugs: Set<String>,
    filter: MountainsFilter,
    leadersBySlug: Map<String, CompareResortItem>,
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
    return MountainsPartition(saved = saved, other = other)
}

fun filterChipLabel(filter: MountainsFilter, activeStormCount: Int): String =
    if (filter == MountainsFilter.STORMS && activeStormCount > 0) {
        "Storms ($activeStormCount)"
    } else {
        filter.label
    }
