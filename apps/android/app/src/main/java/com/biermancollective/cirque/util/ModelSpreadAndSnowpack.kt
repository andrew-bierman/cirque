package com.biermancollective.cirque.util

import com.biermancollective.cirque.model.DailySummary
import com.biermancollective.cirque.model.ModelBreakdown
import com.biermancollective.cirque.model.SnotelObservation
import kotlin.math.max
import kotlin.math.roundToInt

enum class ConsensusSpreadLevel(val label: String) {
    TIGHT("Tight consensus"),
    MODERATE("Moderate spread"),
    WIDE("Wide spread"),
}

data class ModelSpreadSummary(
    val min24hCm: Double,
    val max24hCm: Double,
    val spread24hCm: Double,
    val min7dCm: Double,
    val max7dCm: Double,
    val maxBar24hCm: Double,
    val level: ConsensusSpreadLevel,
)

enum class DailyWindHoldBadge(val label: String) {
    HIGH("High wind risk"),
    MODERATE("Breezy ridge"),
}

enum class SnowpackDensityClass(val label: String) {
    LIGHT("Light pack"),
    SETTLED("Settled pack"),
    DENSE("Dense pack"),
}

data class StationSnowpackInsight(
    val densityPct: Int?,
    val densityClass: SnowpackDensityClass?,
    val recent24hSharePct: Int?,
)

object ModelSpreadAndSnowpack {
    private const val MIN_VALID_DENSITY_PCT = 3.0
    private const val MAX_VALID_DENSITY_PCT = 65.0
    private const val HIGH_WIND_GUST_KPH = 56.0
    private const val MODERATE_WIND_GUST_KPH = 40.0

    fun summarizeModelSpread(models: List<ModelBreakdown>): ModelSpreadSummary? {
        if (models.isEmpty()) return null
        val first = models[0]
        var min24 = first.snow24hCm
        var max24 = first.snow24hCm
        var min7 = first.snow7dCm
        var max7 = first.snow7dCm
        for (i in 1 until models.size) {
            val model = models[i]
            val s24 = model.snow24hCm
            val s7 = model.snow7dCm
            if (s24 < min24) min24 = s24
            if (s24 > max24) max24 = s24
            if (s7 < min7) min7 = s7
            if (s7 > max7) max7 = s7
        }
        val spread24 = max(0.0, max24 - min24)
        val level = when {
            spread24 <= 5.0 -> ConsensusSpreadLevel.TIGHT
            spread24 <= 12.0 -> ConsensusSpreadLevel.MODERATE
            else -> ConsensusSpreadLevel.WIDE
        }
        return ModelSpreadSummary(
            min24hCm = min24,
            max24hCm = max24,
            spread24hCm = spread24,
            min7dCm = min7,
            max7dCm = max7,
            maxBar24hCm = max(1.0, max24),
            level = level,
        )
    }

    fun windHoldBadge(day: DailySummary): DailyWindHoldBadge? = when {
        day.gustMaxKph >= HIGH_WIND_GUST_KPH -> DailyWindHoldBadge.HIGH
        day.gustMaxKph >= MODERATE_WIND_GUST_KPH -> DailyWindHoldBadge.MODERATE
        else -> null
    }

    fun deriveSnowpackInsight(station: SnotelObservation): StationSnowpackInsight {
        val missingFields = station.missing
        val hasDepth = station.snowDepthCm > 0.0 && station.snowDepthCm.isFinite()
        val hasSwe = "sweMm" !in missingFields && station.sweMm > 0.0 && station.sweMm.isFinite()

        val rawDensity = if (hasDepth && hasSwe) {
            (station.sweMm / station.snowDepthCm) * 10.0
        } else {
            null
        }
        val validDensity = rawDensity?.takeIf {
            it.isFinite() && it in MIN_VALID_DENSITY_PCT..MAX_VALID_DENSITY_PCT
        }
        val densityPct = validDensity?.roundToInt()
        val densityClass = densityPct?.let { pct ->
            when {
                pct < 22 -> SnowpackDensityClass.LIGHT
                pct <= 33 -> SnowpackDensityClass.SETTLED
                else -> SnowpackDensityClass.DENSE
            }
        }

        val hasSnow24 = "snow24hCm" !in missingFields && station.snow24hCm >= 0.0 && station.snow24hCm.isFinite()
        val hasSnow72 = "snow72hCm" !in missingFields && station.snow72hCm > 0.0 && station.snow72hCm.isFinite()
        val recent24hSharePct = if (hasSnow24 && hasSnow72 && station.snow24hCm <= station.snow72hCm * 1.05) {
            ((station.snow24hCm / station.snow72hCm) * 100.0).roundToInt().coerceIn(0, 100)
        } else {
            null
        }

        return StationSnowpackInsight(
            densityPct = densityPct,
            densityClass = densityClass,
            recent24hSharePct = recent24hSharePct,
        )
    }
}
