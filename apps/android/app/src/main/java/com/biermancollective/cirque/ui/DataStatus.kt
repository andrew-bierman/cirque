package com.biermancollective.cirque.ui

import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.produceState
import com.biermancollective.cirque.model.CompareResortItem
import com.biermancollective.cirque.model.AlertsStatus
import com.biermancollective.cirque.model.ObservationsResponse
import com.biermancollective.cirque.model.SnotelObservation
import com.biermancollective.cirque.model.UnavailableStation
import com.biermancollective.cirque.model.WeatherAlert
import kotlinx.coroutines.delay
import java.time.DateTimeException
import java.time.Instant
import java.time.OffsetDateTime
import java.time.ZoneId
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.util.Locale

/** Used in place of a value that is not known. Never show 0 for a missing reading. */
const val UNKNOWN_VALUE = "—"

private const val MINUTE_MS = 60_000L
private const val HOUR_MS = 60 * MINUTE_MS
private const val DAY_MS = 24 * HOUR_MS

/** The API refreshes a forecast at least this often, so an older one is out of date. */
private const val FRESH_FORECAST_MS = 3 * HOUR_MS

/** An all-clear stands this long after the alert service was last checked. */
private const val ALL_CLEAR_MS = HOUR_MS

private const val MODELS_DOWN_TEXT = "Weather models could not be reached."

/** The current time, updated every minute so ages on screen stay right. */
@Composable
internal fun rememberNow(): Long {
    val now by produceState(System.currentTimeMillis()) {
        while (true) {
            delay(MINUTE_MS)
            value = System.currentTimeMillis()
        }
    }
    return now
}

/** Reads API timestamps and writes them in resort time with their age. */
internal object CirqueTime {
    private val time = DateTimeFormatter.ofPattern("h:mm a z", Locale.US)
    private val dateAndTime = DateTimeFormatter.ofPattern("MMM d, h:mm a z", Locale.US)

    fun parse(text: String?): Long? = try {
        text?.let { OffsetDateTime.parse(it).toInstant().toEpochMilli() }
    } catch (_: DateTimeException) {
        null
    }

    /** "12 min", "5 h" or "3 days". A date in the future comes from a clock change and counts as now. */
    fun duration(since: Long, now: Long): String {
        val elapsed = (now - since).coerceAtLeast(0)
        return when {
            elapsed < HOUR_MS -> "${(elapsed / MINUTE_MS).coerceAtLeast(1)} min"
            elapsed < 2 * DAY_MS -> "${elapsed / HOUR_MS} h"
            else -> "${elapsed / DAY_MS} days"
        }
    }

    /** "2:00 AM MST (5 h ago)", with the date once it is over a day old. */
    fun withAge(epochMs: Long, timezone: String, now: Long): String {
        val zone = try {
            ZoneId.of(timezone)
        } catch (_: DateTimeException) {
            ZoneOffset.UTC
        }
        val format = if (now - epochMs >= DAY_MS) dateAndTime else time
        return "${Instant.ofEpochMilli(epochMs).atZone(zone).format(format)} (${duration(epochMs, now)} ago)"
    }
}

/** What the screen says about the forecast it shows. Screens use this and never read `cacheStatus`. */
internal data class ForecastStatus(
    /** "Made 2:00 AM MST (5 h ago)" */
    val madeLabel: String,
    /** The sentence a banner opens with. Null when the forecast is current. */
    val warning: String?,
)

internal fun ForecastUiState.forecastStatus(now: Long): ForecastStatus? {
    val shown = forecast ?: return null
    val madeAt = CirqueTime.parse(shown.provenance.generatedAt)
    val warning = when {
        isShowingCachedData && (isLoading || isRefreshing) -> "Saved forecast, updating now."
        isShowingCachedData && areModelsDown -> MODELS_DOWN_TEXT
        isShowingCachedData && isOffline -> "Offline, showing a saved forecast."
        isShowingCachedData -> "Couldn't refresh this forecast."
        shown.provenance.cacheStatus == "stale" -> MODELS_DOWN_TEXT
        madeAt != null && now - madeAt > FRESH_FORECAST_MS -> "This forecast is out of date."
        else -> null
    }
    return ForecastStatus(
        madeLabel = madeAt?.let { "Made ${CirqueTime.withAge(it, shown.timezone, now)}" }
            ?: "Made at an unknown time",
        warning = warning,
    )
}

/** Unexpired alerts for the mountain on screen. */
internal fun ForecastUiState.activeAlerts(now: Long): List<WeatherAlert> =
    alerts?.alerts.orEmpty().filter { alert ->
        CirqueTime.parse(alert.expiresAt)?.let { it > now } ?: true
    }

/** The sentence beside the alerts. Null while they load, or when the alerts speak for themselves. */
internal fun ForecastUiState.alertsMessage(now: Long): String? {
    // Cirque does not look up alerts for a point on the map.
    if (selectedPointLocation != null) return null
    val answer = alerts
    if (answer == null) return if (haveAlertsFailed) couldNotCheckAlerts(null, now) else null

    val receivedAt = alertsReceivedAtEpochMs ?: now
    val checkedAt = CirqueTime.parse(answer.updatedAt)
    return when (answer.status) {
        AlertsStatus.NOT_COVERED -> "No official alert service covers this mountain."
        AlertsStatus.CURRENT -> {
            val currentAt = checkedAt ?: receivedAt
            when {
                haveAlertsFailed || now - currentAt > ALL_CLEAR_MS -> couldNotCheckAlerts(currentAt, now)
                activeAlerts(now).isEmpty() -> "No active weather alerts."
                else -> null
            }
        }
        AlertsStatus.UNAVAILABLE, AlertsStatus.UNKNOWN -> {
            // With no earlier check to report, the API stamps the answer with the time it was sent.
            val wasCheckedBefore = checkedAt != null &&
                (answer.alerts.isNotEmpty() || receivedAt - checkedAt > 5 * MINUTE_MS)
            couldNotCheckAlerts(checkedAt.takeIf { wasCheckedBefore }, now)
        }
    }
}

private fun ForecastUiState.couldNotCheckAlerts(lastCheckedAt: Long?, now: Long): String {
    val text = "Weather alerts could not be checked."
    if (lastCheckedAt == null) return text
    val timezone = forecast?.timezone ?: "UTC"
    return "$text Last checked ${CirqueTime.withAge(lastCheckedAt, timezone, now)}"
}

internal enum class StationReading(val field: String) {
    SWE("sweMm"),
    SNOW_24H("snow24hCm"),
    SNOW_72H("snow72hCm"),
    TEMPERATURE("tempC"),
}

internal fun SnotelObservation.isMissing(reading: StationReading): Boolean = reading.field in missing

/** Moves stations whose last reading is over a day old to `unavailableStations`. */
internal fun ObservationsResponse.keepingRecentReadings(now: Long): ObservationsResponse {
    val (recent, silent) = stations.partition { station ->
        CirqueTime.parse(station.observedAt)?.let { now - it <= DAY_MS } ?: false
    }
    if (silent.isEmpty()) return this
    return copy(
        stations = recent,
        unavailableStations = unavailableStations +
            silent.map { UnavailableStation(it.stationId, it.stationName) },
    )
}

/** What a ranking says about the age of its rows. */
internal object RankingStatus {
    /** "Forecasts made 12 min to 2 h ago". Null when no row says when it was made. */
    fun ageText(items: List<CompareResortItem>, now: Long): String? {
        val dates = items.mapNotNull { CirqueTime.parse(it.generatedAt) }
        val from = CirqueTime.duration(dates.maxOrNull() ?: return null, now)
        val to = CirqueTime.duration(dates.min(), now)
        return if (from == to) "Forecasts made $from ago" else "Forecasts made $from to $to ago"
    }

    /** "5 h old", or null when the row's forecast is current or its age is unknown. */
    fun oldText(item: CompareResortItem, now: Long): String? {
        val madeAt = CirqueTime.parse(item.generatedAt)
            ?: return if (item.stale) "Old forecast" else null
        val isOld = item.stale || now - madeAt > FRESH_FORECAST_MS
        return if (isOld) "${CirqueTime.duration(madeAt, now)} old" else null
    }
}
