package com.biermancollective.cirque.util

import com.biermancollective.cirque.model.TrackRecordDay
import kotlin.math.abs
import kotlin.math.roundToInt

enum class TrackRecordOutcome(val label: String) {
    IN_RANGE("In range"),
    ABOVE_RANGE("Above p90"),
    BELOW_RANGE("Below p10"),
}

enum class TrackRecordBias(val label: String) {
    HIGH("Forecast high"),
    LOW("Forecast low"),
    BALANCED("Balanced"),
}

data class TrackRecordDayAnalysis(
    val day: TrackRecordDay,
    val outcome: TrackRecordOutcome,
    val deltaCm: Double,
    val absErrorCm: Double,
)

data class TrackRecordSummary(
    val totalDays: Int,
    val inRangeDays: Int,
    val hitRatePct: Int,
    val snowDays: Int,
    val snowDaysInRange: Int,
    val maeCm: Double,
    val biasCm: Double,
    val bias: TrackRecordBias,
    val days: List<TrackRecordDayAnalysis>,
)

object TrackRecordStats {
    private const val BALANCED_BIAS_THRESHOLD_CM = 1.0

    fun classify(day: TrackRecordDay): TrackRecordOutcome {
        if (day.isInRange) return TrackRecordOutcome.IN_RANGE
        return if (day.observedCm > day.p90Cm) {
            TrackRecordOutcome.ABOVE_RANGE
        } else {
            TrackRecordOutcome.BELOW_RANGE
        }
    }

    fun summarize(days: List<TrackRecordDay>): TrackRecordSummary? {
        if (days.isEmpty()) return null
        var inRangeDays = 0
        var snowDays = 0
        var snowDaysInRange = 0
        var sumAbsError = 0.0
        var sumSignedError = 0.0

        val analyzed = days.map { day ->
            val outcome = classify(day)
            val deltaCm = day.observedCm - day.p50Cm
            val absErrorCm = abs(deltaCm)
            if (outcome == TrackRecordOutcome.IN_RANGE) inRangeDays += 1
            if (day.isSnowDay) {
                snowDays += 1
                if (outcome == TrackRecordOutcome.IN_RANGE) snowDaysInRange += 1
            }
            sumAbsError += absErrorCm
            sumSignedError += (day.p50Cm - day.observedCm)
            TrackRecordDayAnalysis(
                day = day,
                outcome = outcome,
                deltaCm = deltaCm,
                absErrorCm = absErrorCm,
            )
        }

        val count = days.size
        val maeCm = sumAbsError / count
        val biasCm = sumSignedError / count
        val bias = when {
            biasCm >= BALANCED_BIAS_THRESHOLD_CM -> TrackRecordBias.HIGH
            biasCm <= -BALANCED_BIAS_THRESHOLD_CM -> TrackRecordBias.LOW
            else -> TrackRecordBias.BALANCED
        }
        val hitRatePct = ((inRangeDays.toDouble() / count.toDouble()) * 100.0).roundToInt()

        return TrackRecordSummary(
            totalDays = count,
            inRangeDays = inRangeDays,
            hitRatePct = hitRatePct,
            snowDays = snowDays,
            snowDaysInRange = snowDaysInRange,
            maeCm = maeCm,
            biasCm = biasCm,
            bias = bias,
            days = analyzed,
        )
    }

    fun formatSignedDelta(deltaCm: Double, unit: UnitSystem): String {
        val displayValue = CirqueUnits.snowValue(deltaCm, unit)
        if (abs(displayValue) < 0.05) {
            return if (unit == UnitSystem.IMPERIAL) "0.0\"" else "0.0 cm"
        }
        val sign = if (deltaCm > 0.0) "+" else "-"
        return "$sign${CirqueUnits.formatSnow(abs(deltaCm), unit)}"
    }
}
