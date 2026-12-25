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

    @Test
    fun recognisesEveryVerifiedStatusAndNothingElse() {
        val base = baseUnknownResponse()

        assertTrue(TravelVisibility.hasVerifiedTravelData(base.copy(traction = base.traction.copy(status = "not_required"))))
        assertTrue(TravelVisibility.hasVerifiedTravelData(base.copy(closure = base.closure.copy(status = "directional"))))

        // Statuses are matched exactly: other casing or spelling fails closed.
        for (status in listOf("Required", "REQUIRED", "not-required", "notRequired", " required", "")) {
            assertFalse(
                "traction=$status",
                TravelVisibility.hasVerifiedTravelData(base.copy(traction = base.traction.copy(status = status))),
            )
        }
        for (status in listOf("Closed", "open", "both_directions", "reported", "")) {
            assertFalse(
                "closure=$status",
                TravelVisibility.hasVerifiedTravelData(base.copy(closure = base.closure.copy(status = status))),
            )
        }

        // Content without the "reported" status does not count either.
        val observation = TravelCorridorObservation(segment = "SR-210", condition = "Snow Packed")
        val alert = TravelAlertItem(id = 1, message = "Avalanche control.", updatedAt = "2026-01-15T12:00:00Z")
        val unreportedContent = base.copy(
            road = base.road.copy(status = "unknown", observations = listOf(observation)),
            alerts = base.alerts.copy(status = "Reported", items = listOf(alert)),
        )
        assertFalse(TravelVisibility.hasVerifiedTravelData(unreportedContent))
        assertTrue(
            TravelVisibility.hasVerifiedTravelData(
                unreportedContent.copy(road = unreportedContent.road.copy(status = "reported")),
            ),
        )
    }

    @Test
    fun verifiedCheckpointsKeepsOrderAndIgnoresTractionStatus() {
        fun checkpoint(id: String, fresh: Boolean) = TravelCheckpoint(
            id = id,
            name = "Kingvale",
            direction = "East",
            milepost = 170.5,
            code = "R-1",
            fresh = fresh,
        )
        val checkpoints = listOf(
            checkpoint("first-fresh", fresh = true),
            checkpoint("stale", fresh = false),
            checkpoint("second-fresh", fresh = true),
        )
        val base = baseUnknownResponse()
        assertTrue(TravelVisibility.verifiedCheckpoints(base).isEmpty())

        // The filter only looks at `fresh`; the card gate (hasVerifiedTravelData) is a separate check.
        val unknownStatus = base.copy(traction = base.traction.copy(status = "unknown", checkpoints = checkpoints))
        assertEquals(
            listOf("first-fresh", "second-fresh"),
            TravelVisibility.verifiedCheckpoints(unknownStatus).map { it.id },
        )
        assertFalse(TravelVisibility.hasVerifiedTravelData(unknownStatus))
    }

    @Test
    fun agencyUrlPrefersRoadThenClosureThenAlertsThenTractionAndAcceptsAnySchemeCase() {
        val base = baseUnknownResponse()
        val allSources = base.copy(
            road = base.road.copy(source = TravelCorridorSource(url = "https://road.example")),
            closure = base.closure.copy(source = TravelCorridorSource(url = "https://closure.example")),
            alerts = base.alerts.copy(source = TravelCorridorSource(url = "https://alerts.example")),
            traction = base.traction.copy(source = TravelCorridorSource(url = "https://traction.example")),
        )
        assertEquals("https://road.example", TravelVisibility.agencyUrl(allSources))

        val noRoad = allSources.copy(road = allSources.road.copy(source = TravelCorridorSource(url = "ftp://road.example")))
        assertEquals("https://closure.example", TravelVisibility.agencyUrl(noRoad))

        val noClosure = noRoad.copy(closure = noRoad.closure.copy(source = TravelCorridorSource(url = "closure.example")))
        assertEquals("https://alerts.example", TravelVisibility.agencyUrl(noClosure))

        val noAlerts = noClosure.copy(alerts = noClosure.alerts.copy(source = TravelCorridorSource(url = " https://alerts.example")))
        assertEquals("https://traction.example", TravelVisibility.agencyUrl(noAlerts))

        // The scheme check is case-insensitive and the URL is returned untouched.
        val upperScheme = noAlerts.copy(traction = noAlerts.traction.copy(source = TravelCorridorSource(url = "HTTPS://TRACTION.EXAMPLE/Feed")))
        assertEquals("HTTPS://TRACTION.EXAMPLE/Feed", TravelVisibility.agencyUrl(upperScheme))
        val mixedHttp = noAlerts.copy(traction = noAlerts.traction.copy(source = TravelCorridorSource(url = "Http://traction.example")))
        assertEquals("Http://traction.example", TravelVisibility.agencyUrl(mixedHttp))

        // A scheme without "//" or a look-alike prefix is rejected.
        val lookAlikes = noAlerts.copy(traction = noAlerts.traction.copy(source = TravelCorridorSource(url = "https:traction.example")))
        assertNull(TravelVisibility.agencyUrl(lookAlikes))
        val httpsx = noAlerts.copy(traction = noAlerts.traction.copy(source = TravelCorridorSource(url = "httpsx://traction.example")))
        assertNull(TravelVisibility.agencyUrl(httpsx))
    }
}
