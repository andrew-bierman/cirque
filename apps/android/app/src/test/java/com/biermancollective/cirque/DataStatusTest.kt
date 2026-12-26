package com.biermancollective.cirque

import com.biermancollective.cirque.data.CirqueApiClient
import com.biermancollective.cirque.model.AlertsResponse
import com.biermancollective.cirque.model.AlertsStatus
import com.biermancollective.cirque.model.DashboardResponse
import com.biermancollective.cirque.model.ForecastResponse
import com.biermancollective.cirque.model.TrackRecordResponse
import com.biermancollective.cirque.model.TrackRecordTruth
import com.biermancollective.cirque.model.WeatherAlert
import com.biermancollective.cirque.ui.ForecastUiState
import com.biermancollective.cirque.ui.RankingStatus
import com.biermancollective.cirque.ui.activeAlerts
import com.biermancollective.cirque.ui.alertsMessage
import com.biermancollective.cirque.ui.forecastStatus
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.time.Instant

class DataStatusTest {
    /** 7:00 AM at Alta. */
    private val now = Instant.parse("2026-12-12T14:00:00Z")

    private fun loadFixture(name: String): String =
        listOf("../../packages", "../../../packages", "packages")
            .map { File("$it/contracts/fixtures/$name") }
            .first { it.exists() }
            .readText()

    private fun hoursAgo(hours: Double): String = now.minusSeconds((hours * 3600).toLong()).toString()

    private fun state(madeHoursAgo: Double, cacheStatus: String = "live"): ForecastUiState {
        val base = CirqueApiClient.json.decodeFromString<ForecastResponse>(loadFixture("forecast-alta.json"))
        val provenance = base.provenance.copy(generatedAt = hoursAgo(madeHoursAgo), cacheStatus = cacheStatus)
        return ForecastUiState(selectedResortSlug = "alta", forecast = base.copy(provenance = provenance))
    }

    private fun ForecastUiState.banner(): String? =
        forecastStatus(now.toEpochMilli())?.let { status -> status.warning?.let { "$it ${status.madeLabel}" } }

    @Test
    fun everyForecastSaysWhenItWasMadeAndOldOnesSayWhy() {
        val current = state(madeHoursAgo = 0.5)
        assertNull(current.banner())
        assertEquals("Made 6:30 AM MST (30 min ago)", current.forecastStatus(now.toEpochMilli())?.madeLabel)

        assertEquals(
            "Weather models could not be reached. Made 2:00 AM MST (5 h ago)",
            state(madeHoursAgo = 5.0, cacheStatus = "stale").banner(),
        )
        assertEquals("This forecast is out of date. Made 3:00 AM MST (4 h ago)", state(madeHoursAgo = 4.0).banner())
        val saved = state(madeHoursAgo = 72.0).copy(isShowingCachedData = true)
        assertEquals(
            "Offline, showing a saved forecast. Made Dec 9, 7:00 AM MST (3 days ago)",
            saved.copy(isOffline = true).banner(),
        )
        assertEquals("Couldn't refresh this forecast.", saved.forecastStatus(now.toEpochMilli())?.warning)
    }

    @Test
    fun anAllClearExpiresAnHourAfterTheLastCheck() {
        val state = state(madeHoursAgo = 0.5)
        fun message(hoursAgo: Double, failed: Boolean = false) = state.copy(
            alerts = AlertsResponse("alta", "Alta", updatedAt = hoursAgo(hoursAgo), status = AlertsStatus.CURRENT),
            haveAlertsFailed = failed,
        ).alertsMessage(now.toEpochMilli())

        assertEquals("No active weather alerts.", message(0.5))
        val old = "Weather alerts could not be checked. Last checked"
        assertEquals("$old 5:00 AM MST (2 h ago)", message(2.0))
        assertEquals("$old 6:30 AM MST (30 min ago)", message(0.5, failed = true))
    }

    @Test
    fun anExpiredAlertIsNotShown() {
        fun alert(id: String, expiresHoursAgo: Double) = WeatherAlert(
            id = id, event = "Winter Storm Warning", headline = "Heavy snow", description = "",
            startsAt = hoursAgo(12.0), expiresAt = hoursAgo(expiresHoursAgo), source = "NWS",
        )
        fun withAlerts(vararg alerts: WeatherAlert) = state(madeHoursAgo = 0.5).copy(
            alerts = AlertsResponse(
                "alta", "Alta", alerts = alerts.toList(), updatedAt = hoursAgo(0.2), status = AlertsStatus.CURRENT,
            ),
        )
        val nowMs = now.toEpochMilli()

        val mixed = withAlerts(alert("over", 1.0), alert("active", -1.0))
        assertEquals(listOf("active"), mixed.activeAlerts(nowMs).map { it.id })
        assertNull(mixed.alertsMessage(nowMs))
        assertEquals("No active weather alerts.", withAlerts(alert("over", 1.0)).alertsMessage(nowMs))
    }

    @Test
    fun unavailableAlertsSayWhenTheyWereLastChecked() {
        fun message(checkedHoursAgo: Double, receivedHoursAgo: Double, alerts: List<WeatherAlert> = emptyList()) =
            state(madeHoursAgo = 0.5).copy(
                alerts = AlertsResponse(
                    "alta", "Alta",
                    alerts = alerts, updatedAt = hoursAgo(checkedHoursAgo), status = AlertsStatus.UNAVAILABLE,
                ),
                alertsReceivedAtEpochMs = Instant.parse(hoursAgo(receivedHoursAgo)).toEpochMilli(),
            ).alertsMessage(now.toEpochMilli())
        val warning = WeatherAlert(
            id = "active", event = "Winter Storm Warning", headline = "Heavy snow", description = "",
            startsAt = hoursAgo(12.0), expiresAt = hoursAgo(-1.0), source = "NWS",
        )
        val old = "Weather alerts could not be checked. Last checked"

        // An earlier time than receipt is a real check, even one that found nothing.
        assertEquals("$old 5:00 AM MST (2 h ago)", message(checkedHoursAgo = 2.0, receivedHoursAgo = 0.0))
        // Alerts prove a check, even when its time matches receipt.
        assertEquals(
            "$old 6:30 AM MST (30 min ago)",
            message(checkedHoursAgo = 0.5, receivedHoursAgo = 0.5, alerts = listOf(warning)),
        )
    }

    @Test
    fun rankingsGiveTheAgeOfTheirForecasts() {
        val dashboard = CirqueApiClient.json.decodeFromString<DashboardResponse>(loadFixture("dashboard.json"))
        assertTrue(dashboard.unavailableSlugs.isNotEmpty())
        val item = dashboard.leaders.first()
        val fresh = item.copy(generatedAt = hoursAgo(0.5))
        val stale = item.copy(generatedAt = hoursAgo(5.0), stale = true)
        val unknown = item.copy(generatedAt = null)
        val nowMs = now.toEpochMilli()

        assertEquals("Forecasts made 30 min to 5 h ago", RankingStatus.ageText(listOf(fresh, stale, unknown), nowMs))
        assertNull(RankingStatus.ageText(listOf(unknown), nowMs))
        assertNull(RankingStatus.oldText(fresh, nowMs))
        assertEquals("5 h old", RankingStatus.oldText(stale, nowMs))
    }

    @Test
    fun answersFromAnOlderApiStillDecodeAndNeverReadAsAnAllClear() {
        val alerts = CirqueApiClient.json.decodeFromString<AlertsResponse>(
            """{"resortSlug":"alta","resortName":"Alta","alerts":[],"updatedAt":"${hoursAgo(0.0)}"}""",
        )
        assertEquals(AlertsStatus.UNKNOWN, alerts.status)
        val state = state(madeHoursAgo = 0.5)
            .copy(alerts = alerts, alertsReceivedAtEpochMs = now.toEpochMilli())
        assertEquals("Weather alerts could not be checked.", state.alertsMessage(now.toEpochMilli()))
    }

    @Test
    fun trackRecordDecodesAndOnlyAStationCountsAsMeasured() {
        val record = CirqueApiClient.json.decodeFromString<TrackRecordResponse>(loadFixture("track-record-alta.json"))
        assertEquals(3, record.score?.inRange)
        assertEquals("Measured", record.truth.observedLabel)
        assertEquals("Estimated", TrackRecordTruth.MODEL_ANALYSIS.observedLabel)

        val empty = CirqueApiClient.json.decodeFromString<TrackRecordResponse>(
            """{"resortSlug":"a","resortName":"A","timezone":"UTC","truth":"something_new","truthNote":"n",
               "headline":"Not enough checked forecasts yet.","score":null,"days":[]}""",
        )
        assertNull(empty.score)
        assertEquals(TrackRecordTruth.UNKNOWN, empty.truth)
    }
}
