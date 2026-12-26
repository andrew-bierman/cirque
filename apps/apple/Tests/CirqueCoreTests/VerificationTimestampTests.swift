import CirqueCore
import Foundation
import Testing

@Suite("Verification timestamp formatting")
struct VerificationTimestampTests {
    private func expected(_ date: Date) -> String {
        date.formatted(date: .abbreviated, time: .shortened)
    }

    @Test("Formats fractional-second Z timestamps")
    func fractionalZ() {
        let date = Date(timeIntervalSince1970: 1_798_254_071) // 2026-12-26T03:01:11Z
        #expect(VerificationTimestamp.display("2026-12-26T03:01:11.019Z") == expected(date))
    }

    @Test("Formats whole-second Z timestamps")
    func wholeSecondZ() {
        let date = Date(timeIntervalSince1970: 1_798_254_071)
        #expect(VerificationTimestamp.display("2026-12-26T03:01:11Z") == expected(date))
    }

    @Test("Honors numeric offsets")
    func offset() {
        let date = Date(timeIntervalSince1970: 1_798_254_071)
        #expect(VerificationTimestamp.display("2026-12-25T20:01:11-07:00") == expected(date))
        #expect(VerificationTimestamp.display("2026-12-25T20:01:11.500-07:00") != "2026-12-25T20:01:11.500-07:00")
    }

    @Test("Never shows the raw ISO string when it parses")
    func notRaw() {
        #expect(!VerificationTimestamp.display("2026-12-26T03:01:11.019Z").contains("T03:"))
    }

    @Test("Falls back to the raw string when unparseable")
    func invalidFallsBack() {
        #expect(VerificationTimestamp.display("not a date") == "not a date")
        #expect(VerificationTimestamp.display("") == "")
    }

    @Test("Accuracy copy no longer claims every station is a SNOTEL snow stake")
    func accuracyCopy() throws {
        let url = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("Sources/CirqueUI/AccuracyView.swift")
        let source = try String(contentsOf: url, encoding: .utf8)
        #expect(!source.contains("snow stakes"))
        #expect(source.contains("SNOTEL and station observations"))
    }
}
