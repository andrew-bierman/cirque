package com.biermancollective.cirque.util

import java.time.DateTimeException
import java.time.Instant
import java.time.OffsetDateTime
import java.time.ZoneId
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.util.Locale

internal const val MINUTE_MS = 60_000L
internal const val HOUR_MS = 60 * MINUTE_MS
internal const val DAY_MS = 24 * HOUR_MS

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
        val formatter = if (now - epochMs >= DAY_MS) dateAndTime else time
        return "${format(epochMs, timezone, formatter)} (${duration(epochMs, now)} ago)"
    }

    /** "Jan 5, 2:00 AM MST", for text that is read later, when an age would be wrong. */
    fun withDate(epochMs: Long, timezone: String): String = format(epochMs, timezone, dateAndTime)

    private fun format(epochMs: Long, timezone: String, formatter: DateTimeFormatter): String {
        val zone = try {
            ZoneId.of(timezone)
        } catch (_: DateTimeException) {
            ZoneOffset.UTC
        }
        return Instant.ofEpochMilli(epochMs).atZone(zone).format(formatter)
    }
}
