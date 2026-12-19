package com.biermancollective.cirque

import com.biermancollective.cirque.model.TravelAlertItem
import com.biermancollective.cirque.model.TravelCheckpoint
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
        assertEquals("little-cottonwood-canyon", TravelVisibility.corridorIdForResort("snowbird"))
        assertEquals("big-cottonwood-canyon", TravelVisibility.corridorIdForResort("brighton"))
        assertEquals("big-cottonwood-canyon", TravelVisibility.corridorIdForResort("solitude"))
        assertEquals("donner-pass-i80", TravelVisibility.corridorIdForResort("palisades-tahoe"))
        assertNull(TravelVisibility.corridorIdForResort("park-city"))
        assertNull(TravelVisibility.corridorIdForResort("jackson-hole"))
        assertNull(TravelVisibility.corridorIdForResort("stowe"))
    }

    @Test
    fun hidesUnknownOnlyEmptyReportedAndUnrecognizedFeeds() {
        val unknown = baseUnknownResponse()
        assertFalse(TravelVisibility.hasVerifiedTravelData(unknown))

        val emptyReported = unknown.copy(
            road = unknown.road.copy(status = "reported", observations = emptyList()),
            alerts = unknown.alerts.copy(status = "reported", items = emptyList()),
        )
        assertFalse(TravelVisibility.hasVerifiedTravelData(emptyReported))

        val unrecognizedStatuses = unknown.copy(
            traction = unknown.traction.copy(status = "unavailable"),
            closure = unknown.closure.copy(status = "restricted"),
        )
        assertFalse(TravelVisibility.hasVerifiedTravelData(unrecognizedStatuses))

        val staleCheckpointsOnly = unknown.copy(
            traction = unknown.traction.copy(
                status = "unknown",
                scope = "sampled_checkpoints_only",
                checkpoints = listOf(
                    TravelCheckpoint(
                        id = "3-PLA-80-69.22-E-190",
                        name = "Kingvale",
                        direction = "East",
                        milepost = 170.57,
                        code = "R-2",
                        updatedAt = "2026-12-11T20:54:59.000Z",
                        fresh = false,
                    ),
                ),
            ),
        )
        assertFalse(TravelVisibility.hasVerifiedTravelData(staleCheckpointsOnly))
    }

    @Test
    fun filtersVerifiedCheckpointsAndValidatesAgencyUrls() {
        val freshCheckpoint = TravelCheckpoint(
            id = "3-PLA-80-69.22-E-190",
            name = "Kingvale",
            direction = "East",
            milepost = 170.57,
            code = "R-2",
            updatedAt = "2026-12-11T20:59:00.000Z",
            fresh = true,
        )
        val staleCheckpoint = TravelCheckpoint(
            id = "3-PLA-80-69.01-W-202",
            name = "Kingvale",
            direction = "West",
            milepost = 170.37,
            code = "R-0",
            updatedAt = "2026-12-11T20:40:00.000Z",
            fresh = false,
        )
        val response = baseUnknownResponse().copy(
            traction = baseUnknownResponse().traction.copy(
                status = "required",
                scope = "sampled_checkpoints_only",
                checkpoints = listOf(freshCheckpoint, staleCheckpoint),
            ),
        )

        val verified = TravelVisibility.verifiedCheckpoints(response)
        assertEquals(listOf(freshCheckpoint), verified)
        assertEquals("https://roads.example", TravelVisibility.agencyUrl(response))

        val invalidSources = response.copy(
            road = response.road.copy(source = TravelCorridorSource(url = "")),
            closure = response.closure.copy(source = TravelCorridorSource(url = "javascript:alert(1)")),
            alerts = response.alerts.copy(source = TravelCorridorSource(url = "file:///etc/passwd")),
            traction = response.traction.copy(source = TravelCorridorSource(url = "not-a-url")),
        )
        assertNull(TravelVisibility.agencyUrl(invalidSources))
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
