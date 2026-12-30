import Foundation

public enum VerificationTimestamp {
    /// Parses an ISO 8601 instant, with or without fractional seconds.
    public static func parse(_ raw: String) -> Date? {
        CirqueTime.date(from: raw)
    }

    /// Display text such as "Dec 25, 2026, 8:01 PM" in the user's locale and time zone.
    /// Falls back to the raw string when it cannot be parsed.
    public static func display(_ raw: String) -> String {
        guard let date = parse(raw) else { return raw }
        return date.formatted(date: .abbreviated, time: .shortened)
    }
}
