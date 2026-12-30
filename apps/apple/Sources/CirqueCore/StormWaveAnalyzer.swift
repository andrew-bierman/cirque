import Foundation

/// A coherent snowfall wave detected in an hourly forecast sequence.
public struct StormWave: Sendable, Equatable, Identifiable {
    public var id: String { startTime }

    public let index: Int
    public let startTime: String
    public let endTime: String
    public let peakTime: String
    public let startDate: Date?
    public let endDate: Date?
    public let peakDate: Date?
    public let totalSnowCm: Double
    public let peakRateCmPerHour: Double
    public let durationHours: Int
    public let peakHourOffset: Int
    public let minTempC: Double
    public let maxWindGustKph: Double

    /// Waves delivering at least 15 cm (~6 in) count as major powder cycles.
    public var isMajor: Bool {
        totalSnowCm >= 15.0
    }

    public init(
        index: Int,
        startTime: String,
        endTime: String,
        peakTime: String,
        startDate: Date?,
        endDate: Date?,
        peakDate: Date?,
        totalSnowCm: Double,
        peakRateCmPerHour: Double,
        durationHours: Int,
        peakHourOffset: Int,
        minTempC: Double,
        maxWindGustKph: Double
    ) {
        self.index = index
        self.startTime = startTime
        self.endTime = endTime
        self.peakTime = peakTime
        self.startDate = startDate
        self.endDate = endDate
        self.peakDate = peakDate
        self.totalSnowCm = totalSnowCm
        self.peakRateCmPerHour = peakRateCmPerHour
        self.durationHours = durationHours
        self.peakHourOffset = peakHourOffset
        self.minTempC = minTempC
        self.maxWindGustKph = maxWindGustKph
    }
}

/// Precomputed Y-axis domains and SLR summary from a single scan of hourly points.
public struct AtmosphericSeriesBounds: Sendable, Equatable {
    public let tempYMin: Double
    public let tempYMax: Double
    public let windYMax: Double
    public let slrYMin: Double
    public let slrYMax: Double
    public let avgSLR: Double

    public init(
        tempYMin: Double,
        tempYMax: Double,
        windYMax: Double,
        slrYMin: Double,
        slrYMax: Double,
        avgSLR: Double
    ) {
        self.tempYMin = tempYMin
        self.tempYMax = tempYMax
        self.windYMax = windYMax
        self.slrYMin = slrYMin
        self.slrYMax = slrYMax
        self.avgSLR = avgSLR
    }
}

/// Detects storm waves, computes chart domains in a single pass, and resolves scrub lookups in O(log N).
public enum StormWaveAnalyzer: Sendable {
    /// Minimum hourly snowfall (cm/h) considered active storm accumulation.
    public static let activeHourThresholdCm: Double = 0.25
    /// Brief dry lulls of up to 2 hours stay within the same storm wave.
    public static let maxGapHours: Int = 2
    /// Minimum cumulative snowfall (cm) to surface as a storm wave.
    public static let minWaveTotalCm: Double = 2.0

    public static func detectWaves(in hourly: [HourlyPoint], limit: Int = 168) -> [StormWave] {
        let slice = hourly.prefix(max(0, limit))
        guard !slice.isEmpty else { return [] }

        var waves: [StormWave] = []
        var activeStart: Int?
        var lastActive: Int = 0
        var totalSnow: Double = 0
        var peakRate: Double = 0
        var peakOffset: Int = 0
        var minTemp: Double = .infinity
        var maxGust: Double = 0

        func flushWave() {
            guard let start = activeStart, totalSnow >= minWaveTotalCm else {
                activeStart = nil
                return
            }
            let startPoint = hourly[start]
            let endPoint = hourly[lastActive]
            let peakPoint = hourly[peakOffset]
            waves.append(
                StormWave(
                    index: waves.count + 1,
                    startTime: startPoint.time,
                    endTime: endPoint.time,
                    peakTime: peakPoint.time,
                    startDate: startPoint.parsedDate,
                    endDate: endPoint.parsedDate,
                    peakDate: peakPoint.parsedDate,
                    totalSnowCm: totalSnow,
                    peakRateCmPerHour: peakRate,
                    durationHours: (lastActive - start) + 1,
                    peakHourOffset: peakOffset,
                    minTempC: minTemp.isFinite ? minTemp : peakPoint.tempC,
                    maxWindGustKph: maxGust
                )
            )
            activeStart = nil
        }

        for (index, point) in slice.enumerated() {
            let rate = point.snowfallCm.isFinite ? max(0, point.snowfallCm) : 0
            if rate >= activeHourThresholdCm {
                if let start = activeStart {
                    if index - lastActive - 1 > maxGapHours {
                        flushWave()
                        activeStart = index
                        lastActive = index
                        totalSnow = rate
                        peakRate = rate
                        peakOffset = index
                        minTemp = point.tempC
                        maxGust = point.windGustKph
                    } else {
                        _ = start
                        lastActive = index
                        totalSnow += rate
                        if rate > peakRate {
                            peakRate = rate
                            peakOffset = index
                        }
                        if point.tempC < minTemp { minTemp = point.tempC }
                        if point.windGustKph > maxGust { maxGust = point.windGustKph }
                    }
                } else {
                    activeStart = index
                    lastActive = index
                    totalSnow = rate
                    peakRate = rate
                    peakOffset = index
                    minTemp = point.tempC
                    maxGust = point.windGustKph
                }
            } else if activeStart != nil, index - lastActive > maxGapHours {
                flushWave()
            }
        }

        flushWave()
        return waves
    }

    /// O(log N) nearest-timestamp lookup for interactive Swift Charts scrubbing.
    public static func nearestIndex(in sortedDates: [Date], to target: Date) -> Int? {
        guard !sortedDates.isEmpty else { return nil }
        if sortedDates.count == 1 { return 0 }
        if target <= sortedDates[0] { return 0 }
        let last = sortedDates.count - 1
        if target >= sortedDates[last] { return last }

        var low = 0
        var high = last
        while low < high {
            let mid = low + (high - low) / 2
            if sortedDates[mid] < target {
                low = mid + 1
            } else {
                high = mid
            }
        }
        let prev = max(0, low - 1)
        let prevDelta = abs(target.timeIntervalSince(sortedDates[prev]))
        let currDelta = abs(sortedDates[low].timeIntervalSince(target))
        return prevDelta <= currDelta ? prev : low
    }

    /// Computes temperature, wind, and SLR chart domains in one linear scan with zero intermediate arrays.
    public static func atmosphericBounds(
        for hours: ArraySlice<HourlyPoint>,
        unitSystem: UnitSystem,
        fallbackSLR: Double = 10.0
    ) -> AtmosphericSeriesBounds {
        let freezingValue = unitSystem == .imperial ? 32.0 : 0.0
        let windHoldThreshold = unitSystem == .imperial ? 35.0 : 56.0

        guard !hours.isEmpty else {
            return AtmosphericSeriesBounds(
                tempYMin: floor(freezingValue - 4.0),
                tempYMax: ceil(freezingValue + 4.0),
                windYMax: max(ceil(windHoldThreshold * 1.15), 10.0),
                slrYMin: max(0.0, floor(fallbackSLR - 2.0)),
                slrYMax: max(4.0, ceil(fallbackSLR + 2.0)),
                avgSLR: fallbackSLR
            )
        }

        var minTemp = freezingValue
        var maxTemp = freezingValue
        var maxWind = windHoldThreshold
        var minSLR = Double.infinity
        var maxSLR = -Double.infinity
        var slrSum = 0.0

        for hour in hours {
            let temp = unitSystem == .imperial ? CirqueUnits.celsiusToFahrenheit(hour.tempC) : hour.tempC
            let chill = unitSystem == .imperial ? CirqueUnits.celsiusToFahrenheit(hour.apparentTempC) : hour.apparentTempC
            if temp < minTemp { minTemp = temp }
            if chill < minTemp { minTemp = chill }
            if temp > maxTemp { maxTemp = temp }
            if chill > maxTemp { maxTemp = chill }

            let wind = unitSystem == .imperial ? CirqueUnits.kphToMph(hour.windKph) : hour.windKph
            let gust = unitSystem == .imperial ? CirqueUnits.kphToMph(hour.windGustKph) : hour.windGustKph
            if wind > maxWind { maxWind = wind }
            if gust > maxWind { maxWind = gust }

            if hour.slr < minSLR { minSLR = hour.slr }
            if hour.slr > maxSLR { maxSLR = hour.slr }
            slrSum += hour.slr
        }

        let tempPad = max((maxTemp - minTemp) * 0.12, 2.0)
        let resolvedMinSLR = max(0.0, floor((minSLR.isFinite ? minSLR : 8.0) - 2.0))
        let resolvedMaxSLR = max(resolvedMinSLR + 4.0, ceil((maxSLR.isFinite ? maxSLR : 16.0) + 2.0))

        return AtmosphericSeriesBounds(
            tempYMin: floor(minTemp - tempPad),
            tempYMax: ceil(maxTemp + tempPad),
            windYMax: max(ceil(maxWind * 1.15), 10.0),
            slrYMin: resolvedMinSLR,
            slrYMax: resolvedMaxSLR,
            avgSLR: slrSum / Double(hours.count)
        )
    }
}
