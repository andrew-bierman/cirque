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
): List<CompareResortItem> {
    if (items.isEmpty() || rules.isEmpty()) return emptyList()

    var globalRules: MutableList<PowderAlertRule>? = null
    var rulesBySlug: HashMap<String, MutableList<PowderAlertRule>>? = null
    for (rule in rules) {
        if (!rule.isEnabled) continue
        val slug = rule.resortSlug
        if (slug == null) {
            (globalRules ?: ArrayList<PowderAlertRule>().also { globalRules = it }).add(rule)
        } else {
            val map = rulesBySlug ?: HashMap<String, MutableList<PowderAlertRule>>().also { rulesBySlug = it }
            map.getOrPut(slug) { ArrayList(2) }.add(rule)
        }
    }
    val activeGlobal = globalRules
    val activeBySlug = rulesBySlug
    if (activeGlobal == null && activeBySlug == null) return emptyList()

    val matched = ArrayList<CompareResortItem>()
    for (item in items) {
        val snow24 = item.snow24h.p50Cm
        val score = item.powderScore
        var isMatch = false
        if (activeGlobal != null) {
            for (rule in activeGlobal) {
                if (snow24 >= rule.minSnow24hCm && score >= rule.minPowderScore) {
                    isMatch = true
                    break
                }
            }
        }
        if (!isMatch && activeBySlug != null) {
            val slugRules = activeBySlug[item.slug]
            if (slugRules != null) {
                for (rule in slugRules) {
                    if (snow24 >= rule.minSnow24hCm && score >= rule.minPowderScore) {
                        isMatch = true
                        break
                    }
                }
            }
        }
        if (isMatch) {
            matched.add(item)
        }
    }
    if (matched.size <= 1) return matched
    matched.sortWith(
        compareByDescending<CompareResortItem> { it.snow24h.p50Cm }
            .thenByDescending { it.powderScore },
    )
    return matched
}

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
): List<CompareResortItem> {
    if (leaders.isEmpty() && compareItems.isEmpty()) return emptyList()
    val merged = LinkedHashMap<String, CompareResortItem>(leaders.size + compareItems.size)
    val timestamps = HashMap<String, Long>(leaders.size + compareItems.size)

    fun record(item: CompareResortItem) {
        val existing = merged[item.slug]
        if (existing == null) {
            merged[item.slug] = item
            return
        }
        val existingTs = timestamps.getOrPut(item.slug) {
            CirqueTime.parse(existing.generatedAt) ?: Long.MIN_VALUE
        }
        val incomingTs = CirqueTime.parse(item.generatedAt) ?: Long.MIN_VALUE
        // Equal timestamps prefer the later entry (e.g. Compare over Dashboard), matching newestForecast(asReversed()).
        if (incomingTs >= existingTs) {
            merged[item.slug] = item
            timestamps[item.slug] = incomingTs
        }
    }

    for (item in leaders) record(item)
    for (item in compareItems) record(item)
    return ArrayList(merged.values)
}

/** The first of the rows with the latest forecast. A row that does not say when it was made is oldest. */
internal fun newestForecast(rows: List<CompareResortItem>): CompareResortItem =
    rows.maxBy { CirqueTime.parse(it.generatedAt) ?: Long.MIN_VALUE }
