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
    private const val MAX_LABEL_CACHE_ENTRIES = 512

    private val dayFormat = DateTimeFormatter.ofPattern("EEE, MMM d", Locale.US)

    private val labelCache = object : LinkedHashMap<String, String>(
        MAX_LABEL_CACHE_ENTRIES + 1,
        0.75f,
        true,
    ) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, String>?): Boolean =
            size > MAX_LABEL_CACHE_ENTRIES
    }

    private fun parseAsciiDigits(text: String, start: Int, length: Int): Int {
        var value = 0
        for (i in start until start + length) {
            val digit = text[i] - '0'
            if (digit !in 0..9) return -1
            value = value * 10 + digit
        }
        return value
    }

    /** The day a `YYYY-MM-DD` string names, when it names a day that really exists. */
    fun date(text: String): LocalDate? {
        if (text.length != 10 || text[4] != '-' || text[7] != '-') return null
        val year = parseAsciiDigits(text, 0, 4)
        if (year < MINIMUM_YEAR) return null
        val month = parseAsciiDigits(text, 5, 2)
        if (month !in 1..12) return null
        val day = parseAsciiDigits(text, 8, 2)
        if (day !in 1..31) return null
        return try {
            LocalDate.of(year, month, day)
        } catch (_: DateTimeException) {
            null
        }
    }

    /** "Sat, Jan 9" for a day that exists, and the text as it arrived for one that does not. */
    fun label(text: String): String {
        synchronized(labelCache) {
            labelCache[text]?.let { return it }
        }
        val formatted = date(text)?.format(dayFormat) ?: text
        synchronized(labelCache) {
            labelCache[text] = formatted
        }
        return formatted
    }
}
