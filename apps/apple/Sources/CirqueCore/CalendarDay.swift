import Foundation

/// A resort-local calendar day, `YYYY-MM-DD`, that really exists.
///
/// A string that only looks like a day — `2026-02-30`, `2026-13-45`, `2026-1-1` —
/// is not one. Reading it as a date would quietly roll it into another month, so
/// it is refused here and the day is shown as it arrived.
public enum CalendarDay {
    /// The earliest day every app reads the same way.
    ///
    /// The Gregorian reform of October 1582 left earlier days ambiguous: the
    /// Gregorian calendar reads them with the Julian leap-year rules and skips
    /// October 5 to 14, 1582, while the proleptic calendar the API and the web
    /// use counts them as ordinary days. A day from 1583 on is read the same way
    /// everywhere, so earlier days are refused rather than shown differently on
    /// each app.
    public static let minimumYear = 1583

    /// The date a `YYYY-MM-DD` string names, when it names a day that really exists.
    public static func date(from text: String) -> Date? {
        let parts = text.split(separator: "-", omittingEmptySubsequences: false)
        guard parts.count == 3,
              let year = number(parts[0], 4),
              let month = number(parts[1], 2),
              let day = number(parts[2], 2),
              year >= minimumYear
        else { return nil }
        let components = DateComponents(year: year, month: month, day: day)
        guard components.isValidDate(in: calendar) else { return nil }
        return calendar.date(from: components)
    }

    /// The calendar every app reads a day with: the Gregorian one, in GMT.
    public static let calendar: Calendar = {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = .gmt
        return calendar
    }()

    /// Reads exactly `count` ASCII digits as a number, refusing anything else.
    private static func number(_ text: Substring, _ count: Int) -> Int? {
        guard text.count == count else { return nil }
        var value = 0
        for character in text {
            guard character.isASCII, character.isNumber, let digit = character.wholeNumberValue else {
                return nil
            }
            value = value * 10 + digit
        }
        return value
    }
}
