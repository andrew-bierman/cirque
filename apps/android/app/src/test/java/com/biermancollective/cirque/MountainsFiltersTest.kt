package com.biermancollective.cirque

import com.biermancollective.cirque.model.CompareResortItem
import com.biermancollective.cirque.model.ElevationBand
import com.biermancollective.cirque.model.ElevationBandKey
import com.biermancollective.cirque.model.Resort
import com.biermancollective.cirque.model.ResortBands
import com.biermancollective.cirque.model.SnowQuality
import com.biermancollective.cirque.model.SnowRange
import com.biermancollective.cirque.util.MountainsFilter
import com.biermancollective.cirque.util.countActiveStorms
import com.biermancollective.cirque.util.filterAndPartitionResorts
import com.biermancollective.cirque.util.filterChipLabel
import com.biermancollective.cirque.util.isActiveStorm
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class MountainsFiltersTest {
    private fun resort(
        slug: String,
        name: String,
        region: String,
        country: String,
        latitude: Double = 40.5,
    ): Resort {
        val band = ElevationBand(
            key = ElevationBandKey.MID,
            label = "$name Mid",
            elevationM = 2600.0,
            elevationFt = 8530.0,
        )
        return Resort(
            slug = slug,
            name = name,
            region = region,
            country = country,
            timezone = "UTC",
            latitude = latitude,
            longitude = -111.6,
            primaryAspect = "N",
            featured = true,
            bands = ResortBands(
                base = band.copy(key = ElevationBandKey.BASE, elevationM = 2200.0, elevationFt = 7218.0),
                mid = band,
                summit = band.copy(key = ElevationBandKey.SUMMIT, elevationM = 3000.0, elevationFt = 9843.0),
            ),
        )
    }

    private fun leader(slug: String, snow7dP50Cm: Double) = CompareResortItem(
        slug = slug,
        name = slug,
        region = "Test",
        country = "US",
        midElevationM = 2600.0,
        snow24h = SnowRange(4.0, 8.0, 12.0),
        snow48h = SnowRange(8.0, 12.0, 18.0),
        snow7d = SnowRange(snow7dP50Cm * 0.7, snow7dP50Cm, snow7dP50Cm * 1.3),
        avgSlr24h = 13.0,
        snowQuality = SnowQuality.BLOWER,
        powderScore = 8.4,
        confidencePct = 85.0,
        currentTempC = -7.0,
        windHoldRisk = "low",
    )

    @Test
    fun filtersAndPartitionsSavedAndOtherResortsAcrossStormAndRegionFilters() {
        val alta = resort("alta", "Alta", "Utah · Wasatch", "US", 40.58)
        val whistler = resort("whistler", "Whistler", "British Columbia", "CA", 50.11)
        val chamonix = resort("chamonix", "Chamonix", "French Alps", "FR", 45.92)
        val niseko = resort("niseko", "Niseko", "Hokkaido", "JP", 42.86)
        val portillo = resort("portillo", "Portillo", "Andes", "CL", -32.83)
        val resorts = listOf(alta, whistler, chamonix, niseko, portillo)
        val leaders = mapOf(
            "alta" to leader("alta", 42.0),
            "whistler" to leader("whistler", 15.0),
            "chamonix" to leader("chamonix", 14.9),
            "niseko" to leader("niseko", 5.0),
        )

        assertTrue(isActiveStorm(leaders["alta"]))
        assertTrue(isActiveStorm(leaders["whistler"]))
        assertFalse(isActiveStorm(leaders["chamonix"]))
        assertFalse(isActiveStorm(null))
        assertEquals(2, countActiveStorms(resorts, leaders))
        assertEquals("Storms (2)", filterChipLabel(MountainsFilter.STORMS, 2))
        assertEquals("Storms", filterChipLabel(MountainsFilter.STORMS, 0))
        assertEquals("Wasatch", filterChipLabel(MountainsFilter.WASATCH, 2))

        val storms = filterAndPartitionResorts(resorts, setOf("alta"), MountainsFilter.STORMS, leaders)
        assertEquals(listOf("alta"), storms.saved.map { it.slug })
        assertEquals(listOf("whistler"), storms.other.map { it.slug })

        val wasatch = filterAndPartitionResorts(resorts, setOf("alta"), MountainsFilter.WASATCH, leaders)
        assertEquals(listOf("alta"), wasatch.saved.map { it.slug })
        assertTrue(wasatch.other.isEmpty())

        val northAmerica = filterAndPartitionResorts(resorts, emptySet(), MountainsFilter.NORTH_AMERICA, leaders)
        assertEquals(listOf("alta", "whistler"), northAmerica.other.map { it.slug })

        val europe = filterAndPartitionResorts(resorts, emptySet(), MountainsFilter.EUROPE, leaders)
        assertEquals(listOf("chamonix"), europe.other.map { it.slug })

        val japan = filterAndPartitionResorts(resorts, emptySet(), MountainsFilter.JAPAN, leaders)
        assertEquals(listOf("niseko"), japan.other.map { it.slug })

        val southern = filterAndPartitionResorts(resorts, emptySet(), MountainsFilter.SOUTHERN, leaders)
        assertEquals(listOf("portillo"), southern.other.map { it.slug })
    }
}
