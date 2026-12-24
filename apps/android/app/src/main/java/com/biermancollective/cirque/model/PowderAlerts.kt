package com.biermancollective.cirque.model

import kotlinx.serialization.Serializable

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
    fun matches(item: CompareResortItem): Boolean =
        isEnabled &&
            (resortSlug == null || resortSlug == item.slug) &&
            item.snow24h.p50Cm >= minSnow24hCm &&
            item.powderScore >= minPowderScore

    companion object {
        const val DEFAULT_MIN_SNOW_24H_CM = 15.0
        const val DEFAULT_MIN_POWDER_SCORE = 7.5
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
