package com.biermancollective.cirque

import com.biermancollective.cirque.model.HourlyPoint
import com.biermancollective.cirque.util.ForecastHorizon
import com.biermancollective.cirque.util.StormWaves
import java.time.LocalDateTime
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** A dry hour [index] hours after Sunday 2026-12-20 06:00, as in `makeHour` of the Web tests. */
internal fun stormHour(
    index: Int,
    snowfallCm: Double = 0.0,
    snowP10Cm: Double = 0.0,
    snowP90Cm: Double = 0.0,
    slr: Double = 12.0,
    windGustKph: Double = 24.0,
    snowLineM: Double = 1800.0,
    time: String = LocalDateTime.of(2026, 12, 20, 6, 0).plusHours(index.toLong()).toString(),
) = HourlyPoint(
    time = time,
    tempC = -6.0,
    apparentTempC = -11.0,
    precipMm = 0.0,
    snowfallCm = snowfallCm,
    snowP10Cm = snowP10Cm,
    snowP90Cm = snowP90Cm,
    slr = slr,
    windKph = 15.0,
    windGustKph = windGustKph,
    windDirDeg = 290.0,
    freezingLevelM = 2050.0,
    snowLineM = snowLineM,
    precipProbPct = 10.0,
    cloudCoverPct = 80.0,
    visibilityM = 4000.0,
)

/** The series of `storm-intelligence.test.ts` on Web: two waves with a trace flurry between them. */
internal fun twoWaveSeries(): List<HourlyPoint> {
    val snow = listOf(
        // Wave 1: hours 2..4, a two-hour lull, then hours 7..8.
        stormHour(2, 1.5, 0.9, 2.2, slr = 11.0, windGustKph = 35.0, snowLineM = 1900.0),
        stormHour(3, 3.4, 2.1, 4.8, slr = 14.0, windGustKph = 48.0, snowLineM = 1700.0),
        stormHour(4, 1.6, 1.0, 2.4, slr = 13.0, windGustKph = 40.0, snowLineM = 1750.0),
        stormHour(7, 1.1, 0.6, 1.7, slr = 12.0, windGustKph = 30.0, snowLineM = 1800.0),
        stormHour(8, 0.8, 0.4, 1.3, slr = 12.0, windGustKph = 28.0, snowLineM = 1820.0),
        // Under 2 cm in total, so not a wave.
        stormHour(16, 0.9, 0.4, 1.4, slr = 10.0),
        // Wave 2: hours 30..32, past the first 24 hours.
        stormHour(30, 2.0, 1.2, 3.0, slr = 15.0, windGustKph = 52.0, snowLineM = 1600.0),
        stormHour(31, 4.2, 2.8, 5.9, slr = 16.0, windGustKph = 61.0, snowLineM = 1550.0),
        stormHour(32, 1.8, 1.0, 2.6, slr = 15.0, windGustKph = 44.0, snowLineM = 1650.0),
    ).associateBy { it.time }
    return List(60) { index -> stormHour(index).let { snow[it.time] ?: it } }
}

class StormWavesTest {
    /** A dry series of [size] hours with the given snowfall (cm) at some indices. */
    private fun series(size: Int, vararg snowfallCm: Pair<Int, Double>): List<HourlyPoint> {
        val snow = snowfallCm.toMap()
        return List(size) { stormHour(it, snowfallCm = snow[it] ?: 0.0) }
    }

    @Test
    fun matchesTheWebVectorsForTwoWaves() {
        val waves = StormWaves.extract(twoWaveSeries())
        assertEquals(2, waves.size)

        val (first, second) = waves
        assertEquals(1, first.index)
        assertEquals(2, first.startIndex)
        assertEquals(8, first.endIndex)
        assertEquals(3, first.peakIndex)
        assertEquals("2026-12-20T08:00", first.startTime)
        assertEquals("2026-12-20T14:00", first.endTime)
        assertEquals("2026-12-20T09:00", first.peakTime)
        assertEquals("2026-12-20T08:00_2026-12-20T14:00", first.id)
        assertEquals(7, first.durationHours)
        assertEquals(8.4, first.totalSnowCm, 0.0)
        assertEquals(5.0, first.totalP10Cm, 0.0)
        assertEquals(12.4, first.totalP90Cm, 0.0)
        assertEquals(3.4, first.peakRateCmHr, 0.0)
        // (1.5*11 + 3.4*14 + 1.6*13 + 1.1*12 + 0.8*12) / 8.4
        assertEquals(12.8, first.avgSlr, 0.0)
        assertEquals(48.0, first.maxGustKph, 0.0)
        assertEquals(1700, first.minSnowLineM)
        assertEquals(1900, first.maxSnowLineM)
        assertEquals(ForecastHorizon.HOURS_24, first.requiredHorizon)
        assertEquals("Today 8a – 2p", first.windowLabel)

        assertEquals(2, second.index)
        assertEquals(30, second.startIndex)
        assertEquals(32, second.endIndex)
        assertEquals(31, second.peakIndex)
        assertEquals(8.0, second.totalSnowCm, 0.0)
        assertEquals(15.5, second.avgSlr, 0.0)
        assertEquals(ForecastHorizon.HOURS_48, second.requiredHorizon)
        assertEquals("Mon 12p – 2p", second.windowLabel)
    }

    @Test
    fun emptyAndDrySeriesHaveNoWaves() {
        assertTrue(StormWaves.extract(emptyList()).isEmpty())
        assertTrue(StormWaves.extract(List(24) { stormHour(it, snowfallCm = 0.1) }).isEmpty())
        assertTrue(StormWaves.extract(twoWaveSeries(), maxWaves = 0).isEmpty())
    }

    @Test
    fun flurriesUnderTwoCentimetersAreLeftOut() {
        assertTrue(StormWaves.extract(series(12, 3 to 0.9, 4 to 1.0)).isEmpty())
        assertEquals(2.0, StormWaves.extract(series(12, 3 to 1.0, 4 to 1.0)).single().totalSnowCm, 0.0)
    }

    @Test
    fun hoursJustUnderTheActiveThresholdDoNotStartAWave() {
        val wave = StormWaves.extract(series(12, 2 to 0.39, 3 to 0.4, 4 to 2.0)).single()
        assertEquals(3, wave.startIndex)
        assertEquals(4, wave.endIndex)
    }

    @Test
    fun aTwoHourLullIsBridgedAndAThreeHourLullSplits() {
        val bridged = StormWaves.extract(series(24, 2 to 3.0, 5 to 3.0)).single()
        assertEquals(2, bridged.startIndex)
        assertEquals(5, bridged.endIndex)
        assertEquals(4, bridged.durationHours)

        val split = StormWaves.extract(series(24, 2 to 3.0, 6 to 3.0))
        assertEquals(listOf(2 to 2, 6 to 6), split.map { it.startIndex to it.endIndex })
    }

    @Test
    fun aWaveStillFallingAtTheEndOfTheSeriesIsKept() {
        val wave = StormWaves.extract(series(10, 8 to 2.0, 9 to 2.0)).single()
        assertEquals(9, wave.endIndex)
    }

    @Test
    fun onlyTheFirstThreeWavesAreKeptAndFlurriesDoNotUseAnIndex() {
        val hourly = series(60, 0 to 0.5, 10 to 3.0, 20 to 4.0, 30 to 5.0, 40 to 6.0)
        val waves = StormWaves.extract(hourly)
        assertEquals(listOf(10, 20, 30), waves.map { it.startIndex })
        assertEquals(listOf(1, 2, 3), waves.map { it.index })
        assertEquals(4, StormWaves.extract(hourly, maxWaves = 10).size)
    }

    @Test
    fun theFirstOfTwoEqualHoursIsThePeak() {
        assertEquals(3, StormWaves.extract(series(12, 2 to 1.0, 3 to 2.5, 4 to 2.5)).single().peakIndex)
    }

    @Test
    fun slrIsWeightedBySnowfall() {
        val wave = StormWaves.extract(
            listOf(stormHour(0, 1.0, slr = 10.0), stormHour(1, 3.0, slr = 20.0)),
        ).single()
        assertEquals(17.5, wave.avgSlr, 0.0)
    }

    @Test
    fun slrFallsBackToThePeakHourAndIsNeverNotFinite() {
        val zero = listOf(stormHour(0, 1.0, slr = 0.0), stormHour(1, 3.0, slr = 0.0))
        assertEquals(0.0, StormWaves.extract(zero).single().avgSlr, 0.0)
        val notFinite = listOf(stormHour(0, 3.0, slr = Double.NaN))
        assertEquals(0.0, StormWaves.extract(notFinite).single().avgSlr, 0.0)
    }

    @Test
    fun requiredHorizonFollowsTheLastHourOfTheWave() {
        val expected = mapOf(
            23 to ForecastHorizon.HOURS_24,
            24 to ForecastHorizon.HOURS_48,
            47 to ForecastHorizon.HOURS_48,
            48 to ForecastHorizon.HOURS_72,
            71 to ForecastHorizon.HOURS_72,
            72 to ForecastHorizon.DAYS_7,
            167 to ForecastHorizon.DAYS_7,
        )
        for ((endIndex, horizon) in expected) {
            // Starts and peaks an hour earlier, so only the last hour can decide.
            val wave = StormWaves.extract(series(168, endIndex - 1 to 3.0, endIndex to 1.0)).single()
            assertEquals("wave ending at $endIndex", horizon, wave.requiredHorizon)
        }
    }

    @Test
    fun availableHorizonsAlwaysReachTheLastHour() {
        fun labels(hours: Int) = ForecastHorizon.available(hours).map { it.label }
        assertEquals(listOf("24h"), labels(0))
        assertEquals(listOf("24h"), labels(24))
        assertEquals(listOf("24h", "48h"), labels(25))
        assertEquals(listOf("24h", "48h"), labels(48))
        assertEquals(listOf("24h", "48h", "72h"), labels(72))
        assertEquals(listOf("24h", "48h", "72h", "7d"), labels(73))
        assertEquals(listOf("24h", "48h", "72h", "7d"), labels(168))
        assertEquals(listOf("24h", "48h", "72h", "7d"), labels(200))
    }

    @Test
    fun snowLinesThatAreNotFiniteAreIgnored() {
        val mixed = StormWaves.extract(
            listOf(
                stormHour(0, 2.0, snowLineM = Double.NaN),
                stormHour(1, 2.0, snowLineM = 1650.4),
                stormHour(2, 2.0, snowLineM = Double.POSITIVE_INFINITY),
            ),
        ).single()
        assertEquals(1650, mixed.minSnowLineM)
        assertEquals(1650, mixed.maxSnowLineM)

        val none = StormWaves.extract(listOf(stormHour(0, 2.0, snowLineM = Double.NaN))).single()
        assertEquals(0, none.minSnowLineM)
        assertEquals(0, none.maxSnowLineM)
    }

    @Test
    fun valuesThatAreNotFiniteDoNotReachTheTotals() {
        val wave = StormWaves.extract(
            listOf(
                stormHour(0, 2.0, 1.0, 3.0, windGustKph = 40.0),
                stormHour(1, Double.NaN, Double.NaN, Double.POSITIVE_INFINITY, windGustKph = Double.NaN),
                stormHour(2, 2.0, 1.0, 3.0, windGustKph = Double.POSITIVE_INFINITY),
            ),
        ).single()
        assertEquals(3, wave.durationHours)
        assertEquals(4.0, wave.totalSnowCm, 0.0)
        assertEquals(2.0, wave.totalP10Cm, 0.0)
        assertEquals(6.0, wave.totalP90Cm, 0.0)
        assertEquals(40.0, wave.maxGustKph, 0.0)
    }

    private fun windowLabel(vararg hours: Pair<String, Double>): String =
        StormWaves.extract(
            hours.mapIndexed { index, (time, snowfallCm) ->
                stormHour(index, snowfallCm = snowfallCm, time = time)
            },
        ).single().windowLabel

    @Test
    fun labelNamesBothDaysAcrossMidnightInResortTime() {
        assertEquals(
            "Today 10p – Fri 12a",
            windowLabel(
                "2026-12-10T22:00:00-07:00" to 2.0,
                "2026-12-10T23:00:00-07:00" to 2.0,
                "2026-12-11T00:00:00-07:00" to 2.0,
            ),
        )
        assertEquals(
            "Fri 11p – Sat 12a",
            windowLabel(
                "2026-12-10T23:00:00-07:00" to 0.0,
                "2026-12-11T23:00:00-07:00" to 2.0,
                "2026-12-12T00:00:00-07:00" to 2.0,
            ),
        )
    }

    @Test
    fun labelOfASingleHourHasNoEnd() {
        assertEquals("Today 6a", windowLabel("2026-12-10T06:00:00-07:00" to 3.0))
    }

    @Test
    fun labelReadsARepeatedDaylightSavingHourOnce() {
        // US clocks go back on Sunday 2026-11-01: 1 AM comes twice, first at -06:00, then at -07:00.
        val before = "2026-10-31T23:00:00-06:00" to 0.0
        val firstOne = "2026-11-01T01:00:00-06:00" to 2.0
        val secondOne = "2026-11-01T01:00:00-07:00" to 2.0
        assertEquals("Sun 1a", windowLabel(before, firstOne, secondOne))
        assertEquals(
            "Sun 1a – 2a",
            windowLabel(before, firstOne, secondOne, "2026-11-01T02:00:00-07:00" to 2.0),
        )
    }

    @Test
    fun labelOfAnUnreadableTimeShowsTheTextAsItArrived() {
        assertEquals("soon – later", windowLabel("soon" to 2.0, "later" to 2.0))
    }
}
