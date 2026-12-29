package com.biermancollective.cirque

import com.biermancollective.cirque.model.CompareResortItem
import com.biermancollective.cirque.model.PowderAlertPreset
import com.biermancollective.cirque.model.PowderAlertRule
import com.biermancollective.cirque.model.SnowRange
import com.biermancollective.cirque.model.evaluatePowderAlerts
import com.biermancollective.cirque.model.mergeAlertResorts
import com.biermancollective.cirque.model.sanitizePowderAlertRules
import com.biermancollective.cirque.util.UnitSystem
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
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

    @Test
    fun alertsCheckDashboardLeadersMergedWithLoadedCompareItems() {
        val leaders = listOf(item("deep", 30.0, 9.0), item("shared", 5.0, 5.0))
        val compare = listOf(item("shared", 25.0, 8.0), item("catalog-only", 35.0, 9.0))
        val merged = mergeAlertResorts(leaders, compare)
        assertEquals(listOf("deep", "shared", "catalog-only"), merged.map { it.slug })
        assertEquals(
            listOf("catalog-only", "deep", "shared"),
            evaluatePowderAlerts(merged, listOf(PowderAlertRule(id = "any"))).map { it.slug },
        )
        assertEquals(
            listOf("catalog-only"),
            evaluatePowderAlerts(merged, listOf(PowderAlertRule(id = "r", resortSlug = "catalog-only")))
                .map { it.slug },
        )
    }

    @Test
    fun validatesRulesWithTheContractBounds() {
        assertTrue(PowderAlertRule(id = "x".repeat(64), minSnow24hCm = 200.0, minPowderScore = 10.0).isValid())
        assertFalse(PowderAlertRule(id = "").isValid())
        assertFalse(PowderAlertRule(id = "x".repeat(65)).isValid())
        assertFalse(PowderAlertRule(id = "a", minSnow24hCm = 200.1).isValid())
        assertFalse(PowderAlertRule(id = "a", minSnow24hCm = Double.NaN).isValid())
        assertFalse(PowderAlertRule(id = "a", minPowderScore = -0.1).isValid())
        assertFalse(PowderAlertRule(id = "a", resortSlug = "").isValid())
        assertEquals(
            PowderAlertRule.MAX_RULES,
            sanitizePowderAlertRules(List(25) { PowderAlertRule(id = "r$it") }).size,
        )
    }

    @Test
    fun sanitizeClampsOverMaxSnowfallButDropsNegativeAndNonFinite() {
        val kept = sanitizePowderAlertRules(
            listOf(
                PowderAlertRule(id = "a", minSnow24hCm = 250.0),
                PowderAlertRule(id = "b", minSnow24hCm = 200.1),
                PowderAlertRule(id = "c", minSnow24hCm = -1.0),
                PowderAlertRule(id = "d", minSnow24hCm = Double.NaN),
                PowderAlertRule(id = "e", minSnow24hCm = Double.POSITIVE_INFINITY),
                PowderAlertRule(id = "f", minPowderScore = 10.1),
            ),
        )
        assertEquals(listOf("a", "b"), kept.map { it.id })
        assertEquals(listOf(200.0, 200.0), kept.map { it.minSnow24hCm })
    }

    @Test
    fun presetsFormatSummariesMatchThresholdsAndBuildValidRules() {
        assertEquals(4, PowderAlertPreset.entries.size)
        assertTrue(PowderAlertPreset.POWDER_DAY.matches(15.0, 7.5))
        assertFalse(PowderAlertPreset.DEEP_STORM.matches(15.0, 7.5))
        assertEquals("≥ 30 cm • 8.5+", PowderAlertPreset.DEEP_STORM.summary(UnitSystem.METRIC))
        assertEquals("≥ 12\" • 8.5+", PowderAlertPreset.DEEP_STORM.summary(UnitSystem.IMPERIAL))

        PowderAlertPreset.entries.forEach { preset ->
            val rule = preset.toRule(id = "preset-${preset.name}", resortSlug = "alta")
            assertTrue(rule.isValid())
            assertEquals(preset.minSnow24hCm, rule.minSnow24hCm, 0.0)
            assertEquals(preset.minPowderScore, rule.minPowderScore, 0.0)
            assertEquals("alta", rule.resortSlug)
        }
    }
}
