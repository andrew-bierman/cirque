import CirqueCore
import Foundation
import Testing

@Suite("CirqueTime cached date parsing")
struct CirqueTimeTests {
    @Test("Parses standard and fractional ISO-8601 timestamps and serves cached hits")
    func parsesISO8601AndFractional() throws {
        let utc = try #require(CirqueTime.date(from: "2026-12-20T06:00:00Z"))
        let fractional = try #require(CirqueTime.date(from: "2026-12-20T06:00:00.500Z"))
        let offset = try #require(CirqueTime.date(from: "2026-12-19T23:00:00-07:00"))

        #expect(abs(fractional.timeIntervalSince(utc) - 0.5) < 0.001)
        #expect(abs(offset.timeIntervalSince(utc)) < 0.001)
        #expect(CirqueTime.date(from: "2026-12-20T06:00:00Z") == utc)
        #expect(CirqueTime.date(from: "not-a-timestamp") == nil)
        #expect(CirqueTime.date(from: "not-a-timestamp") == nil)
    }

    @Test("Parses Open-Meteo local minute and second hourly timestamps with timezone isolation")
    func parsesOpenMeteoLocalHourlyTimestamps() throws {
        let denver = try #require(TimeZone(identifier: "America/Denver"))
        let zurich = try #require(TimeZone(identifier: "Europe/Zurich"))

        let minuteDate = try #require(CirqueTime.hourlyDate(from: "2026-12-20T06:30", timeZone: denver))
        let secondDate = try #require(CirqueTime.hourlyDate(from: "2026-12-20T06:30:00", timeZone: denver))
        let zurichDate = try #require(CirqueTime.hourlyDate(from: "2026-12-20T06:30", timeZone: zurich))

        #expect(minuteDate == secondDate)
        // America/Denver (UTC-7) vs Europe/Zurich (UTC+1) in December is 8 hours apart.
        #expect(abs(minuteDate.timeIntervalSince(zurichDate) - 8 * 3600) < 0.001)
        #expect(CirqueTime.hourlyDate(from: "2026-02-30T12:00", timeZone: denver) == nil)
    }

    @Test("HourlyPoint.parsedDate delegates to CirqueTime.hourlyDate")
    func hourlyPointParsedDateWorksForISOAndLocal() throws {
        let makePoint: (String) -> HourlyPoint = { time in
            HourlyPoint(
                time: time,
                tempC: -5,
                apparentTempC: -9,
                precipMm: 2,
                snowfallCm: 3,
                snowP10Cm: 2,
                snowP90Cm: 4,
                slr: 15,
                windKph: 20,
                windGustKph: 35,
                windDirDeg: 270,
                freezingLevelM: 2200,
                snowLineM: 2000,
                precipProbPct: 80,
                cloudCoverPct: 90,
                visibilityM: 4000,
                snowQuality: .dry
            )
        }

        let isoPoint = makePoint("2026-12-20T06:00:00Z")
        let localPoint = makePoint("2026-12-20T06:00")
        let badPoint = makePoint("invalid")

        #expect(isoPoint.parsedDate == CirqueTime.date(from: "2026-12-20T06:00:00Z"))
        #expect(localPoint.parsedDate != nil)
        #expect(badPoint.parsedDate == nil)
    }
}
