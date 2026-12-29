package com.biermancollective.cirque

import com.biermancollective.cirque.util.CirqueDeepLink
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class CirqueDeepLinkTest {
    private fun assertRejected(vararg links: String) {
        links.forEach { assertNull("Must be rejected: ${it.take(80)}", CirqueDeepLink.parse(it)) }
    }

    @Test
    fun readsTheAppSchemeAndBothWebHosts() {
        assertEquals("alta", CirqueDeepLink.parse("cirque://resort/alta"))
        assertEquals("alta", CirqueDeepLink.parse("https://cirque.ski/forecast/alta"))
        assertEquals("whistler-blackcomb", CirqueDeepLink.parse("https://www.cirque.ski/forecast/whistler-blackcomb"))
        assertEquals("area-51", CirqueDeepLink.parse("cirque://resort/area-51"))
    }

    @Test
    fun ignoresATrailingSlashQueryAndFragment() {
        assertEquals("alta", CirqueDeepLink.parse("cirque://resort/alta/"))
        assertEquals("alta", CirqueDeepLink.parse("https://cirque.ski/forecast/alta/"))
        // The web Share button copies the address with the band the visitor picked.
        assertEquals("alta", CirqueDeepLink.parse("https://cirque.ski/forecast/alta?band=summit"))
        assertEquals("alta", CirqueDeepLink.parse("https://cirque.ski/forecast/alta/?utm_source=a%20b#daily"))
    }

    @Test
    fun ignoresCaseInTheSchemeAndHostOnly() {
        assertEquals("alta", CirqueDeepLink.parse("CIRQUE://Resort/alta"))
        assertEquals("alta", CirqueDeepLink.parse("HTTPS://Cirque.SKI/forecast/alta"))
        assertRejected(
            "https://cirque.ski/Forecast/alta",
            "https://cirque.ski/forecast/Alta",
            "cirque://resort/ALTA",
        )
    }

    @Test
    fun boundsTheLengthOfTheSlugAndTheLink() {
        val longest = "a".repeat(64)
        assertEquals(longest, CirqueDeepLink.parse("cirque://resort/$longest"))
        assertRejected(
            "cirque://resort/${longest}a",
            "cirque://resort/" + "a-".repeat(50_000) + "a",
            "https://cirque.ski/forecast/alta?q=" + "a".repeat(5_000),
        )
    }

    @Test
    fun rejectsMissingAndMalformedSlugs() {
        assertNull(CirqueDeepLink.parse(null))
        assertRejected(
            "",
            " ",
            "alta",
            "cirque://resort",
            "cirque://resort/",
            "cirque://resort//",
            "cirque://resort//alta",
            "https://cirque.ski/forecast/",
            "https://cirque.ski/forecast/?slug=alta",
            "cirque://resort/-",
            "cirque://resort/-alta",
            "cirque://resort/alta-",
            "cirque://resort/big--sky",
            "cirque://resort/big_sky",
            "cirque://resort/big sky",
        )
    }

    @Test
    fun rejectsOtherSchemesHostsAndPaths() {
        assertRejected(
            "http://cirque.ski/forecast/alta",
            "javascript://cirque.ski/forecast/alta",
            "file:///forecast/alta",
            "cirque://forecast/alta",
            "cirque://cirque.ski/forecast/alta",
            "https://api.cirque.ski/forecast/alta",
            "https://cirque.ski.evil.test/forecast/alta",
            "https://evil.test/https://cirque.ski/forecast/alta",
            "https://cirqueXski/forecast/alta",
            "https://cirque.ski@evil.test/forecast/alta",
            "https://user@cirque.ski/forecast/alta",
            "https://cirque.ski:8443/forecast/alta",
            "https://cirque.ski/map/alta",
            "https://cirque.ski/alta",
        )
    }

    @Test
    fun rejectsExtraSegmentsEncodedAndHostileInput() {
        assertRejected(
            "cirque://resort/alta/snowbird",
            "https://cirque.ski/forecast/alta/hourly",
            "https://cirque.ski/forecast/../admin",
            "https://cirque.ski/forecast/alta.md",
            "cirque://resort/al%74a",
            "cirque://resort/alta%2F..%2Fadmin",
            "cirque://resort/alta%00",
            "cirque://resort/alta\n",
            "cirque://resort/alta\u0000",
            " cirque://resort/alta",
            "cirque://resort/alta;drop",
            // Cyrillic, fullwidth and Arabic digits that look like ASCII.
            "cirque://resort/\u0430lta",
            "cirque://resort/\uFF41lta",
            "cirque://resort/area-\u0665",
        )
    }

    @Test
    fun rejectsTheWebPageForAPointOnTheMap() {
        assertRejected("https://cirque.ski/forecast/point?lat=45.373&lon=-121.696&name=Mount%20Hood")
        assertNull(CirqueDeepLink.webUrl("point"))
    }

    @Test
    fun webUrlRoundTrips() {
        listOf("alta", "whistler-blackcomb", "area-51", "a".repeat(64)).forEach { slug ->
            assertEquals(slug, CirqueDeepLink.parse(CirqueDeepLink.webUrl(slug)))
        }
        assertEquals("https://cirque.ski/forecast/alta", CirqueDeepLink.webUrl("alta"))
    }

    @Test
    fun webUrlIsNullForASlugItCouldNotReadBack() {
        listOf("", "Alta", "alta/snowbird", "alta?x=1", "../admin", "a".repeat(65)).forEach { slug ->
            assertNull(slug, CirqueDeepLink.webUrl(slug))
        }
    }
}
