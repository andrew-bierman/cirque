package com.biermancollective.cirque.util

import com.biermancollective.cirque.model.SnowRange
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
        val value = snowValue(cm, unit)
        val formatted = String.format(Locale.US, "%.${decimals}f", value)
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
        UnitSystem.IMPERIAL -> String.format(Locale.US, "%.2f in", mm / 25.4)
        UnitSystem.METRIC -> String.format(Locale.US, "%.1f mm", mm)
    }

    fun formatShortHour(isoTime: String): String {
        val timePart = isoTime.substringAfter("T", "")
        if (timePart.length < 5) return isoTime
        val hh = timePart.substring(0, 2).toIntOrNull() ?: return timePart.take(5)
        return when {
            hh == 0 -> "12a"
            hh < 12 -> "${hh}a"
            hh == 12 -> "12p"
            else -> "${hh - 12}p"
        }
    }
}
