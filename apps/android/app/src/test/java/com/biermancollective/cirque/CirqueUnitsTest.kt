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
}
