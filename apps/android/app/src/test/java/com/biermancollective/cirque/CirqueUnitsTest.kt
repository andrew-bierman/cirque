package com.biermancollective.cirque

import com.biermancollective.cirque.model.SnowRange
import com.biermancollective.cirque.util.CirqueUnits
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

        assertEquals("10.0\"", CirqueUnits.formatSnow(25.4, UnitSystem.IMPERIAL))
        assertEquals("25.4 cm", CirqueUnits.formatSnow(25.4, UnitSystem.METRIC))

        assertEquals("6–15\"", CirqueUnits.formatSnowRange(range, UnitSystem.IMPERIAL))
        assertEquals("15–38 cm", CirqueUnits.formatSnowRange(range, UnitSystem.METRIC))
    }

    @Test
    fun formatsTemperatureWindAndElevationInBothSystems() {
        assertEquals("14°F", CirqueUnits.formatTemp(-10.0, UnitSystem.IMPERIAL))
        assertEquals("-10°C", CirqueUnits.formatTemp(-10.0, UnitSystem.METRIC))

        assertEquals("31 mph", CirqueUnits.formatWind(50.0, UnitSystem.IMPERIAL))
        assertEquals("50 km/h", CirqueUnits.formatWind(50.0, UnitSystem.METRIC))

        assertEquals("9,843 ft", CirqueUnits.formatElevation(3000.0, UnitSystem.IMPERIAL))
        assertEquals("3,000 m", CirqueUnits.formatElevation(3000.0, UnitSystem.METRIC))
    }
}
