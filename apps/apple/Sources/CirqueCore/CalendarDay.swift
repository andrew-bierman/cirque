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
    private static let dateCache = CalendarDayCache(countLimit: 512)

    /// The date a `YYYY-MM-DD` string names, when it names a day that really exists.
    public static func date(from text: String) -> Date? {
        if let cached = dateCache.value(forKey: text) {
            return cached
        }
        let parsed = parse(text)
        dateCache.set(parsed, forKey: text)
        return parsed
    }

    /// The calendar every app reads a day with: the Gregorian one, in GMT.
    public static let calendar: Calendar = {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = .gmt
        return calendar
    }()

    private static func parse(_ text: String) -> Date? {
        let utf8 = text.utf8
        guard utf8.count == 10 else { return nil }
        var iterator = utf8.makeIterator()
        guard let y0 = iterator.next(), let y1 = iterator.next(),
              let y2 = iterator.next(), let y3 = iterator.next(),
              let sep1 = iterator.next(), sep1 == 45,
              let m0 = iterator.next(), let m1 = iterator.next(),
              let sep2 = iterator.next(), sep2 == 45,
              let d0 = iterator.next(), let d1 = iterator.next(),
              let year = digits4(y0, y1, y2, y3),
              let month = digits2(m0, m1),
              let day = digits2(d0, d1),
              year >= minimumYear,
              (1...12).contains(month),
              day >= 1,
              day <= daysInMonth(month, year: year)
        else { return nil }
        let components = DateComponents(year: year, month: month, day: day)
        return calendar.date(from: components)
    }

    private static func digits2(_ a: UInt8, _ b: UInt8) -> Int? {
        guard a >= 48 && a <= 57, b >= 48 && b <= 57 else { return nil }
        return Int(a - 48) * 10 + Int(b - 48)
    }

    private static func digits4(_ a: UInt8, _ b: UInt8, _ c: UInt8, _ d: UInt8) -> Int? {
        guard let hi = digits2(a, b), let lo = digits2(c, d) else { return nil }
        return hi * 100 + lo
    }

    private static func daysInMonth(_ month: Int, year: Int) -> Int {
        switch month {
        case 1, 3, 5, 7, 8, 10, 12:
            return 31
        case 4, 6, 9, 11:
            return 30
        case 2:
            let isLeap = (year % 4 == 0 && year % 100 != 0) || (year % 400 == 0)
            return isLeap ? 29 : 28
        default:
            return 0
        }
    }

    private final class CachedCalendarDayBox: NSObject {
        let date: Date?
        init(_ date: Date?) { self.date = date }
    }

    private final class CalendarDayCache: @unchecked Sendable {
        private let cache = NSCache<NSString, CachedCalendarDayBox>()

        init(countLimit: Int) {
            cache.countLimit = countLimit
        }

        func value(forKey key: String) -> Date?? {
            guard let box = cache.object(forKey: key as NSString) else { return nil }
            return .some(box.date)
        }

        func set(_ date: Date?, forKey key: String) {
            cache.setObject(CachedCalendarDayBox(date), forKey: key as NSString)
        }
    }
}
