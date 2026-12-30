package com.biermancollective.cirque

import com.biermancollective.cirque.model.CompareResortItem
import com.biermancollective.cirque.model.ElevationBand
import com.biermancollective.cirque.model.ElevationBandKey
import com.biermancollective.cirque.model.Resort
import com.biermancollective.cirque.model.ResortBands
import com.biermancollective.cirque.model.SnowQuality
import com.biermancollective.cirque.model.SnowRange
import com.biermancollective.cirque.ui.CompareSort
import com.biermancollective.cirque.ui.MapSnowWindow
import com.biermancollective.cirque.model.mergeAlertResorts
import com.biermancollective.cirque.ui.countActiveMapStorms
import com.biermancollective.cirque.ui.filterMapResorts
import com.biermancollective.cirque.ui.mergeMapLeaders
import com.biermancollective.cirque.ui.sortCompareItems
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** Plain JUnit coverage for the pure helpers behind the Map and Compare screens. */
class UiLogicTest {
    private fun item(
        slug: String,
        snow24h: Double = 0.0,
        snow48h: Double = 0.0,
        snow7d: Double = 0.0,
        powderScore: Double = 0.0,
        tempC: Double = 0.0,
    ) = CompareResortItem(
        slug = slug,
        name = slug.replaceFirstChar { it.uppercase() },
        region = "Utah",
        country = "US",
        midElevationM = 2900.0,
        snow24h = SnowRange(snow24h, snow24h, snow24h),
        snow48h = SnowRange(snow48h, snow48h, snow48h),
        snow7d = SnowRange(snow7d, snow7d, snow7d),
        avgSlr24h = 12.0,
        snowQuality = SnowQuality.DRY_POWDER,
        powderScore = powderScore,
        confidencePct = 80.0,
        currentTempC = tempC,
        windHoldRisk = "low",
    )

    private fun slugs(items: List<CompareResortItem>) = items.map { it.slug }

    @Test
    fun mergeMapLeadersKeepsWholeDashboardWhenCompareIsASubset() {
        val dashboard = listOf(item("alta", snow24h = 18.0), item("snowbird", snow24h = 12.0), item("brighton"))
        val compare = listOf(item("snowbird", snow24h = 12.0))

        assertEquals(dashboard, mergeMapLeaders(dashboard, compare))
    }

    @Test
    fun mergeMapLeadersPrefersDashboardEntryWhenSlugsOverlap() {
        val dashboardAlta = item("alta", snow24h = 18.0)
        val compareAlta = item("alta", snow24h = 3.0)
        val compareOnly = item("niseko", snow24h = 40.0)

        val merged = mergeMapLeaders(listOf(dashboardAlta), listOf(compareAlta, compareOnly))

        assertEquals(listOf("alta", "niseko"), slugs(merged))
        assertEquals(18.0, merged.first { it.slug == "alta" }.snow24h.p50Cm, 0.0)
        assertEquals(compareOnly, merged.last())
    }

    @Test
    fun theNewerForecastWinsOnTheMapAndInPowderAlerts() {
        val older = item("alta", snow24h = 18.0).copy(generatedAt = "2026-12-10T05:00:00Z")
        val newer = item("alta", snow24h = 3.0).copy(generatedAt = "2026-12-10T08:00:00Z")

        assertEquals(listOf(newer), mergeMapLeaders(listOf(older), listOf(newer)))
        assertEquals(listOf(newer), mergeMapLeaders(listOf(newer), listOf(older)))
        assertEquals(listOf(newer), mergeAlertResorts(listOf(older), listOf(newer)))
        assertEquals(listOf(newer), mergeAlertResorts(listOf(newer), listOf(older)))
    }

    @Test
    fun mergeMapLeadersFallsBackToCompareItemsWhenDashboardIsEmpty() {
        val compare = listOf(item("alta", snow24h = 18.0), item("snowbird"))

        assertEquals(compare, mergeMapLeaders(emptyList(), compare))
    }

    @Test
    fun mergeMapLeadersReturnsDashboardWhenCompareIsEmptyAndEmptyWhenBothAre() {
        val dashboard = listOf(item("alta"), item("snowbird"))

        assertEquals(dashboard, mergeMapLeaders(dashboard, emptyList()))
        assertTrue(mergeMapLeaders(emptyList(), emptyList()).isEmpty())
    }

    @Test
    fun sortCompareItemsOrdersEachSnowWindowDescending() {
        val a = item("a", snow24h = 5.0, snow48h = 30.0, snow7d = 40.0)
        val b = item("b", snow24h = 20.0, snow48h = 10.0, snow7d = 60.0)
        val c = item("c", snow24h = 12.0, snow48h = 25.0, snow7d = 15.0)
        val items = listOf(a, b, c)

        assertEquals(listOf("b", "c", "a"), slugs(sortCompareItems(items, CompareSort.SNOW_24H)))
        assertEquals(listOf("a", "c", "b"), slugs(sortCompareItems(items, CompareSort.SNOW_48H)))
        assertEquals(listOf("b", "a", "c"), slugs(sortCompareItems(items, CompareSort.SNOW_7D)))
    }

    @Test
    fun sortCompareItemsOrdersPowderScoreDescendingAndTemperatureColdestFirst() {
        val a = item("a", powderScore = 6.5, tempC = -3.0)
        val b = item("b", powderScore = 9.1, tempC = 1.5)
        val c = item("c", powderScore = 7.8, tempC = -12.0)
        val items = listOf(a, b, c)

        assertEquals(listOf("b", "c", "a"), slugs(sortCompareItems(items, CompareSort.POWDER_SCORE)))
        assertEquals(listOf("c", "a", "b"), slugs(sortCompareItems(items, CompareSort.TEMPERATURE)))
    }

    @Test
    fun sortCompareItemsKeepsApiOrderForTiesUnderEverySort() {
        // Every sort key ties for "first" and "second"; "top" always wins.
        val first = item("first", snow24h = 10.0, snow48h = 10.0, snow7d = 10.0, powderScore = 7.0, tempC = -5.0)
        val top = item("top", snow24h = 30.0, snow48h = 30.0, snow7d = 30.0, powderScore = 9.5, tempC = -15.0)
        val second = item("second", snow24h = 10.0, snow48h = 10.0, snow7d = 10.0, powderScore = 7.0, tempC = -5.0)
        val items = listOf(first, top, second)

        CompareSort.entries.forEach { sort ->
            assertEquals(
                "Ties must keep API order for $sort",
                listOf("top", "first", "second"),
                slugs(sortCompareItems(items, sort)),
            )
        }
    }

    private fun resort(slug: String, region: String = "Utah") = Resort(
        slug = slug,
        name = slug.replaceFirstChar { it.uppercase() },
        region = region,
        country = "US",
        timezone = "America/Denver",
        latitude = 40.58,
        longitude = -111.63,
        primaryAspect = "N",
        bands = ResortBands(
            base = ElevationBand(ElevationBandKey.BASE, "Base", 2600.0, 8530.0),
            mid = ElevationBand(ElevationBandKey.MID, "Mid", 2900.0, 9514.0),
            summit = ElevationBand(ElevationBandKey.SUMMIT, "Summit", 3300.0, 10826.0),
        ),
    )

    @Test
    fun sortCompareItemsHandlesEmptyInputAndDoesNotMutateTheSource() {
        val items = listOf(item("a", snow24h = 1.0), item("b", snow24h = 9.0))

        CompareSort.entries.forEach { sort ->
            assertTrue(sortCompareItems(emptyList(), sort).isEmpty())
        }
        sortCompareItems(items, CompareSort.SNOW_24H)
        assertEquals(listOf("a", "b"), slugs(items))
    }

    @Test
    fun mapSnowWindowFiltersAndCountsStormsAcross24h48hAnd7d() {
        val resorts = listOf(resort("alta"), resort("brighton"), resort("snowbird"))
        val leaders = mapOf(
            "alta" to item("alta", snow24h = 18.0, snow48h = 22.0, snow7d = 35.0),
            "brighton" to item("brighton", snow24h = 8.0, snow48h = 28.0, snow7d = 40.0),
            "snowbird" to item("snowbird", snow24h = 4.0, snow48h = 12.0, snow7d = 55.0),
        )

        assertEquals(1, countActiveMapStorms(resorts, leaders, MapSnowWindow.H24))
        assertEquals(listOf("alta"), filterMapResorts(resorts, "All", true, leaders, MapSnowWindow.H24).map { it.slug })

        assertEquals(1, countActiveMapStorms(resorts, leaders, MapSnowWindow.H48))
        assertEquals(listOf("brighton"), filterMapResorts(resorts, "All", true, leaders, MapSnowWindow.H48).map { it.slug })

        assertEquals(1, countActiveMapStorms(resorts, leaders, MapSnowWindow.D7))
        assertEquals(listOf("snowbird"), filterMapResorts(resorts, "All", true, leaders, MapSnowWindow.D7).map { it.slug })
    }
}
