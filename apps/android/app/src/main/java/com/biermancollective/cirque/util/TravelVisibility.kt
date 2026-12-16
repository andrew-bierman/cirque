package com.biermancollective.cirque.util

import com.biermancollective.cirque.model.TravelCorridorResponse

object TravelVisibility {
    private val resortCorridors = mapOf(
        "alta" to "little-cottonwood-canyon",
        "snowbird" to "little-cottonwood-canyon",
        "brighton" to "big-cottonwood-canyon",
        "solitude" to "big-cottonwood-canyon",
        "palisades-tahoe" to "donner-pass-i80",
    )

    fun corridorIdForResort(slug: String): String? = resortCorridors[slug]

    /**
     * Fail-closed gate: only show the TravelCorridorCard when at least one section
     * carries verified agency data. Never surface `no_qualified_keyless_feed` or
     * unknown-only cards.
     */
    fun hasVerifiedTravelData(data: TravelCorridorResponse): Boolean {
        val hasRoadObservations = data.road.status == "reported" && data.road.observations.isNotEmpty()
        val hasTraction = data.traction.status != "unknown"
        val hasClosure = data.closure.status != "unknown"
        val hasAlerts = data.alerts.status == "reported" && data.alerts.items.isNotEmpty()
        return hasRoadObservations || hasTraction || hasClosure || hasAlerts
    }
}
