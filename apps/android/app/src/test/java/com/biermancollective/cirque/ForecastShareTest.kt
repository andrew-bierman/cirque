package com.biermancollective.cirque

import com.biermancollective.cirque.data.CirqueApiClient
import com.biermancollective.cirque.model.ElevationBandKey
import com.biermancollective.cirque.model.ForecastResponse
import com.biermancollective.cirque.util.ForecastShare
import com.biermancollective.cirque.util.UnitSystem
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class ForecastShareTest {
    /** Made 2026-12-10T03:00:00Z. 24 h p10 to p90: base 9.0–19.2, mid 12.4–25.4, summit 14.8–30.1 cm. */
    private val alta: ForecastResponse = CirqueApiClient.json.decodeFromString(
        listOf(
            File("../../packages/contracts/fixtures/forecast-alta-enriched.json"),
            File("../../../packages/contracts/fixtures/forecast-alta-enriched.json"),
            File("packages/contracts/fixtures/forecast-alta-enriched.json"),
        ).first { it.exists() }.readText(),
    )

    private fun ForecastResponse.madeAt(generatedAt: String, cacheStatus: String = provenance.cacheStatus) =
        copy(provenance = provenance.copy(generatedAt = generatedAt, cacheStatus = cacheStatus))

    private fun text(
        forecast: ForecastResponse?,
        slug: String = "alta",
        name: String = "Alta",
        band: ElevationBandKey = ElevationBandKey.MID,
        unitSystem: UnitSystem = UnitSystem.METRIC,
    ): String? = ForecastShare.text(slug, name, forecast, band, unitSystem)

    @Test
    fun sharesTheRangeMadeTimeAndLinkInMetric() {
        assertEquals(
            "Alta forecast on Cirque: 24h 12–25 cm at mid-mountain, made Dec 9, 8:00 PM MST. " +
                "https://cirque.ski/forecast/alta",
            text(alta),
        )
    }

    @Test
    fun sharesTheRangeInImperial() {
        assertEquals(
            "Alta forecast on Cirque: 24h 5–10\" at mid-mountain, made Dec 9, 8:00 PM MST. " +
                "https://cirque.ski/forecast/alta",
            text(alta, unitSystem = UnitSystem.IMPERIAL),
        )
    }

    @Test
    fun namesTheBandItsNumbersComeFrom() {
        assertTrue(text(alta, band = ElevationBandKey.BASE)!!.contains("24h 9–19 cm at the base,"))
        assertTrue(text(alta, band = ElevationBandKey.SUMMIT)!!.contains("24h 15–30 cm at the summit,"))
    }

    @Test
    fun staleForecastKeepsItsOwnMadeTime() {
        val stale = alta.madeAt("2026-01-05T09:00:00Z", cacheStatus = "stale")

        assertTrue(text(stale)!!.contains("made Jan 5, 2:00 AM MST."))
    }

    @Test
    fun saysSoWhenTheMadeTimeCannotBeRead() {
        assertTrue(text(alta.madeAt("not a date"))!!.contains("at mid-mountain, made at an unknown time."))
    }

    @Test
    fun withoutAForecastSharesOnlyTheNameAndLink() {
        assertEquals("Alta forecast on Cirque: https://cirque.ski/forecast/alta", text(forecast = null))
    }

    @Test
    fun longNamesAreKeptWholeAndTheLinkStaysLast() {
        val name = "Whistler Blackcomb ".repeat(20).trim()

        listOf(alta, null).forEach { forecast ->
            val shared = text(forecast, slug = "whistler-blackcomb", name = name)!!
            assertTrue(shared.startsWith("$name forecast on Cirque: "))
            assertTrue(shared.endsWith(" https://cirque.ski/forecast/whistler-blackcomb"))
        }
    }

    @Test
    fun aSlugWithNoWebPageIsNotShared() {
        assertNull(text(alta, slug = "point"))
        assertNull(text(alta, slug = "Not A Slug"))
        assertNull(text(forecast = null, slug = ""))
    }
}
