package com.biermancollective.cirque.util

import java.time.DateTimeException
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.util.Locale

/**
 * A resort-local calendar day, `YYYY-MM-DD`, that really exists.
 *
 * A string that only looks like a day — `2026-02-30`, `2026-13-45`, `2026-1-1` — is
 * not one. Reading it as a date would quietly roll it into another month, so it is
 * refused here and the day is shown as it arrived.
 */
internal object CalendarDay {
    /**
     * The earliest day every app reads the same way.
     *
     * The Gregorian reform of October 1582 left earlier days ambiguous: the Gregorian
     * calendar reads them with the Julian leap-year rules and skips October 5 to 14,
     * 1582, while the proleptic calendar the API and the web use counts them as
     * ordinary days. A day from 1583 on is read the same way everywhere, so earlier
     * days are refused rather than shown differently on each app.
     */
    const val MINIMUM_YEAR = 1583

    private val dayFormat = DateTimeFormatter.ofPattern("EEE, MMM d", Locale.US)

    /** The day a `YYYY-MM-DD` string names, when it names a day that really exists. */
    fun date(text: String): LocalDate? = try {
        LocalDate.parse(text).takeIf { it.year >= MINIMUM_YEAR }
    } catch (_: DateTimeException) {
        null
    }

    /** "Sat, Jan 9" for a day that exists, and the text as it arrived for one that does not. */
    fun label(text: String): String = date(text)?.format(dayFormat) ?: text
}
