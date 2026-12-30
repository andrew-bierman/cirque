package com.biermancollective.cirque

import com.biermancollective.cirque.model.CompareResortItem
import com.biermancollective.cirque.model.SnowQuality
import com.biermancollective.cirque.model.SnowRange
import com.biermancollective.cirque.util.CompareFilters
import com.biermancollective.cirque.util.CompareRegionFilter
import com.biermancollective.cirque.util.CompareSnowThreshold
import com.biermancollective.cirque.util.UnitSystem
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class CompareFiltersTest {
    private fun item(
        slug: String,
        name: String,
        region: String,
        country: String,
        snow48hP50Cm: Double,
    ) = CompareResortItem(
        slug = slug,
        name = name,
        region = region,
        country = country,
        midElevationM = 2800.0,
        snow24h = SnowRange(p10Cm = 5.0, p50Cm = 12.0, p90Cm = 20.0),
        snow48h = SnowRange(p10Cm = snow48hP50Cm * 0.6, p50Cm = snow48hP50Cm, p90Cm = snow48hP50Cm * 1.4),
        snow7d = SnowRange(p10Cm = 30.0, p50Cm = 55.0, p90Cm = 80.0),
        avgSlr24h = 13.0,
        snowQuality = SnowQuality.DRY_POWDER,
        powderScore = 8.4,
        confidencePct = 82.0,
        currentTempC = -6.0,
        windHoldRisk = "low",
    )

    private val catalog = listOf(
        item("alta", "Alta Ski Area", "Utah Wasatch", "US", 38.0),
        item("chamonix", "Chamonix-Mont-Blanc", "French Alps", "FR", 22.0),
        item("niseko", "Niseko United", "Hokkaido", "JP", 34.0),
        item("portillo", "Ski Portillo", "Andes", "CL", 10.0),
    )

    @Test
    fun matchesRegionClassifiesContinentsCaseInsensitively() {
        assertTrue(CompareFilters.matchesRegion("us", CompareRegionFilter.NORTH_AMERICA))
        assertTrue(CompareFilters.matchesRegion("FR", CompareRegionFilter.EUROPE))
        assertTrue(CompareFilters.matchesRegion("jp", CompareRegionFilter.JAPAN))
        assertTrue(CompareFilters.matchesRegion("CL", CompareRegionFilter.SOUTHERN_HEMISPHERE))
        assertFalse(CompareFilters.matchesRegion("US", CompareRegionFilter.EUROPE))
    }

    @Test
    fun filterAppliesSearchQueryRegionAndSnowThresholdTogether() {
        assertEquals(
            listOf("alta", "niseko"),
            CompareFilters.filter(catalog, "", CompareRegionFilter.ALL, CompareSnowThreshold.DEEP)
                .map { it.slug },
        )
        assertEquals(
            listOf("chamonix"),
            CompareFilters.filter(catalog, "alps", CompareRegionFilter.EUROPE, CompareSnowThreshold.MODERATE)
                .map { it.slug },
        )
        assertEquals(
            listOf("niseko"),
            CompareFilters.filter(catalog, "HOKKAIDO", CompareRegionFilter.JAPAN, CompareSnowThreshold.DEEP)
                .map { it.slug },
        )
        assertTrue(
            CompareFilters.filter(catalog, "portillo", CompareRegionFilter.SOUTHERN_HEMISPHERE, CompareSnowThreshold.MODERATE)
                .isEmpty(),
        )
    }

    @Test
    fun snowThresholdLabelsRespectUnitSystem() {
        assertEquals("6\"+ 48h", CompareSnowThreshold.MODERATE.label(UnitSystem.IMPERIAL))
        assertEquals("15cm+ 48h", CompareSnowThreshold.MODERATE.label(UnitSystem.METRIC))
        assertEquals("12\"+ 48h", CompareSnowThreshold.DEEP.label(UnitSystem.IMPERIAL))
        assertEquals("30cm+ 48h", CompareSnowThreshold.DEEP.label(UnitSystem.METRIC))
    }
}
