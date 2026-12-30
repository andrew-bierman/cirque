import CirqueCore
import Foundation
import Testing

@Suite("Storm wave analyzer, O(log N) scrub lookup, and atmospheric bounds")
struct StormWaveAnalyzerTests {
    private func makeHour(
        offsetHours: Int,
        snowfallCm: Double,
        tempC: Double = -6.0,
        apparentTempC: Double = -11.0,
        windKph: Double = 22.0,
        gustKph: Double = 36.0,
        slr: Double = 13.0
    ) -> HourlyPoint {
        let base = Date(timeIntervalSince1970: 1_765_440_000) // 2025-12-11T08:00:00Z
        let date = base.addingTimeInterval(Double(offsetHours) * 3600)
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime]
        return HourlyPoint(
            time: formatter.string(from: date),
            tempC: tempC,
            apparentTempC: apparentTempC,
            precipMm: snowfallCm,
            snowfallCm: snowfallCm,
            snowP10Cm: snowfallCm * 0.7,
            snowP90Cm: snowfallCm * 1.3,
            slr: slr,
            windKph: windKph,
            windGustKph: gustKph,
            windDirDeg: 270,
            freezingLevelM: 2100,
            snowLineM: 1800,
            precipProbPct: snowfallCm > 0 ? 85 : 10,
            cloudCoverPct: 80,
            visibilityM: 4000,
            snowQuality: .dryPowder
        )
    }

    @Test("Detects storm waves, merges short 1–2h lulls, and splits distinct cycles")
    func detectsMergesAndSplitsWaves() throws {
        // Wave 1: hours 0, 1, lull at 2–3 (2h gap -> merged), active at 4 -> 5h wave, total 18 cm (major)
        // Dry gap: hours 5, 6, 7 (3h gap > maxGapHours -> splits)
        // Wave 2: hours 8, 9 -> 2h wave, total 5 cm (minor)
        // Flurry: hour 14 -> 0.5 cm (< minWaveTotalCm -> dropped)
        let rates: [Double] = [3.0, 6.0, 0.0, 0.1, 9.0, 0.0, 0.0, 0.0, 2.0, 3.0, 0.0, 0.0, 0.0, 0.0, 0.5]
        let hours = rates.enumerated().map { idx, rate in
            makeHour(
                offsetHours: idx,
                snowfallCm: rate,
                tempC: idx == 4 ? -12.0 : -5.0,
                gustKph: idx == 1 ? 65.0 : 30.0
            )
        }

        let waves = StormWaveAnalyzer.detectWaves(in: hours)
        #expect(waves.count == 2)

        let first = try #require(waves.first)
        #expect(first.index == 1)
        #expect(first.totalSnowCm == 18.0)
        #expect(first.peakRateCmPerHour == 9.0)
        #expect(first.peakHourOffset == 4)
        #expect(first.durationHours == 5)
        #expect(first.minTempC == -12.0)
        #expect(first.maxWindGustKph == 65.0)
        #expect(first.isMajor)

        let second = waves[1]
        #expect(second.index == 2)
        #expect(second.totalSnowCm == 5.0)
        #expect(second.peakRateCmPerHour == 3.0)
        #expect(second.peakHourOffset == 9)
        #expect(second.durationHours == 2)
        #expect(!second.isMajor)
    }

    @Test("Binary search finds nearest timestamp across boundary and midpoint dates")
    func binarySearchNearestDate() {
        let base = Date(timeIntervalSince1970: 1_765_440_000)
        let dates = (0..<10).map { base.addingTimeInterval(Double($0) * 3600) }

        #expect(StormWaveAnalyzer.nearestIndex(in: [], to: base) == nil)
        #expect(StormWaveAnalyzer.nearestIndex(in: [base], to: base.addingTimeInterval(999)) == 0)
        #expect(StormWaveAnalyzer.nearestIndex(in: dates, to: base.addingTimeInterval(-500)) == 0)
        #expect(StormWaveAnalyzer.nearestIndex(in: dates, to: base.addingTimeInterval(20 * 3600)) == 9)
        #expect(StormWaveAnalyzer.nearestIndex(in: dates, to: dates[4]) == 4)
        #expect(StormWaveAnalyzer.nearestIndex(in: dates, to: dates[3].addingTimeInterval(1200)) == 3)
        #expect(StormWaveAnalyzer.nearestIndex(in: dates, to: dates[3].addingTimeInterval(2400)) == 4)
    }

    @Test("Single-pass atmospheric bounds calculate metric and imperial domains accurately")
    func singlePassAtmosphericBounds() {
        let hours = [
            makeHour(offsetHours: 0, snowfallCm: 2.0, tempC: -10.0, apparentTempC: -18.0, windKph: 30.0, gustKph: 70.0, slr: 14.0),
            makeHour(offsetHours: 1, snowfallCm: 3.0, tempC: 2.0, apparentTempC: -4.0, windKph: 20.0, gustKph: 40.0, slr: 10.0)
        ]

        let metric = StormWaveAnalyzer.atmosphericBounds(for: hours[...], unitSystem: .metric)
        #expect(metric.tempYMin < -18.0)
        #expect(metric.tempYMax > 2.0)
        #expect(metric.windYMax >= 70.0)
        #expect(metric.slrYMin == 8.0)
        #expect(metric.slrYMax == 16.0)
        #expect(metric.avgSLR == 12.0)

        let imperial = StormWaveAnalyzer.atmosphericBounds(for: hours[...], unitSystem: .imperial)
        #expect(imperial.tempYMin < 0.0)
        #expect(imperial.tempYMax > 35.6)
        #expect(imperial.windYMax > 43.0)
        #expect(imperial.avgSLR == 12.0)

        let empty = StormWaveAnalyzer.atmosphericBounds(
            for: ArraySlice<HourlyPoint>(),
            unitSystem: .metric,
            fallbackSLR: 11.0
        )
        #expect(empty.avgSLR == 11.0)
        #expect(empty.slrYMin == 9.0)
        #expect(empty.slrYMax == 13.0)
    }

    @Test("Bundled Alta forecast runs cleanly through storm wave detection")
    func bundledAltaSmokeTest() throws {
        let alta = try CirqueFixtures.loadAltaForecast()
        let waves = StormWaveAnalyzer.detectWaves(in: alta.bands.mid.hourly)
        for wave in waves {
            #expect(wave.totalSnowCm >= StormWaveAnalyzer.minWaveTotalCm)
            #expect(wave.durationHours >= 1)
            #expect(wave.peakRateCmPerHour > 0)
        }
    }
}
