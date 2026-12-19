package com.biermancollective.cirque.util

import com.biermancollective.cirque.model.TravelCheckpoint
import com.biermancollective.cirque.model.TravelCorridorResponse

object TravelVisibility {
    private val resortCorridors = mapOf(
        "alta" to "little-cottonwood-canyon",
        "snowbird" to "little-cottonwood-canyon",
        "brighton" to "big-cottonwood-canyon",
        "solitude" to "big-cottonwood-canyon",
        "palisades-tahoe" to "donner-pass-i80",
    )

    private val verifiedTractionStatuses = setOf("required", "not_required")
    private val verifiedClosureStatuses = setOf("closed", "directional")

    fun corridorIdForResort(slug: String): String? = resortCorridors[slug]

    /**
     * Fail-closed gate: only show the TravelCorridorCard when at least one section
     * carries verified agency data. Never surface `no_qualified_keyless_feed` or
     * unknown-only cards.
     */
    fun hasVerifiedTravelData(data: TravelCorridorResponse): Boolean {
        val hasRoadObservations = data.road.status == "reported" && data.road.observations.isNotEmpty()
        val hasTraction = data.traction.status in verifiedTractionStatuses
        val hasClosure = data.closure.status in verifiedClosureStatuses
        val hasAlerts = data.alerts.status == "reported" && data.alerts.items.isNotEmpty()
        return hasRoadObservations || hasTraction || hasClosure || hasAlerts
    }

    /**
     * Returns only fresh verified traction checkpoints (e.g. Caltrans I-80 chain controls).
     */
    fun verifiedCheckpoints(data: TravelCorridorResponse): List<TravelCheckpoint> =
        data.traction.checkpoints.filter { it.fresh }

    /**
     * Picks the primary agency feed URL with an explicit http(s) scheme.
     */
    fun agencyUrl(data: TravelCorridorResponse): String? =
        listOf(
            data.road.source.url,
            data.closure.source.url,
            data.alerts.source.url,
            data.traction.source.url,
        ).firstOrNull { url ->
            url.startsWith("https://", ignoreCase = true) ||
                url.startsWith("http://", ignoreCase = true)
        }
}
