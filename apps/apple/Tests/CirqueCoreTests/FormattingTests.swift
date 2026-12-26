import CirqueCore
import Foundation
import Testing

@Suite("Unit formatting & cached-age labels")
struct FormattingTests {
    @Test("formatCachedAge switches unit exactly at the minute, hour and day boundaries")
    @MainActor
    func formatCachedAgeBoundaries() {
        let now = Date(timeIntervalSince1970: 1_765_351_200)
        let cases: [(TimeInterval, String)] = [
            (0, "1 min ago"),
            (59, "1 min ago"),
            (59.9, "1 min ago"),
            (60, "1 min ago"),
            (119, "1 min ago"),
            (120, "2 min ago"),
            (3599, "59 min ago"),
            (3600, "1 h ago"),
            (7199, "1 h ago"),
            (86_399, "23 h ago"),
            (86_400, "24 h ago"),
            (172_799, "47 h ago"),
            (172_800, "2 days ago"),
            (2_592_000, "30 days ago")
        ]
        for (elapsed, expected) in cases {
            let label = ResortStore.formatCachedAge(since: now.addingTimeInterval(-elapsed), now: now)
            #expect(label == expected, "elapsed \(elapsed) s")
        }
    }

    @Test("formatCachedAge clamps a cache date in the future to the freshest label")
    @MainActor
    func formatCachedAgeFutureDate() {
        let now = Date(timeIntervalSince1970: 1_765_351_200)
        #expect(ResortStore.formatCachedAge(since: now.addingTimeInterval(1), now: now) == "1 min ago")
        #expect(ResortStore.formatCachedAge(since: now.addingTimeInterval(86_400), now: now) == "1 min ago")
    }

    @Test("UnitSystem exposes stable raw values and labels")
    func unitSystemLabels() {
        #expect(UnitSystem.allCases == [.imperial, .metric])
        #expect(UnitSystem.imperial.rawValue == "imperial")
        #expect(UnitSystem.metric.rawValue == "metric")
        #expect(UnitSystem.imperial.id == "imperial")
        #expect(UnitSystem.imperial.shortLabel == "US")
        #expect(UnitSystem.metric.shortLabel == "SI")
        #expect(UnitSystem.imperial.title == "Imperial (°F, in, ft)")
        #expect(UnitSystem.metric.title == "Metric (°C, cm, m)")
        #expect(UnitSystem(rawValue: "kelvin") == nil)
    }

    @Test("Snow values, labels and formatting in both unit systems")
    func snowFormatting() {
        #expect(CirqueUnits.snowValue(25.4, unit: .metric) == 25.4)
        #expect(abs(CirqueUnits.snowValue(25.4, unit: .imperial) - 10.0) < 0.000_001)
        #expect(CirqueUnits.snowUnitLabel(.metric) == "cm")
        #expect(CirqueUnits.snowUnitLabel(.imperial) == "in")

        #expect(CirqueUnits.formatSnow(0, unit: .metric) == "0.0 cm")
        #expect(CirqueUnits.formatSnow(0, unit: .imperial) == "0.0\"")
        #expect(CirqueUnits.formatSnow(18.6, unit: .metric, decimals: 0) == "19 cm")
        #expect(CirqueUnits.formatSnow(30.48, unit: .imperial, decimals: 0) == "12\"")
        #expect(CirqueUnits.formatSnow(2.54, unit: .imperial, decimals: 2) == "1.00\"")
        #expect(CirqueUnits.formatSnow(101.6, unit: .metric, decimals: 2) == "101.60 cm")

        // Pinned behaviour: a tiny negative amount keeps its sign after rounding to zero.
        #expect(CirqueUnits.formatSnow(-0.04, unit: .metric) == "-0.0 cm")
    }

    @Test("Snow ranges round each end to a whole number in both unit systems")
    func snowRangeFormatting() {
        let range = SnowRange(p10Cm: 2.4, p50Cm: 5.0, p90Cm: 7.6)
        #expect(CirqueUnits.formatSnowRange(range, unit: .metric) == "2–8 cm")
        #expect(CirqueUnits.formatSnowRange(range, unit: .imperial) == "1–3\"")

        // A low end that rounds to negative zero prints as plain zero.
        let nearZero = SnowRange(p10Cm: -0.3, p50Cm: 1.0, p90Cm: 2.4)
        #expect(CirqueUnits.formatSnowRange(nearZero, unit: .metric) == "0–2 cm")
        #expect(CirqueUnits.formatSnowRange(nearZero, unit: .imperial) == "0–1\"")
    }

    @Test("Temperatures round to whole degrees and never print negative zero")
    func temperatureFormatting() {
        #expect(CirqueUnits.formatTemp(-8.6, unit: .metric) == "-9°C")
        #expect(CirqueUnits.formatTemp(0.5, unit: .metric) == "1°C")
        #expect(CirqueUnits.formatTemp(-0.5, unit: .metric) == "-1°C")
        #expect(CirqueUnits.formatTemp(-40, unit: .metric) == "-40°C")
        #expect(CirqueUnits.formatTemp(-40, unit: .imperial) == "-40°F")
        #expect(CirqueUnits.formatTemp(0, unit: .imperial) == "32°F")
        #expect(CirqueUnits.formatTemp(100, unit: .imperial) == "212°F")
        #expect(CirqueUnits.formatTemp(-10, unit: .imperial) == "14°F")

        // Values that round to -0.0 print "0", not "-0".
        #expect(CirqueUnits.formatTemp(-0.4, unit: .metric) == "0°C")
        #expect(CirqueUnits.formatTemp(-0.0, unit: .metric) == "0°C")
        #expect(CirqueUnits.formatTemp(0.4, unit: .metric) == "0°C")
        #expect(CirqueUnits.formatTemp(-18, unit: .imperial) == "0°F")  // -0.4 °F
        #expect(CirqueUnits.formatTemp(-17.6, unit: .imperial) == "0°F")  // +0.32 °F
    }

    @Test("Wind speeds round to whole units in both unit systems")
    func windFormatting() {
        #expect(CirqueUnits.formatWind(42.4, unit: .metric) == "42 km/h")
        #expect(CirqueUnits.formatWind(42.5, unit: .metric) == "43 km/h")
        #expect(CirqueUnits.formatWind(100, unit: .imperial) == "62 mph")
        #expect(CirqueUnits.formatWind(0, unit: .imperial) == "0 mph")
        #expect(CirqueUnits.formatWind(-0.2, unit: .metric) == "0 km/h")
    }

    @Test("Elevations convert and round before locale-aware grouping")
    func elevationFormatting() {
        // Grouping separators follow the test machine's locale, so expectations use the same formatter.
        let metres = 2945
        let feet = 9662  // 2945 m × 3.28084 = 9662.07 ft
        let zero = 0
        #expect(CirqueUnits.formatElevation(2945, unit: .metric) == "\(metres.formatted(.number.grouping(.automatic))) m")
        #expect(CirqueUnits.formatElevation(2944.6, unit: .metric) == "\(metres.formatted(.number.grouping(.automatic))) m")
        #expect(CirqueUnits.formatElevation(2945, unit: .imperial) == "\(feet.formatted(.number.grouping(.automatic))) ft")
        #expect(CirqueUnits.formatElevation(-0.2, unit: .metric) == "\(zero.formatted(.number.grouping(.automatic))) m")
        #expect(CirqueUnits.formatElevation(0, unit: .imperial) == "\(zero.formatted(.number.grouping(.automatic))) ft")
        #expect(CirqueUnits.formatElevation(2945, unit: .imperial).hasSuffix(" ft"))
        #expect(CirqueUnits.formatElevation(2945, unit: .metric).hasSuffix(" m"))
    }
}
