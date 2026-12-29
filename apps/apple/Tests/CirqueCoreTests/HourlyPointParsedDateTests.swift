import CirqueCore
import Foundation
import Testing

/// Hourly chart x-axis hours come from `HourlyPoint.parsedDate`. Open-Meteo style times
/// (no zone, e.g. `2026-12-24T12:00`) used to fail to parse, so the chart lost its hours.
@Suite("HourlyPoint.parsedDate timestamp formats")
struct HourlyPointParsedDateTests {
    private func makePoint(time: String) -> HourlyPoint {
        HourlyPoint(
            time: time, tempC: -6, apparentTempC: -10, precipMm: 2, snowfallCm: 3, snowP10Cm: 1.5,
            snowP90Cm: 4.5, slr: 15, windKph: 18, windGustKph: 30, windDirDeg: 290,
            freezingLevelM: 2100, snowLineM: 1900, precipProbPct: 80, cloudCoverPct: 90,
            visibilityM: 3200, snowQuality: .blower
        )
    }

    private func utc(_ date: Date) -> DateComponents {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(secondsFromGMT: 0)!
        return calendar.dateComponents([.year, .month, .day, .hour, .minute, .second], from: date)
    }

    @Test("Zone-less Open-Meteo times (minute-only and with seconds) are read as local time",
          arguments: ["2026-12-24T12:00", "2026-12-24T12:00:00"])
    func zonelessIsLocal(time: String) throws {
        let date = try #require(makePoint(time: time).parsedDate)
        var local = Calendar(identifier: .gregorian)
        local.timeZone = TimeZone.current
        let c = local.dateComponents([.year, .month, .day, .hour, .minute, .second], from: date)
        #expect((c.year, c.month, c.day, c.hour, c.minute, c.second) == (2026, 12, 24, 12, 0, 0))
    }

    @Test("A zone-less minute-only time is not mistaken for UTC")
    func minuteOnlyNotUtc() throws {
        let zoneless = try #require(makePoint(time: "2026-12-24T12:00").parsedDate)
        let zulu = try #require(makePoint(time: "2026-12-24T12:00:00Z").parsedDate)
        #expect(zoneless.timeIntervalSince(zulu) == Double(-TimeZone.current.secondsFromGMT(for: zulu)))
    }

    @Test("Zulu, numeric offset and fractional-second timestamps keep their instant",
          arguments: [
            ("2026-12-24T12:00:00Z", 12, 0, 0.0),
            ("2026-12-24T14:00:00+02:00", 12, 0, 0.0),
            ("2026-12-24T07:00:00-05:00", 12, 0, 0.0),
            ("2026-12-24T12:00:00.500Z", 12, 0, 0.5),
          ])
    func zonedInstants(time: String, hour: Int, minute: Int, fraction: Double) throws {
        let date = try #require(makePoint(time: time).parsedDate)
        let c = utc(date)
        #expect((c.year, c.month, c.day, c.hour, c.minute) == (2026, 12, 24, hour, minute))
        #expect(abs(date.timeIntervalSince1970.truncatingRemainder(dividingBy: 1) - fraction) < 0.001)
    }

    @Test("Hourly points are distinguishable by parsed date and ordered in time")
    func orderedHours() throws {
        let a = try #require(makePoint(time: "2026-12-24T12:00").parsedDate)
        let b = try #require(makePoint(time: "2026-12-24T13:00").parsedDate)
        #expect(b.timeIntervalSince(a) == 3600)
    }

    @Test("Garbage and date-only strings yield nil", arguments: ["", "2026-12-24", "12:00", "2026-13-40T99:00", "tomorrow"])
    func invalid(time: String) {
        #expect(makePoint(time: time).parsedDate == nil)
    }
}
