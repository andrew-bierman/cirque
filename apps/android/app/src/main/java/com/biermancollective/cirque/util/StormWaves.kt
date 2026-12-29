package com.biermancollective.cirque.util

import com.biermancollective.cirque.model.HourlyPoint
import java.time.DateTimeException
import java.time.LocalDateTime
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlin.math.roundToInt
import kotlin.math.roundToLong

/** How far ahead the hourly view looks, mirroring `FORECAST_HORIZONS` on Web. */
enum class ForecastHorizon(val label: String, val hours: Int, val spokenLabel: String) {
    HOURS_24("24h", 24, "Next 24 hours"),
    HOURS_48("48h", 48, "Next 48 hours"),
    HOURS_72("72h", 72, "Next 72 hours"),
    DAYS_7("7d", 168, "Next 7 days");

    companion object {
        /** The shortest horizon that shows the hour at [index]. */
        fun covering(index: Int): ForecastHorizon =
            entries.firstOrNull { index < it.hours } ?: DAYS_7

        /**
         * The horizons worth offering for [hourCount] hours: each one adds at least one hour to
         * the one before. This always includes the horizon that [covering] gives for the last hour.
         */
        fun available(hourCount: Int): List<ForecastHorizon> {
            val longest = covering((hourCount - 1).coerceAtLeast(0))
            return entries.filter { it <= longest }
        }
    }
}

data class StormWave(
    val id: String,
    /** 1-based display index among upcoming waves. */
    val index: Int,
    val startIndex: Int,
    val endIndex: Int,
    val peakIndex: Int,
    val startTime: String,
    val endTime: String,
    val peakTime: String,
    val durationHours: Int,
    val totalSnowCm: Double,
    val totalP10Cm: Double,
    val totalP90Cm: Double,
    val peakRateCmHr: Double,
    val avgSlr: Double,
    val maxGustKph: Double,
    /** 0 when no hour of the wave has a snow line, as on Web. */
    val minSnowLineM: Int,
    val maxSnowLineM: Int,
    val requiredHorizon: ForecastHorizon,
    val windowLabel: String,
)

/**
 * Finds the snowfall waves in an hourly forecast, mirroring `extractStormWaves` on Web:
 * lulls of up to two hours are bridged and trace flurries under 2 cm are left out.
 */
object StormWaves {
    /** Minimum hourly snowfall (cm/hr) that counts as active snow. */
    private const val ACTIVE_SNOW_THRESHOLD_CM_HR = 0.4

    /** Most quiet hours in a row bridged inside a single wave. */
    private const val MAX_BRIDGE_GAP_HOURS = 2

    /** Minimum total (cm) for a wave to be shown. */
    private const val MIN_WAVE_TOTAL_CM = 2.0

    private const val DEFAULT_MAX_WAVES = 3

    /** Length of `2026-12-10T06:00`, the part of an API time before seconds and offset. */
    private const val WALL_CLOCK_LENGTH = 16

    private val weekday = DateTimeFormatter.ofPattern("EEE", Locale.US)

    fun extract(hourly: List<HourlyPoint>, maxWaves: Int = DEFAULT_MAX_WAVES): List<StormWave> {
        if (hourly.isEmpty() || maxWaves <= 0) return emptyList()

        val waves = mutableListOf<StormWave>()
        for (segment in snowSegments(hourly)) {
            val wave = summarize(hourly, segment, index = waves.size + 1) ?: continue
            waves += wave
            if (waves.size >= maxWaves) break
        }
        return waves
    }

    private fun snowSegments(hourly: List<HourlyPoint>): List<IntRange> {
        val segments = mutableListOf<IntRange>()
        var start = -1
        var lastSnow = -1
        hourly.forEachIndexed { i, point ->
            if (point.snowfallCm.finiteOrZero() >= ACTIVE_SNOW_THRESHOLD_CM_HR) {
                if (start == -1) start = i
                lastSnow = i
            } else if (start != -1 && i - lastSnow > MAX_BRIDGE_GAP_HOURS) {
                segments += start..lastSnow
                start = -1
                lastSnow = -1
            }
        }
        if (start != -1) segments += start..lastSnow
        return segments
    }

    private fun summarize(hourly: List<HourlyPoint>, segment: IntRange, index: Int): StormWave? {
        var totalSnowCm = 0.0
        var totalP10Cm = 0.0
        var totalP90Cm = 0.0
        var peakIndex = segment.first
        var peakRateCmHr = -1.0
        var weightedSlrSum = 0.0
        var maxGustKph = 0.0
        var minSnowLineM = Double.POSITIVE_INFINITY
        var maxSnowLineM = Double.NEGATIVE_INFINITY

        for (i in segment) {
            val point = hourly[i]
            val snowfallCm = point.snowfallCm.finiteOrZero()
            totalSnowCm += snowfallCm
            totalP10Cm += point.snowP10Cm.finiteOrZero()
            totalP90Cm += point.snowP90Cm.finiteOrZero()
            if (snowfallCm > peakRateCmHr) {
                peakRateCmHr = snowfallCm
                peakIndex = i
            }
            val slr = point.slr.finiteOrZero()
            if (snowfallCm > 0 && slr > 0) weightedSlrSum += snowfallCm * slr
            maxGustKph = maxOf(maxGustKph, point.windGustKph.finiteOrZero())
            if (point.snowLineM.isFinite()) {
                minSnowLineM = minOf(minSnowLineM, point.snowLineM)
                maxSnowLineM = maxOf(maxSnowLineM, point.snowLineM)
            }
        }

        if (totalSnowCm < MIN_WAVE_TOTAL_CM) return null

        val start = hourly[segment.first]
        val end = hourly[segment.last]
        val peak = hourly[peakIndex]
        val avgSlr = if (weightedSlrSum > 0) weightedSlrSum / totalSnowCm else peak.slr.finiteOrZero()

        return StormWave(
            id = "${start.time}_${end.time}",
            index = index,
            startIndex = segment.first,
            endIndex = segment.last,
            peakIndex = peakIndex,
            startTime = start.time,
            endTime = end.time,
            peakTime = peak.time,
            durationHours = segment.last - segment.first + 1,
            totalSnowCm = round1(totalSnowCm),
            totalP10Cm = round1(totalP10Cm),
            totalP90Cm = round1(totalP90Cm),
            peakRateCmHr = round1(peakRateCmHr),
            avgSlr = round1(avgSlr),
            maxGustKph = round1(maxGustKph),
            minSnowLineM = if (minSnowLineM.isFinite()) minSnowLineM.roundToInt() else 0,
            maxSnowLineM = if (maxSnowLineM.isFinite()) maxSnowLineM.roundToInt() else 0,
            requiredHorizon = ForecastHorizon.covering(segment.last),
            windowLabel = windowLabel(start.time, end.time, firstTime = hourly.first().time),
        )
    }

    /**
     * "Today 2p – 9p" or "Tue 2p – Wed 4a". API times are resort wall-clock times, with or
     * without the resort's offset, so the day and hour are read straight from the text.
     */
    private fun windowLabel(startTime: String, endTime: String, firstTime: String): String {
        val start = wallClock(startTime)
        val end = wallClock(endTime)
        val today = wallClock(firstTime)?.toLocalDate()

        val startHour = CirqueUnits.formatShortHour(startTime)
        val startLabel = when {
            start == null -> startHour
            start.toLocalDate() == today -> "Today $startHour"
            else -> "${start.format(weekday)} $startHour"
        }
        // Also true for the two 1 AM hours of a DST fall-back, where "1a – 1a" would say nothing.
        if (startTime == endTime || (start != null && start == end)) return startLabel

        val endHour = CirqueUnits.formatShortHour(endTime)
        val endLabel = if (end == null || end.toLocalDate() == start?.toLocalDate()) {
            endHour
        } else {
            "${end.format(weekday)} $endHour"
        }
        return "$startLabel – $endLabel"
    }

    private fun wallClock(isoTime: String): LocalDateTime? = try {
        LocalDateTime.parse(isoTime.take(WALL_CLOCK_LENGTH))
    } catch (_: DateTimeException) {
        null
    }

    private fun Double.finiteOrZero(): Double = if (isFinite()) this else 0.0

    /** Rounds halves up, like `Math.round` on Web. */
    private fun round1(value: Double): Double = (value * 10).roundToLong() / 10.0
}
