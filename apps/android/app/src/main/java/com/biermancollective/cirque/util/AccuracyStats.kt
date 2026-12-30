package com.biermancollective.cirque.util

import com.biermancollective.cirque.model.HorizonAccuracy
import com.biermancollective.cirque.model.ModelMetric
import kotlin.math.abs
import kotlin.math.max

enum class AccuracyModelSort(val label: String) {
    MAE("Best MAE"),
    SKILL("Skill"),
    BIAS("Low Bias"),
}

data class HorizonComparisonBar(
    val horizon: HorizonAccuracy,
    val cirqueFraction: Float,
    val rawNwpFraction: Float,
)

object AccuracyStats {
    private val BY_MAE: Comparator<ModelMetric> =
        compareBy<ModelMetric> { it.maeCm }
            .thenByDescending { it.skillScoreVsRaw }
            .thenBy { it.displayName }

    private val BY_SKILL: Comparator<ModelMetric> =
        compareByDescending<ModelMetric> { it.skillScoreVsRaw }
            .thenBy { it.maeCm }
            .thenBy { it.displayName }

    private val BY_BIAS: Comparator<ModelMetric> =
        compareBy<ModelMetric> { abs(it.biasCm) }
            .thenBy { it.maeCm }
            .thenBy { it.displayName }

    fun sortModels(
        models: List<ModelMetric>,
        sortBy: AccuracyModelSort,
    ): List<ModelMetric> {
        if (models.size <= 1) return models.toList()
        return when (sortBy) {
            AccuracyModelSort.MAE -> models.sortedWith(BY_MAE)
            AccuracyModelSort.SKILL -> models.sortedWith(BY_SKILL)
            AccuracyModelSort.BIAS -> models.sortedWith(BY_BIAS)
        }
    }

    fun buildHorizonBars(horizons: List<HorizonAccuracy>): List<HorizonComparisonBar> {
        if (horizons.isEmpty()) return emptyList()
        val scaleCm = horizons.maxOf { max(it.cirqueMaeCm, it.rawNwpMaeCm) }.coerceAtLeast(1.0)
        return horizons.map { horizon ->
            HorizonComparisonBar(
                horizon = horizon,
                cirqueFraction = (horizon.cirqueMaeCm / scaleCm).toFloat().coerceIn(0f, 1f),
                rawNwpFraction = (horizon.rawNwpMaeCm / scaleCm).toFloat().coerceIn(0f, 1f),
            )
        }
    }
}
