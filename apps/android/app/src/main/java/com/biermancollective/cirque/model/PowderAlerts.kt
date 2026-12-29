package com.biermancollective.cirque.model

import com.biermancollective.cirque.util.CirqueTime
import com.biermancollective.cirque.util.CirqueUnits
import com.biermancollective.cirque.util.UnitSystem
import kotlinx.serialization.Serializable
import java.util.Locale
import java.util.UUID

/** Curated one-tap storm alert presets matching Apple's `PowderAlertPreset`. */
enum class PowderAlertPreset(
    val title: String,
    val minSnow24hCm: Double,
    val minPowderScore: Double,
) {
    POWDER_DAY(
        title = "Powder Day",
        minSnow24hCm = 15.0,
        minPowderScore = 7.5,
    ),
    DEEP_STORM(
        title = "Deep Storm",
        minSnow24hCm = 30.0,
        minPowderScore = 8.5,
    ),
    SUMMIT_WATCH(
        title = "Summit Watch",
        minSnow24hCm = 20.0,
        minPowderScore = 8.0,
    ),
    FRESH_REFILL(
        title = "Fresh Refill",
        minSnow24hCm = 7.5,
        minPowderScore = 6.5,
    ),
    ;

    fun summary(unitSystem: UnitSystem): String {
        val snow = CirqueUnits.formatSnow(minSnow24hCm, unitSystem, decimals = 0)
        return "≥ $snow • ${String.format(Locale.US, "%.1f", minPowderScore)}+"
    }

    fun matches(minSnow24hCm: Double, minPowderScore: Double): Boolean =
        this.minSnow24hCm == minSnow24hCm && this.minPowderScore == minPowderScore

    fun toRule(
        id: String = UUID.randomUUID().toString(),
        resortSlug: String? = null,
    ): PowderAlertRule = PowderAlertRule(
        id = id,
        resortSlug = resortSlug,
        minSnow24hCm = minSnow24hCm,
        minPowderScore = minPowderScore,
    )
}

/** Mirrors `PowderAlertRuleSchema` in `packages/contracts`; evaluated against mid-mountain forecasts. */
@Serializable
data class PowderAlertRule(
    val id: String,
    /** `null` watches every tracked resort. */
    val resortSlug: String? = null,
    val minSnow24hCm: Double = DEFAULT_MIN_SNOW_24H_CM,
    val minPowderScore: Double = DEFAULT_MIN_POWDER_SCORE,
    val isEnabled: Boolean = true,
) {
    /** Same bounds as `PowderAlertRuleSchema` in `packages/contracts`. */
    fun isValid(): Boolean =
        id.isNotEmpty() && id.length <= MAX_ID_LENGTH &&
            (resortSlug == null || resortSlug.isNotEmpty()) &&
            minSnow24hCm.isFinite() && minSnow24hCm in 0.0..MAX_SNOW_CM &&
            minPowderScore.isFinite() && minPowderScore in 0.0..10.0

    fun matches(item: CompareResortItem): Boolean =
        isEnabled &&
            (resortSlug == null || resortSlug == item.slug) &&
            item.snow24h.p50Cm >= minSnow24hCm &&
            item.powderScore >= minPowderScore

    companion object {
        const val DEFAULT_MIN_SNOW_24H_CM = 15.0
        const val DEFAULT_MIN_POWDER_SCORE = 7.5
        const val MAX_RULES = 20
        const val MAX_ID_LENGTH = 64
        const val MAX_SNOW_CM = 200.0
    }
}

/** Resorts meeting at least one enabled rule. Each resort appears once, snowiest first. */
fun evaluatePowderAlerts(
    items: List<CompareResortItem>,
    rules: List<PowderAlertRule>,
): List<CompareResortItem> = items
    .filter { item -> rules.any { it.matches(item) } }
    .sortedWith(
        compareByDescending<CompareResortItem> { it.snow24h.p50Cm }
            .thenByDescending { it.powderScore },
    )

/** Clamps over-max snowfall, drops other invalid rules and keeps the first [PowderAlertRule.MAX_RULES], like `migrateUserState` on Web. */
fun sanitizePowderAlertRules(rules: List<PowderAlertRule>): List<PowderAlertRule> =
    rules
        .map { rule ->
            // Stored snowfall above the maximum is clamped, not dropped; negative/non-finite is dropped.
            if (rule.minSnow24hCm.isFinite() && rule.minSnow24hCm > PowderAlertRule.MAX_SNOW_CM) {
                rule.copy(minSnow24hCm = PowderAlertRule.MAX_SNOW_CM)
            } else {
                rule
            }
        }
        .filter { it.isValid() }
        .take(PowderAlertRule.MAX_RULES)

/**
 * Resorts to check: dashboard leaders plus any Compare results loaded this session
 * (the newer forecast wins on a shared slug, else Compare), mirroring `mergeDashboardResorts` on Web.
 * Web's compare feed covers the whole catalog on the dashboard; Android only fetches
 * Compare when that tab is opened, so before then it checks the dashboard leaders alone.
 */
fun mergeAlertResorts(
    leaders: List<CompareResortItem>,
    compareItems: List<CompareResortItem>,
): List<CompareResortItem> =
    (leaders + compareItems).groupBy { it.slug }.values.map { newestForecast(it.asReversed()) }

/** The first of the rows with the latest forecast. A row that does not say when it was made is oldest. */
internal fun newestForecast(rows: List<CompareResortItem>): CompareResortItem =
    rows.maxBy { CirqueTime.parse(it.generatedAt) ?: Long.MIN_VALUE }
