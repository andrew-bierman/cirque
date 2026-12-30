package com.biermancollective.cirque

import com.biermancollective.cirque.model.DailySummary
import com.biermancollective.cirque.model.ModelBreakdown
import com.biermancollective.cirque.model.SnowQuality
import com.biermancollective.cirque.model.SnowRange
import com.biermancollective.cirque.model.SnotelObservation
import com.biermancollective.cirque.util.ConsensusSpreadLevel
import com.biermancollective.cirque.util.DailyWindHoldBadge
import com.biermancollective.cirque.util.ModelSpreadAndSnowpack
import com.biermancollective.cirque.util.SnowpackDensityClass
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ModelSpreadAndSnowpackTest {
    private fun makeModel(id: String, snow24: Double, snow7d: Double) = ModelBreakdown(
        modelId = id,
        displayName = id.uppercase(),
        provider = "NOAA",
        resolutionKm = 3.0,
        weight = 0.25,
        snow24hCm = snow24,
        snow48hCm = snow24 * 1.5,
        snow7dCm = snow7d,
        initializedAt = "2026-12-29T12:00:00Z",
    )

    private fun makeStation(
        snowDepthCm: Double = 200.0,
        sweMm: Double = 520.0,
        snow24hCm: Double = 18.0,
        snow72hCm: Double = 36.0,
        missing: List<String> = emptyList(),
    ) = SnotelObservation(
        stationId = "766:UT:SNTL",
        stationName = "Snowbird",
        network = "SNOTEL",
        elevationM = 2938.0,
        observedAt = "2026-12-29T12:00:00Z",
        snowDepthCm = snowDepthCm,
        sweMm = sweMm,
        snow24hCm = snow24hCm,
        snow72hCm = snow72hCm,
        tempC = -6.0,
        missing = missing,
    )

    @Test
    fun summarizeModelSpreadClassifiesTightModerateAndWideConsensus() {
        assertNull(ModelSpreadAndSnowpack.summarizeModelSpread(emptyList()))

        val tight = ModelSpreadAndSnowpack.summarizeModelSpread(
            listOf(makeModel("hrrr", 14.0, 40.0), makeModel("ecmwf", 17.5, 44.0)),
        )!!
        assertEquals(ConsensusSpreadLevel.TIGHT, tight.level)
        assertEquals(14.0, tight.min24hCm, 1e-6)
        assertEquals(17.5, tight.max24hCm, 1e-6)

        val moderate = ModelSpreadAndSnowpack.summarizeModelSpread(
            listOf(makeModel("hrrr", 10.0, 30.0), makeModel("gfs", 20.0, 50.0)),
        )!!
        assertEquals(ConsensusSpreadLevel.MODERATE, moderate.level)

        val wide = ModelSpreadAndSnowpack.summarizeModelSpread(
            listOf(makeModel("hrrr", 8.0, 25.0), makeModel("gfs", 26.0, 65.0)),
        )!!
        assertEquals(ConsensusSpreadLevel.WIDE, wide.level)
        assertEquals(18.0, wide.spread24hCm, 1e-6)
    }

    @Test
    fun windHoldBadgeFlagsHighAndModerateGusts() {
        fun makeDay(gustKph: Double) = DailySummary(
            date = "2026-12-30",
            dayName = "Wed",
            snow = SnowRange(10.0, 15.0, 20.0),
            overnightSnowCm = 8.0,
            daytimeSnowCm = 7.0,
            precipMm = 12.0,
            tempMinC = -9.0,
            tempMaxC = -4.0,
            windMaxKph = gustKph * 0.7,
            gustMaxKph = gustKph,
            avgSlr = 13.0,
            snowLineMinM = 1800.0,
            snowLineMaxM = 2000.0,
            snowQuality = SnowQuality.DRY_POWDER,
            confidencePct = 85.0,
            powderScore = 8.7,
            summary = "Snow showers",
        )

        assertNull(ModelSpreadAndSnowpack.windHoldBadge(makeDay(25.0)))
        assertEquals(DailyWindHoldBadge.MODERATE, ModelSpreadAndSnowpack.windHoldBadge(makeDay(44.0)))
        assertEquals(DailyWindHoldBadge.HIGH, ModelSpreadAndSnowpack.windHoldBadge(makeDay(62.0)))
    }

    @Test
    fun deriveSnowpackInsightComputesDensityAndFailsClosedOnMissingOrImpossibleReadings() {
        val settled = ModelSpreadAndSnowpack.deriveSnowpackInsight(makeStation())
        assertEquals(26, settled.densityPct)
        assertEquals(SnowpackDensityClass.SETTLED, settled.densityClass)
        assertEquals(50, settled.recent24hSharePct)

        val light = ModelSpreadAndSnowpack.deriveSnowpackInsight(makeStation(snowDepthCm = 200.0, sweMm = 320.0))
        assertEquals(16, light.densityPct)
        assertEquals(SnowpackDensityClass.LIGHT, light.densityClass)

        val missingSwe = ModelSpreadAndSnowpack.deriveSnowpackInsight(
            makeStation(missing = listOf("sweMm", "snow24hCm")),
        )
        assertNull(missingSwe.densityPct)
        assertNull(missingSwe.densityClass)
        assertNull(missingSwe.recent24hSharePct)

        val impossible = ModelSpreadAndSnowpack.deriveSnowpackInsight(
            makeStation(snowDepthCm = 15.0, sweMm = 400.0),
        )
        assertNull(impossible.densityPct)
        assertNull(impossible.densityClass)
    }
}
