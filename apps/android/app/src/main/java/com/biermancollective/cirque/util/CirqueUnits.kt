package com.biermancollective.cirque.util

import com.biermancollective.cirque.model.SnowRange
import java.math.RoundingMode
import java.text.DecimalFormat
import java.text.DecimalFormatSymbols
import java.text.NumberFormat
import java.util.Locale
import kotlin.math.roundToInt

enum class UnitSystem(val key: String, val label: String) {
    IMPERIAL("imperial", "Imperial (°F, in, mph, ft)"),
    METRIC("metric", "Metric (°C, cm, km/h, m)");

    companion object {
        fun fromKey(key: String?): UnitSystem =
            entries.firstOrNull { it.key == key } ?: IMPERIAL
    }
}

enum class ThemePreference(val key: String, val label: String) {
    SYSTEM("system", "System"),
    LIGHT("light", "Light"),
    DARK("dark", "Dark");

    companion object {
        fun fromKey(key: String?): ThemePreference =
            entries.firstOrNull { it.key == key } ?: SYSTEM
    }
}

object CirqueUnits {
    private val integerFormatter = object : ThreadLocal<NumberFormat>() {
        override fun initialValue(): NumberFormat = NumberFormat.getIntegerInstance(Locale.US)
    }

    private fun createFixedFormatter(pattern: String): DecimalFormat =
        DecimalFormat(pattern, DecimalFormatSymbols(Locale.US)).apply {
            roundingMode = RoundingMode.HALF_UP
        }

    private val fixed0Formatter = object : ThreadLocal<DecimalFormat>() {
        override fun initialValue(): DecimalFormat = createFixedFormatter("0")
    }

    private val fixed1Formatter = object : ThreadLocal<DecimalFormat>() {
        override fun initialValue(): DecimalFormat = createFixedFormatter("0.0")
    }

    private val fixed2Formatter = object : ThreadLocal<DecimalFormat>() {
        override fun initialValue(): DecimalFormat = createFixedFormatter("0.00")
    }

    private fun formatFixed(value: Double, decimals: Int): String {
        if (!value.isFinite()) {
            return String.format(Locale.US, "%.${decimals}f", value)
        }
        return when (decimals) {
            0 -> (fixed0Formatter.get() ?: createFixedFormatter("0")).format(value)
            1 -> (fixed1Formatter.get() ?: createFixedFormatter("0.0")).format(value)
            2 -> (fixed2Formatter.get() ?: createFixedFormatter("0.00")).format(value)
            else -> String.format(Locale.US, "%.${decimals}f", value)
        }
    }

    fun cmToInches(cm: Double): Double = cm / 2.54

    fun inchesToCm(inches: Double): Double = inches * 2.54

    fun celsiusToFahrenheit(celsius: Double): Double = celsius * 9.0 / 5.0 + 32.0

    fun kphToMph(kph: Double): Double = kph * 0.621371

    fun metersToFeet(meters: Double): Double = meters * 3.28084

    fun snowValue(cm: Double, unit: UnitSystem): Double = when (unit) {
        UnitSystem.IMPERIAL -> cmToInches(cm)
        UnitSystem.METRIC -> cm
    }

    fun snowUnitLabel(unit: UnitSystem): String = when (unit) {
        UnitSystem.IMPERIAL -> "in"
        UnitSystem.METRIC -> "cm"
    }

    fun formatSnow(cm: Double, unit: UnitSystem, decimals: Int = 1): String {
        val formatted = formatFixed(snowValue(cm, unit), decimals)
        return when (unit) {
            UnitSystem.IMPERIAL -> "$formatted\""
            UnitSystem.METRIC -> "$formatted cm"
        }
    }

    fun formatSnowRange(range: SnowRange, unit: UnitSystem): String {
        val low = snowValue(range.p10Cm, unit).roundToInt()
        val high = snowValue(range.p90Cm, unit).roundToInt()
        return when (unit) {
            UnitSystem.IMPERIAL -> "$low–$high\""
            UnitSystem.METRIC -> "$low–$high cm"
        }
    }

    fun formatTemp(tempC: Double, unit: UnitSystem): String = when (unit) {
        UnitSystem.IMPERIAL -> "${celsiusToFahrenheit(tempC).roundToInt()}°F"
        UnitSystem.METRIC -> "${tempC.roundToInt()}°C"
    }

    fun formatWind(windKph: Double, unit: UnitSystem): String = when (unit) {
        UnitSystem.IMPERIAL -> "${kphToMph(windKph).roundToInt()} mph"
        UnitSystem.METRIC -> "${windKph.roundToInt()} km/h"
    }

    fun formatElevation(meters: Double, unit: UnitSystem): String {
        val formatter = integerFormatter.get() ?: NumberFormat.getIntegerInstance(Locale.US)
        return when (unit) {
            UnitSystem.IMPERIAL -> "${formatter.format(metersToFeet(meters).roundToInt())} ft"
            UnitSystem.METRIC -> "${formatter.format(meters.roundToInt())} m"
        }
    }

    fun formatPrecip(mm: Double, unit: UnitSystem): String = when (unit) {
        UnitSystem.IMPERIAL -> "${formatFixed(mm / 25.4, 2)} in"
        UnitSystem.METRIC -> "${formatFixed(mm, 1)} mm"
    }

    fun formatUnitPreview(unit: UnitSystem): String =
        "Preview: ${formatSnow(30.48, unit)} · ${formatTemp(-10.0, unit)} · " +
            "${formatWind(40.0, unit)} · ${formatElevation(3000.0, unit)}"

    fun formatShortHour(isoTime: String): String {
        val tIndex = isoTime.indexOf('T')
        if (tIndex < 0 || isoTime.length - tIndex - 1 < 5) return isoTime
        val c0 = isoTime[tIndex + 1]
        val c1 = isoTime[tIndex + 2]
        val hh = if (c0 in '0'..'9' && c1 in '0'..'9') {
            (c0 - '0') * 10 + (c1 - '0')
        } else {
            isoTime.substring(tIndex + 1, tIndex + 3).toIntOrNull()
                ?: return isoTime.substring(tIndex + 1, tIndex + 6)
        }
        return when {
            hh == 0 -> "12a"
            hh < 12 -> "${hh}a"
            hh == 12 -> "12p"
            else -> "${hh - 12}p"
        }
    }
}
