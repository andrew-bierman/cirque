package com.biermancollective.cirque

import com.biermancollective.cirque.model.SnowRange
import com.biermancollective.cirque.util.ConfidenceTier
import com.biermancollective.cirque.util.SnowUncertaintySummary
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class SnowUncertaintySummaryTest {
    @Test
    fun highConfidenceTightRange() {
        val summary = SnowUncertaintySummary.from(
            SnowRange(p10Cm = 14.0, p50Cm = 18.0, p90Cm = 22.0),
            modelAgreementPct = 84.0,
        )
        assertEquals(ConfidenceTier.HIGH, summary.confidenceTier)
        assertEquals(8.0, summary.spreadCm, 0.01)
        assertTrue(summary.prob6InPct >= 70)
        assertTrue(summary.prob12InPct < 10)
    }

    @Test
    fun lowConfidenceWideSpread() {
        val summary = SnowUncertaintySummary.from(
            SnowRange(p10Cm = 4.0, p50Cm = 16.0, p90Cm = 34.0),
            modelAgreementPct = 45.0,
        )
        assertEquals(ConfidenceTier.LOW, summary.confidenceTier)
        assertEquals(30.0, summary.spreadCm, 0.01)
        assertTrue(summary.prob12InPct >= 10)
    }
}
