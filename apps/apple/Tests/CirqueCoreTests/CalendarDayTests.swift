import CirqueCore
import Foundation
import Testing

/// The days every Apple screen shows for the forecast track record.
@Suite("Calendar days")
struct CalendarDayTests {
    private static let locale = Locale(identifier: "en_US")

    @Test("A real day is read as the day it is")
    func realDays() {
        #expect(CalendarDay.date(from: "2027-01-09") != nil)
        #expect(CalendarDay.date(from: "2024-02-29") != nil)
        #expect(CalendarDay.date(from: "2027-12-31") != nil)
    }

    @Test("A day that does not exist is not a day")
    func impossibleDays() {
        #expect(CalendarDay.date(from: "2026-02-30") == nil)
        #expect(CalendarDay.date(from: "2026-02-31") == nil)
        #expect(CalendarDay.date(from: "2026-13-45") == nil)
        #expect(CalendarDay.date(from: "2026-00-10") == nil)
        #expect(CalendarDay.date(from: "2026-01-00") == nil)
        #expect(CalendarDay.date(from: "2026-12-32") == nil)
        // 2026 is not a leap year; century years not divisible by 400 are also not leap years.
        #expect(CalendarDay.date(from: "2026-02-29") == nil)
        #expect(CalendarDay.date(from: "1900-02-29") == nil)
        #expect(CalendarDay.date(from: "2000-02-29") != nil)
        #expect(CalendarDay.date(from: "2000-02-29") == CalendarDay.date(from: "2000-02-29"))
    }

    @Test("Text that only looks like a day is not a day")
    func wrongShape() {
        #expect(CalendarDay.date(from: "") == nil)
        #expect(CalendarDay.date(from: "2026-1-1") == nil)
        #expect(CalendarDay.date(from: "2026-01-1") == nil)
        #expect(CalendarDay.date(from: "20260101") == nil)
        #expect(CalendarDay.date(from: "2026-01-01T00:00:00Z") == nil)
        #expect(CalendarDay.date(from: "2026-01-01 ") == nil)
        #expect(CalendarDay.date(from: "Thu") == nil)
    }

    @Test("Days before every app reads the calendar the same way are refused")
    func daysBeforeTheReform() {
        // The Gregorian reform of October 1582 left earlier days ambiguous: the
        // Gregorian calendar reads them with the Julian leap-year rules and skips
        // October 5 to 14, 1582, while the proleptic calendar the API and the web
        // use counts them as ordinary days. A day from 1583 on is read the same way
        // everywhere, so earlier days are refused rather than shown differently on
        // each app.
        #expect(CalendarDay.minimumYear == 1583)
        #expect(CalendarDay.date(from: "1583-01-01") != nil)
        #expect(CalendarDay.date(from: "1582-12-31") == nil)
        #expect(CalendarDay.date(from: "1582-10-10") == nil)
        #expect(CalendarDay.date(from: "1500-02-29") == nil)
        #expect(CalendarDay.date(from: "1500-01-01") == nil)
        #expect(CalendarDay.date(from: "0000-01-01") == nil)
        #expect(CalendarDay.date(from: "0099-12-31") == nil)
    }

    @Test("A day is the same day on every app")
    func sameDayEverywhere() {
        // The web and Android apps read these days with a proleptic Gregorian
        // calendar, so the Apple app must name the same weekday they do.
        let days = ["2027-01-09", "2024-02-29", "2027-12-31", "1583-01-01", "2026-12-26"]
        for day in days {
            let date = try! #require(CalendarDay.date(from: day))
            let components = CalendarDay.calendar.dateComponents([.year, .month, .day], from: date)
            #expect(components.year == Int(day.prefix(4)))
            #expect(components.month == Int(day.dropFirst(5).prefix(2)))
            #expect(components.day == Int(day.suffix(2)))
        }
    }

    @Test("A track record day is named with its month and day")
    func trackRecordDay() {
        let day = TrackRecordDay(
            date: "2027-01-08",
            issuedAt: "2027-01-08T12:00:00.000Z",
            p10Cm: 18, p50Cm: 28, p90Cm: 41, observedCm: 33,
            isInRange: true, isSnowDay: true
        )
        #expect(day.shortDate(locale: Self.locale) == "Jan 8")
    }

    @Test("A track record day that does not exist is shown as it arrived, never as another day")
    func impossibleTrackRecordDay() {
        // A date would read "2026-02-30" as March 2 and show the wrong day.
        for text in ["2026-02-30", "2026-13-45", "2026-1-1", "", "Thu", "1582-12-31"] {
            let day = TrackRecordDay(
                date: text,
                issuedAt: "2027-01-08T12:00:00.000Z",
                p10Cm: 18, p50Cm: 28, p90Cm: 41, observedCm: 33,
                isInRange: true, isSnowDay: true
            )
            #expect(day.shortDate(locale: Self.locale) == text)
        }
    }
}
