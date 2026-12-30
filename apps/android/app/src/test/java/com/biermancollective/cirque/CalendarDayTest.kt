package com.biermancollective.cirque

import com.biermancollective.cirque.util.CalendarDay
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class CalendarDayTest {
    @Test
    fun namesRealDaysWithTheirWeekday() {
        assertEquals("Sat, Jan 9", CalendarDay.label("2027-01-09"))
        assertEquals("Thu, Feb 29", CalendarDay.label("2024-02-29"))
        assertEquals("Fri, Dec 31", CalendarDay.label("2027-12-31"))
    }

    @Test
    fun showsADayThatDoesNotExistAsItArrived() {
        // A date would read "2026-02-30" as March 2 and show the wrong day.
        assertEquals("2026-02-30", CalendarDay.label("2026-02-30"))
        assertEquals("2026-13-45", CalendarDay.label("2026-13-45"))
        assertEquals("2026-2-3", CalendarDay.label("2026-2-3"))
        assertEquals("20260101", CalendarDay.label("20260101"))
        assertEquals("", CalendarDay.label(""))
        assertEquals("Thu", CalendarDay.label("Thu"))
    }

    @Test
    fun refusesDaysThatDoNotExist() {
        assertNull(CalendarDay.date("2026-02-30"))
        assertNull(CalendarDay.date("2026-13-45"))
        assertNull(CalendarDay.date("2026-02-29"))
        assertNull(CalendarDay.date("2026-1-1"))
        assertNull(CalendarDay.date("2026-01-01T00:00:00Z"))
    }

    @Test
    fun refusesDaysBeforeEveryAppReadsTheCalendarTheSameWay() {
        // The Gregorian reform of October 1582 left earlier days ambiguous: the Gregorian
        // calendar reads them with the Julian leap-year rules and skips October 5 to 14,
        // 1582, while the proleptic calendar the API and the web use counts them as
        // ordinary days. A day from 1583 on is read the same way everywhere.
        assertEquals(1583, CalendarDay.MINIMUM_YEAR)
        assertNull(CalendarDay.date("1582-12-31"))
        assertNull(CalendarDay.date("1582-10-10"))
        assertNull(CalendarDay.date("1500-02-29"))
        assertNull(CalendarDay.date("0000-01-01"))
        assertEquals("Sat, Jan 1", CalendarDay.label("1583-01-01"))
    }

    @Test
    fun cachesRepeatedValidAndInvalidLabelsConsistently() {
        assertEquals("Sat, Jan 9", CalendarDay.label("2027-01-09"))
        assertEquals("Sat, Jan 9", CalendarDay.label("2027-01-09"))
        assertEquals("2026-02-30", CalendarDay.label("2026-02-30"))
        assertEquals("2026-02-30", CalendarDay.label("2026-02-30"))
        assertNull(CalendarDay.date("202a-01-01"))
        assertNull(CalendarDay.date("2026-00-10"))
        assertNull(CalendarDay.date("2026-01-00"))
    }
}
