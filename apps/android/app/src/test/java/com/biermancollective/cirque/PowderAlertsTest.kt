package com.biermancollective.cirque

import com.biermancollective.cirque.model.CompareResortItem
import com.biermancollective.cirque.model.PowderAlertRule
import com.biermancollective.cirque.model.SnowRange
import com.biermancollective.cirque.model.evaluatePowderAlerts
import org.junit.Assert.assertEquals
import org.junit.Test

class PowderAlertsTest {
    private fun item(slug: String, snowCm: Double, score: Double) = CompareResortItem(
        slug = slug,
        name = slug,
        region = "Utah",
        country = "US",
        midElevationM = 2900.0,
        snow24h = SnowRange(0.0, snowCm, 60.0),
        snow48h = SnowRange(0.0, snowCm, 60.0),
        snow7d = SnowRange(0.0, snowCm, 60.0),
        avgSlr24h = 14.0,
        powderScore = score,
        confidencePct = 85.0,
        currentTempC = -7.0,
        windHoldRisk = "low",
    )

    private val items = listOf(
        item("at-threshold", 15.0, 7.5),
        item("deep", 30.0, 9.0),
        item("deep-but-poor", 40.0, 7.4),
        item("great-but-thin", 14.9, 9.5),
    )

    private fun matchedSlugs(vararg rules: PowderAlertRule): List<String> =
        evaluatePowderAlerts(items, rules.toList()).map { it.slug }

    @Test
    fun requiresBothThresholdsInclusivelyAndSortsSnowiestFirst() {
        assertEquals(listOf("deep", "at-threshold"), matchedSlugs(PowderAlertRule(id = "any")))
    }

    @Test
    fun respectsResortScopeAndEnabledState() {
        assertEquals(
            listOf("deep"),
            matchedSlugs(PowderAlertRule(id = "deep", resortSlug = "deep")),
        )
        assertEquals(
            emptyList<String>(),
            matchedSlugs(PowderAlertRule(id = "off", isEnabled = false)),
        )
        assertEquals(emptyList<String>(), matchedSlugs())
    }

    @Test
    fun listsAResortOnceWhenSeveralRulesMatch() {
        assertEquals(
            listOf("deep", "at-threshold"),
            matchedSlugs(
                PowderAlertRule(id = "any"),
                PowderAlertRule(id = "deep", resortSlug = "deep"),
            ),
        )
    }
}
