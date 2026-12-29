package com.biermancollective.cirque.util

import com.biermancollective.cirque.model.SnowRange
import kotlin.math.exp
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

enum class ConfidenceTier(val label: String) {
    HIGH("High confidence"),
    MODERATE("Moderate spread"),
    LOW("Wide spread"),
}

data class SnowUncertaintySummary(
    val p10Cm: Double,
    val p50Cm: Double,
    val p90Cm: Double,
    val spreadCm: Double,
    val confidenceTier: ConfidenceTier,
    val prob6InPct: Int,
    val prob12InPct: Int,
) {
    companion object {
        private const val SIX_INCHES_CM = 15.24
        private const val TWELVE_INCHES_CM = 30.48

        fun from(range: SnowRange, modelAgreementPct: Double): SnowUncertaintySummary {
            val safeP50 = if (range.p50Cm.isFinite()) max(0.0, range.p50Cm) else 0.0
            val safeP10 = if (range.p10Cm.isFinite()) max(0.0, min(range.p10Cm, safeP50)) else safeP50
            val safeP90 = if (range.p90Cm.isFinite()) max(safeP50, range.p90Cm) else safeP50
            val spread = ((max(0.0, safeP90 - safeP10)) * 10.0).roundToInt() / 10.0
            val agreement = if (modelAgreementPct.isFinite()) modelAgreementPct else 0.0

            val tier = when {
                (agreement >= 75.0 && spread <= 12.0) || (safeP50 < 2.0 && spread <= 5.0 && agreement >= 60.0) -> ConfidenceTier.HIGH
                agreement >= 55.0 && spread <= 25.0 -> ConfidenceTier.MODERATE
                else -> ConfidenceTier.LOW
            }

            return SnowUncertaintySummary(
                p10Cm = safeP10,
                p50Cm = safeP50,
                p90Cm = safeP90,
                spreadCm = spread,
                confidenceTier = tier,
                prob6InPct = (estimateExceedanceProbability(SIX_INCHES_CM, safeP10, safeP50, safeP90) * 100.0).roundToInt(),
                prob12InPct = (estimateExceedanceProbability(TWELVE_INCHES_CM, safeP10, safeP50, safeP90) * 100.0).roundToInt(),
            )
        }

        fun estimateExceedanceProbability(
            threshold: Double,
            p10: Double,
            p50: Double,
            p90: Double,
        ): Double {
            if (!threshold.isFinite() || !p50.isFinite()) return 0.0
            val safeP50 = max(0.0, p50)
            val safeP10 = if (p10.isFinite()) min(max(0.0, p10), safeP50) else safeP50
            val safeP90 = if (p90.isFinite()) max(safeP50, p90) else safeP50

            if (threshold <= 0.0) return 1.0
            if (safeP90 <= 0.0) return 0.0

            if (threshold <= safeP10) {
                if (threshold == safeP10) return 0.9
                val lowerScale = max(2.0, safeP50 - safeP10)
                return min(1.0, max(0.9, 1.0 - 0.1 * exp(-(safeP10 - threshold) / lowerScale)))
            }
            if (threshold <= safeP50) {
                val span = safeP50 - safeP10
                if (span <= 1e-9) return 0.5
                return min(0.9, max(0.5, 0.9 - 0.4 * ((threshold - safeP10) / span)))
            }
            if (threshold <= safeP90) {
                val span = safeP90 - safeP50
                if (span <= 1e-9) return 0.1
                return min(0.5, max(0.1, 0.5 - 0.4 * ((threshold - safeP50) / span)))
            }
            val upperScale = max(2.0, safeP90 - safeP50)
            return min(0.1, max(0.0, 0.1 * exp(-(threshold - safeP90) / upperScale)))
        }
    }
}
