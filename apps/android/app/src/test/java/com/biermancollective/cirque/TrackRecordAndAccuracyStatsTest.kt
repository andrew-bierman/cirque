package com.biermancollective.cirque

import com.biermancollective.cirque.model.HorizonAccuracy
import com.biermancollective.cirque.model.ModelMetric
import com.biermancollective.cirque.model.TrackRecordDay
import com.biermancollective.cirque.util.AccuracyModelSort
import com.biermancollective.cirque.util.AccuracyStats
import com.biermancollective.cirque.util.TrackRecordBias
import com.biermancollective.cirque.util.TrackRecordOutcome
import com.biermancollective.cirque.util.TrackRecordStats
import com.biermancollective.cirque.util.UnitSystem
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class TrackRecordAndAccuracyStatsTest {
    private fun makeDay(
        date: String,
        p10: Double,
        p50: Double,
        p90: Double,
        observed: Double,
        isInRange: Boolean,
        isSnowDay: Boolean = true,
    ) = TrackRecordDay(
        date = date,
        issuedAt = "${date}T00:00:00Z",
        p10Cm = p10,
        p50Cm = p50,
        p90Cm = p90,
        observedCm = observed,
        isInRange = isInRange,
        isSnowDay = isSnowDay,
    )

    @Test
    fun classifyHonorsAuthoritativeIsInRangeAndDistinguishesAboveBelow() {
        assertEquals(
            TrackRecordOutcome.IN_RANGE,
            TrackRecordStats.classify(makeDay("2026-12-20", 10.0, 15.0, 20.0, 16.0, isInRange = true)),
        )
        assertEquals(
            TrackRecordOutcome.ABOVE_RANGE,
            TrackRecordStats.classify(makeDay("2026-12-21", 10.0, 15.0, 20.0, 26.0, isInRange = false)),
        )
        assertEquals(
            TrackRecordOutcome.BELOW_RANGE,
            TrackRecordStats.classify(makeDay("2026-12-22", 10.0, 15.0, 20.0, 4.0, isInRange = false)),
        )
    }

    @Test
    fun summarizeComputesHitRateMaeAndBias() {
        assertNull(TrackRecordStats.summarize(emptyList()))

        val days = listOf(
            makeDay("2026-12-20", 10.0, 16.0, 22.0, 14.0, isInRange = true),
            makeDay("2026-12-21", 12.0, 18.0, 24.0, 10.0, isInRange = false),
            makeDay("2026-12-22", 8.0, 12.0, 16.0, 12.0, isInRange = true),
            makeDay("2026-12-23", 0.0, 0.0, 2.0, 0.0, isInRange = true, isSnowDay = false),
        )
        val summary = TrackRecordStats.summarize(days)!!
        assertEquals(4, summary.totalDays)
        assertEquals(3, summary.inRangeDays)
        assertEquals(75, summary.hitRatePct)
        assertEquals(3, summary.snowDays)
        assertEquals(2, summary.snowDaysInRange)
        assertEquals(2.5, summary.maeCm, 1e-6)
        assertEquals(2.5, summary.biasCm, 1e-6)
        assertEquals(TrackRecordBias.HIGH, summary.bias)
    }

    @Test
    fun formatSignedDeltaHandlesZeroPositiveAndNegativeValues() {
        assertEquals("0.0 cm", TrackRecordStats.formatSignedDelta(0.01, UnitSystem.METRIC))
        assertEquals("+5.0 cm", TrackRecordStats.formatSignedDelta(5.0, UnitSystem.METRIC))
        assertEquals("-2.0\"", TrackRecordStats.formatSignedDelta(-5.08, UnitSystem.IMPERIAL))
    }

    @Test
    fun accuracyStatsSortsModelsAndNormalizesHorizonBars() {
        val models = listOf(
            ModelMetric("gfs", "Raw GFS", "raw", 12.0, 15.0, -3.5, 4.0, 0.14, 0.0, 200),
            ModelMetric("cirque", "Cirque ML", "cirque_ml", 5.5, 7.2, 0.4, 1.5, 0.04, 0.54, 200),
            ModelMetric("ecmwf", "Raw ECMWF", "raw", 8.5, 10.5, -0.2, 2.8, 0.09, 0.29, 200),
        )
        assertEquals(
            listOf("cirque", "ecmwf", "gfs"),
            AccuracyStats.sortModels(models, AccuracyModelSort.MAE).map { it.modelId },
        )
        assertEquals(
            listOf("cirque", "ecmwf", "gfs"),
            AccuracyStats.sortModels(models, AccuracyModelSort.SKILL).map { it.modelId },
        )
        assertEquals(
            listOf("ecmwf", "cirque", "gfs"),
            AccuracyStats.sortModels(models, AccuracyModelSort.BIAS).map { it.modelId },
        )

        val bars = AccuracyStats.buildHorizonBars(
            listOf(
                HorizonAccuracy(24, 4.0, 8.0, 6.0, 50.0),
                HorizonAccuracy(72, 6.0, 12.0, 9.0, 50.0),
            ),
        )
        assertEquals(2, bars.size)
        assertEquals(1.0f, bars[1].rawNwpFraction, 1e-5f)
        assertEquals(0.5f, bars[1].cirqueFraction, 1e-5f)
        assertTrue(bars[0].cirqueFraction < bars[0].rawNwpFraction)
    }
}
