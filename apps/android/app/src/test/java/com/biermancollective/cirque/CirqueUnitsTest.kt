package com.biermancollective.cirque

import com.biermancollective.cirque.model.SeasonMode
import com.biermancollective.cirque.model.SnowRange
import com.biermancollective.cirque.util.CirqueUnits
import com.biermancollective.cirque.util.ThemePreference
import com.biermancollective.cirque.util.UnitSystem
import org.junit.Assert.assertEquals
import org.junit.Test

class CirqueUnitsTest {
    @Test
    fun convertsLengthsTemperaturesWindAndElevation() {
        assertEquals(10.0, CirqueUnits.cmToInches(25.4), 0.001)
        assertEquals(25.4, CirqueUnits.inchesToCm(10.0), 0.001)
        assertEquals(32.0, CirqueUnits.celsiusToFahrenheit(0.0), 0.001)
        assertEquals(14.0, CirqueUnits.celsiusToFahrenheit(-10.0), 0.001)
        assertEquals(62.1371, CirqueUnits.kphToMph(100.0), 0.001)
        assertEquals(3280.84, CirqueUnits.metersToFeet(1000.0), 0.01)
    }

    @Test
    fun formatsSnowAndRangesInImperialAndMetric() {
        val range = SnowRange(p10Cm = 15.24, p50Cm = 25.4, p90Cm = 38.1)

        assertEquals(10.0, CirqueUnits.snowValue(25.4, UnitSystem.IMPERIAL), 0.001)
        assertEquals(25.4, CirqueUnits.snowValue(25.4, UnitSystem.METRIC), 0.001)
        assertEquals("in", CirqueUnits.snowUnitLabel(UnitSystem.IMPERIAL))
        assertEquals("cm", CirqueUnits.snowUnitLabel(UnitSystem.METRIC))

        assertEquals("10.0\"", CirqueUnits.formatSnow(25.4, UnitSystem.IMPERIAL))
        assertEquals("25.4 cm", CirqueUnits.formatSnow(25.4, UnitSystem.METRIC))

        assertEquals("6–15\"", CirqueUnits.formatSnowRange(range, UnitSystem.IMPERIAL))
        assertEquals("15–38 cm", CirqueUnits.formatSnowRange(range, UnitSystem.METRIC))
    }

    @Test
    fun formatsTemperatureWindElevationAndPrecipitationInBothSystems() {
        assertEquals("14°F", CirqueUnits.formatTemp(-10.0, UnitSystem.IMPERIAL))
        assertEquals("-10°C", CirqueUnits.formatTemp(-10.0, UnitSystem.METRIC))

        assertEquals("31 mph", CirqueUnits.formatWind(50.0, UnitSystem.IMPERIAL))
        assertEquals("50 km/h", CirqueUnits.formatWind(50.0, UnitSystem.METRIC))

        assertEquals("9,843 ft", CirqueUnits.formatElevation(3000.0, UnitSystem.IMPERIAL))
        assertEquals("3,000 m", CirqueUnits.formatElevation(3000.0, UnitSystem.METRIC))

        assertEquals("1.00 in", CirqueUnits.formatPrecip(25.4, UnitSystem.IMPERIAL))
        assertEquals("12.3 mm", CirqueUnits.formatPrecip(12.34, UnitSystem.METRIC))
    }

    @Test
    fun formatsShortHoursAndFallbacks() {
        assertEquals("12a", CirqueUnits.formatShortHour("2026-12-19T00:00:00Z"))
        assertEquals("7a", CirqueUnits.formatShortHour("2026-12-19T07:30:00Z"))
        assertEquals("12p", CirqueUnits.formatShortHour("2026-12-19T12:00:00Z"))
        assertEquals("6p", CirqueUnits.formatShortHour("2026-12-19T18:00:00Z"))
        assertEquals("11p", CirqueUnits.formatShortHour("2026-12-19T23:00:00-07:00"))
        assertEquals("short", CirqueUnits.formatShortHour("short"))
        assertEquals("xx:00", CirqueUnits.formatShortHour("2026-12-19Txx:00:00Z"))
    }

    @Test
    fun resolvesPreferenceKeysWithSafeDefaults() {
        assertEquals(UnitSystem.IMPERIAL, UnitSystem.fromKey("imperial"))
        assertEquals(UnitSystem.METRIC, UnitSystem.fromKey("metric"))
        assertEquals(UnitSystem.IMPERIAL, UnitSystem.fromKey("unknown"))
        assertEquals(UnitSystem.IMPERIAL, UnitSystem.fromKey(null))

        assertEquals(ThemePreference.SYSTEM, ThemePreference.fromKey("system"))
        assertEquals(ThemePreference.LIGHT, ThemePreference.fromKey("light"))
        assertEquals(ThemePreference.DARK, ThemePreference.fromKey("dark"))
        assertEquals(ThemePreference.SYSTEM, ThemePreference.fromKey("invalid"))
        assertEquals(ThemePreference.SYSTEM, ThemePreference.fromKey(null))

        assertEquals(SeasonMode.WINTER, SeasonMode.fromKey("winter"))
        assertEquals(SeasonMode.SUMMER, SeasonMode.fromKey("summer"))
        assertEquals(SeasonMode.WINTER, SeasonMode.fromKey("autumn"))
        assertEquals(SeasonMode.WINTER, SeasonMode.fromKey(null))
    }

    @Test
    fun roundsHalvesUpAndNeverPrintsNegativeZeroForTemperatureWindOrElevation() {
        // roundToInt rounds ties toward positive infinity.
        assertEquals("1°C", CirqueUnits.formatTemp(0.5, UnitSystem.METRIC))
        assertEquals("0°C", CirqueUnits.formatTemp(0.49, UnitSystem.METRIC))
        assertEquals("0°C", CirqueUnits.formatTemp(-0.5, UnitSystem.METRIC))
        assertEquals("-1°C", CirqueUnits.formatTemp(-0.51, UnitSystem.METRIC))
        assertEquals("-1°C", CirqueUnits.formatTemp(-1.5, UnitSystem.METRIC))
        assertEquals("0°C", CirqueUnits.formatTemp(-0.0, UnitSystem.METRIC))
        assertEquals("0°C", CirqueUnits.formatTemp(-0.4, UnitSystem.METRIC))

        // -17.5°C is exactly 0.5°F; -17.9°C is about -0.2°F and must print a plain zero.
        assertEquals("1°F", CirqueUnits.formatTemp(-17.5, UnitSystem.IMPERIAL))
        assertEquals("0°F", CirqueUnits.formatTemp(-17.9, UnitSystem.IMPERIAL))
        assertEquals("-1°F", CirqueUnits.formatTemp(-18.4, UnitSystem.IMPERIAL))
        assertEquals("32°F", CirqueUnits.formatTemp(-0.0, UnitSystem.IMPERIAL))

        assertEquals("1 km/h", CirqueUnits.formatWind(0.5, UnitSystem.METRIC))
        assertEquals("0 km/h", CirqueUnits.formatWind(0.49, UnitSystem.METRIC))
        assertEquals("0 mph", CirqueUnits.formatWind(0.8, UnitSystem.IMPERIAL))
        assertEquals("1 mph", CirqueUnits.formatWind(0.81, UnitSystem.IMPERIAL))

        assertEquals("1,000 m", CirqueUnits.formatElevation(999.5, UnitSystem.METRIC))
        assertEquals("999 m", CirqueUnits.formatElevation(999.49, UnitSystem.METRIC))
        assertEquals("0 m", CirqueUnits.formatElevation(-0.0, UnitSystem.METRIC))
        assertEquals("0 ft", CirqueUnits.formatElevation(0.1, UnitSystem.IMPERIAL))
        assertEquals("-282 ft", CirqueUnits.formatElevation(-86.0, UnitSystem.IMPERIAL))
    }

    @Test
    fun formatsSnowAndPrecipAtRoundingBoundaries() {
        // Values exactly representable in binary, so the half-up rounding is unambiguous.
        assertEquals("0.3 cm", CirqueUnits.formatSnow(0.25, UnitSystem.METRIC))
        assertEquals("0.8 cm", CirqueUnits.formatSnow(0.75, UnitSystem.METRIC))
        assertEquals("3 cm", CirqueUnits.formatSnow(2.5, UnitSystem.METRIC, decimals = 0))
        assertEquals("0.0 cm", CirqueUnits.formatSnow(0.0, UnitSystem.METRIC))
        assertEquals("10\"", CirqueUnits.formatSnow(25.4, UnitSystem.IMPERIAL, decimals = 0))
        assertEquals("0.50\"", CirqueUnits.formatSnow(1.27, UnitSystem.IMPERIAL, decimals = 2))

        assertEquals("0.50 in", CirqueUnits.formatPrecip(12.7, UnitSystem.IMPERIAL))
        assertEquals("0.00 in", CirqueUnits.formatPrecip(0.0, UnitSystem.IMPERIAL))
        assertEquals("0.3 mm", CirqueUnits.formatPrecip(0.25, UnitSystem.METRIC))
        assertEquals("0.0 mm", CirqueUnits.formatPrecip(0.0, UnitSystem.METRIC))

        // Questionable: negative zero (and tiny negatives) print a minus sign in the one-decimal formats.
        assertEquals("-0.0 cm", CirqueUnits.formatSnow(-0.0, UnitSystem.METRIC))
        assertEquals("-0.0 cm", CirqueUnits.formatSnow(-0.01, UnitSystem.METRIC))
        assertEquals("-0.0 mm", CirqueUnits.formatPrecip(-0.0, UnitSystem.METRIC))
    }

    @Test
    fun formatsSnowRangesWithEqualAndRoundedBounds() {
        // Questionable: equal bounds still render as a range ("10–10 cm") rather than a single value.
        assertEquals("10–10 cm", CirqueUnits.formatSnowRange(SnowRange(10.0, 10.0, 10.0), UnitSystem.METRIC))
        assertEquals("0–0\"", CirqueUnits.formatSnowRange(SnowRange(0.0, 0.0, 0.0), UnitSystem.IMPERIAL))
        // Different centimetre bounds can collapse to the same whole inch.
        assertEquals("4–4\"", CirqueUnits.formatSnowRange(SnowRange(9.0, 10.0, 11.0), UnitSystem.IMPERIAL))

        // Only p10 and p90 are shown; p50 is ignored. Ties round up.
        assertEquals("1–3 cm", CirqueUnits.formatSnowRange(SnowRange(0.5, 99.0, 2.5), UnitSystem.METRIC))
        assertEquals("0–2 cm", CirqueUnits.formatSnowRange(SnowRange(0.49, 1.0, 2.49), UnitSystem.METRIC))
    }

    @Test
    fun formatShortHourHandlesMalformedInput() {
        // No "T" separator, or fewer than five characters after it: the input comes back unchanged.
        assertEquals("", CirqueUnits.formatShortHour(""))
        assertEquals("T", CirqueUnits.formatShortHour("T"))
        assertEquals("07:00:00", CirqueUnits.formatShortHour("07:00:00"))
        assertEquals("2026-12-19 07:00:00", CirqueUnits.formatShortHour("2026-12-19 07:00:00"))
        assertEquals("2026-12-19T7:00", CirqueUnits.formatShortHour("2026-12-19T7:00"))
        assertEquals("2026-12-19t07:00:00z", CirqueUnits.formatShortHour("2026-12-19t07:00:00z"))

        // A non-numeric hour falls back to the first five characters of the time part.
        assertEquals("ab:cd", CirqueUnits.formatShortHour("2026-12-19Tab:cd:ef"))
        assertEquals(" 7:00", CirqueUnits.formatShortHour("2026-12-19T 7:00:00"))

        // A time-only "T07:30" still parses; minutes and offsets are ignored.
        assertEquals("7a", CirqueUnits.formatShortHour("T07:30"))
        assertEquals("1a", CirqueUnits.formatShortHour("2026-12-19T01:00:00"))
        assertEquals("11a", CirqueUnits.formatShortHour("2026-12-19T11:59:59"))
        assertEquals("1p", CirqueUnits.formatShortHour("2026-12-19T13:00:00+01:00"))

        // Questionable: out-of-range hours are not rejected.
        assertEquals("12p", CirqueUnits.formatShortHour("2026-12-19T24:00:00Z"))
        assertEquals("87p", CirqueUnits.formatShortHour("2026-12-19T99:00:00Z"))
        assertEquals("-1a", CirqueUnits.formatShortHour("2026-12-19T-1:00:00Z"))
    }

    @Test
    fun formatUnitPreviewReflectsSelectedUnitSystem() {
        assertEquals(
            "Preview: 12.0\" · 14°F · 25 mph · 9,843 ft",
            CirqueUnits.formatUnitPreview(UnitSystem.IMPERIAL),
        )
        assertEquals(
            "Preview: 30.5 cm · -10°C · 40 km/h · 3,000 m",
            CirqueUnits.formatUnitPreview(UnitSystem.METRIC),
        )
    }
}
