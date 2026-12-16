package com.biermancollective.cirque

import com.biermancollective.cirque.model.TravelAlertItem
import com.biermancollective.cirque.model.TravelCorridorAlerts
import com.biermancollective.cirque.model.TravelCorridorClosure
import com.biermancollective.cirque.model.TravelCorridorInfo
import com.biermancollective.cirque.model.TravelCorridorObservation
import com.biermancollective.cirque.model.TravelCorridorResponse
import com.biermancollective.cirque.model.TravelCorridorRoad
import com.biermancollective.cirque.model.TravelCorridorSource
import com.biermancollective.cirque.model.TravelCorridorTraction
import com.biermancollective.cirque.util.TravelVisibility
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class TravelVisibilityTest {
    private val source = TravelCorridorSource(url = "https://roads.example", updatedAt = null)

    private fun baseUnknownResponse(): TravelCorridorResponse = TravelCorridorResponse(
        corridor = TravelCorridorInfo(
            id = "little-cottonwood-canyon",
            name = "Little Cottonwood Canyon",
            provider = "udot",
            roadway = "SR-210",
        ),
        checkedAt = "2026-01-15T12:00:00Z",
        road = TravelCorridorRoad(
            status = "unknown",
            observations = emptyList(),
            source = source,
            reason = "no_qualified_keyless_feed",
        ),
        traction = TravelCorridorTraction(
            status = "unknown",
            publishedOrder = null,
            source = source,
            reason = "no_qualified_keyless_feed",
        ),
        closure = TravelCorridorClosure(
            status = "unknown",
            events = emptyList(),
            source = source,
            reason = "no_qualified_keyless_feed",
        ),
        alerts = TravelCorridorAlerts(
            status = "unknown",
            items = emptyList(),
            source = source,
            reason = "no_qualified_keyless_feed",
        ),
    )

    @Test
    fun mapsSupportedResortsToCorridors() {
        assertEquals("little-cottonwood-canyon", TravelVisibility.corridorIdForResort("alta"))
        assertEquals("donner-pass-i80", TravelVisibility.corridorIdForResort("palisades-tahoe"))
        assertNull(TravelVisibility.corridorIdForResort("stowe"))
    }

    @Test
    fun hidesUnknownOnlyAndEmptyReportedFeeds() {
        val unknown = baseUnknownResponse()
        assertFalse(TravelVisibility.hasVerifiedTravelData(unknown))

        val emptyReported = unknown.copy(
            road = unknown.road.copy(status = "reported", observations = emptyList()),
            alerts = unknown.alerts.copy(status = "reported", items = emptyList()),
        )
        assertFalse(TravelVisibility.hasVerifiedTravelData(emptyReported))
    }

    @Test
    fun showsCardWhenAnySectionHasVerifiedData() {
        val base = baseUnknownResponse()

        val withRoad = base.copy(
            road = base.road.copy(
                status = "reported",
                observations = listOf(
                    TravelCorridorObservation(
                        segment = "SR-210",
                        condition = "Snow Packed",
                        weather = "Snowing",
                        restriction = "Traction Law",
                        updatedAt = "2026-01-15T12:00:00Z",
                    ),
                ),
            ),
        )
        assertTrue(TravelVisibility.hasVerifiedTravelData(withRoad))

        val withTraction = base.copy(traction = base.traction.copy(status = "required"))
        assertTrue(TravelVisibility.hasVerifiedTravelData(withTraction))

        val withClosure = base.copy(closure = base.closure.copy(status = "closed"))
        assertTrue(TravelVisibility.hasVerifiedTravelData(withClosure))

        val withAlerts = base.copy(
            alerts = base.alerts.copy(
                status = "reported",
                items = listOf(
                    TravelAlertItem(
                        id = 1,
                        message = "Intermittent avalanche control.",
                        updatedAt = "2026-01-15T12:00:00Z",
                    ),
                ),
            ),
        )
        assertTrue(TravelVisibility.hasVerifiedTravelData(withAlerts))
    }
}
