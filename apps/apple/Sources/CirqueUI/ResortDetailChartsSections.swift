import Charts
import CirqueCore
import Foundation
import SwiftUI

extension ResortDetailView {
    private struct DailyChartPoint: Identifiable {
        let id: String
        let label: String
        let p10: Double
        let p50: Double
        let p90: Double
    }

    private struct AtmosphericChartPoint: Identifiable, Sendable {
        let id: String
        let date: Date
        let temp: Double
        let apparentTemp: Double
        let wind: Double
        let gust: Double
        let slr: Double
    }

    private struct ElevationSnowBarPoint: Identifiable, Sendable {
        let id: String
        let horizon: String
        let bandLabel: String
        let snow: Double
    }

    func atmosphericChartSection(band: BandForecast) -> some View {
        let points = atmosphericPoints(for: band)
        let tempUnitLabel = store.unitSystem == .imperial ? "°F" : "°C"
        let windUnitLabel = store.unitSystem == .imperial ? "mph" : "km/h"

        return VStack(alignment: .leading, spacing: 12) {
            HStack {
                Label(
                    "\(screen.hourlyHorizon.rawValue) Atmospheric Profile",
                    systemImage: screen.atmosphericChartMode == .tempChill ? "thermometer.medium" : "wind"
                )
                .font(.headline)
                Spacer()
                Text(screen.atmosphericChartMode == .tempChill ? tempUnitLabel : windUnitLabel)
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }

            Picker("Atmospheric Metric", selection: $screen.atmosphericChartMode) {
                ForEach(AtmosphericChartMode.allCases) { mode in
                    Text(mode.rawValue).tag(mode)
                }
            }
            .pickerStyle(.segmented)
            .labelsHidden()

            if points.isEmpty {
                Text("No \(screen.hourlyHorizon.rawValue) atmospheric data available.")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            } else if screen.atmosphericChartMode == .tempChill {
                tempChillChart(points: points, unitLabel: tempUnitLabel)
            } else {
                windGustsChart(points: points, unitLabel: windUnitLabel)
            }
        }
        .padding(16)
        .cirqueGlassCard(cornerRadius: 18)
    }

    private func tempChillChart(points: [AtmosphericChartPoint], unitLabel: String) -> some View {
        let freezingValue = store.unitSystem == .imperial ? 32.0 : 0.0
        let freezingLabel = store.unitSystem == .imperial ? "32°F" : "0°C"
        let minVal = min(
            points.map(\.temp).min() ?? freezingValue,
            points.map(\.apparentTemp).min() ?? freezingValue,
            freezingValue
        )
        let maxVal = max(
            points.map(\.temp).max() ?? freezingValue,
            points.map(\.apparentTemp).max() ?? freezingValue,
            freezingValue
        )
        let pad = max((maxVal - minVal) * 0.12, 2.0)
        let yMin = floor(minVal - pad)
        let yMax = ceil(maxVal + pad)

        return VStack(alignment: .leading, spacing: 8) {
            Chart {
                ForEach(points) { point in
                    AreaMark(
                        x: .value("Time", point.date),
                        yStart: .value("Min", yMin),
                        yEnd: .value("Temp", point.temp)
                    )
                    .interpolationMethod(.catmullRom)
                    .foregroundStyle(
                        LinearGradient(
                            colors: [Color.orange.opacity(0.24), Color.orange.opacity(0.02)],
                            startPoint: .top,
                            endPoint: .bottom
                        )
                    )

                    LineMark(
                        x: .value("Time", point.date),
                        y: .value("Temp", point.temp),
                        series: .value("Series", "Temp")
                    )
                    .interpolationMethod(.catmullRom)
                    .foregroundStyle(Color.orange)
                    .lineStyle(StrokeStyle(lineWidth: 2))

                    LineMark(
                        x: .value("Time", point.date),
                        y: .value("Wind Chill", point.apparentTemp),
                        series: .value("Series", "Wind Chill")
                    )
                    .interpolationMethod(.catmullRom)
                    .foregroundStyle(Color.cyan)
                    .lineStyle(StrokeStyle(lineWidth: 1.75, dash: [5, 4]))

                    if points.count == 1 {
                        PointMark(
                            x: .value("Time", point.date),
                            y: .value("Temp", point.temp)
                        )
                        .foregroundStyle(Color.orange)

                        PointMark(
                            x: .value("Time", point.date),
                            y: .value("Wind Chill", point.apparentTemp)
                        )
                        .foregroundStyle(Color.cyan)
                    }
                }

                RuleMark(y: .value("Freezing", freezingValue))
                    .foregroundStyle(Color.blue.opacity(0.65))
                    .lineStyle(StrokeStyle(lineWidth: 1, dash: [4, 3]))
                    .annotation(position: .top, alignment: .trailing) {
                        Text("Freezing \(freezingLabel)")
                            .font(.caption2.weight(.semibold))
                            .foregroundStyle(.blue)
                    }
            }
            .chartYScale(domain: yMin...yMax)
            .chartYAxisLabel(unitLabel)
            .frame(height: 190)

            HStack(spacing: 14) {
                chartLegendSwatch(label: "Temp", color: .orange, dashed: false)
                chartLegendSwatch(label: "Wind Chill", color: .cyan, dashed: true)
                chartLegendSwatch(label: "Freezing (\(freezingLabel))", color: .blue, dashed: true)
                Spacer()
            }
        }
    }

    private func windGustsChart(points: [AtmosphericChartPoint], unitLabel: String) -> some View {
        let windHoldThreshold = store.unitSystem == .imperial ? 35.0 : 56.0
        let windHoldLabel = store.unitSystem == .imperial ? "35 mph" : "56 km/h"
        let maxWind = max(
            points.map(\.gust).max() ?? 0.0,
            points.map(\.wind).max() ?? 0.0,
            windHoldThreshold
        )
        let yMax = max(ceil(maxWind * 1.15), 10.0)

        return VStack(alignment: .leading, spacing: 8) {
            Chart {
                ForEach(points) { point in
                    AreaMark(
                        x: .value("Time", point.date),
                        yStart: .value("Min", 0.0),
                        yEnd: .value("Wind", point.wind)
                    )
                    .interpolationMethod(.catmullRom)
                    .foregroundStyle(
                        LinearGradient(
                            colors: [Color.teal.opacity(0.24), Color.teal.opacity(0.02)],
                            startPoint: .top,
                            endPoint: .bottom
                        )
                    )

                    LineMark(
                        x: .value("Time", point.date),
                        y: .value("Wind", point.wind),
                        series: .value("Series", "Sustained Wind")
                    )
                    .interpolationMethod(.catmullRom)
                    .foregroundStyle(Color.teal)
                    .lineStyle(StrokeStyle(lineWidth: 2))

                    LineMark(
                        x: .value("Time", point.date),
                        y: .value("Gusts", point.gust),
                        series: .value("Series", "Gusts")
                    )
                    .interpolationMethod(.catmullRom)
                    .foregroundStyle(Color.indigo)
                    .lineStyle(StrokeStyle(lineWidth: 1.75))

                    if points.count == 1 {
                        PointMark(
                            x: .value("Time", point.date),
                            y: .value("Wind", point.wind)
                        )
                        .foregroundStyle(Color.teal)

                        PointMark(
                            x: .value("Time", point.date),
                            y: .value("Gusts", point.gust)
                        )
                        .foregroundStyle(Color.indigo)
                    }
                }

                RuleMark(y: .value("Wind Hold", windHoldThreshold))
                    .foregroundStyle(Color.red.opacity(0.7))
                    .lineStyle(StrokeStyle(lineWidth: 1, dash: [4, 3]))
                    .annotation(position: .top, alignment: .trailing) {
                        Text("Wind Hold \(windHoldLabel)")
                            .font(.caption2.weight(.semibold))
                            .foregroundStyle(.red)
                    }
            }
            .chartYScale(domain: 0.0...yMax)
            .chartYAxisLabel(unitLabel)
            .frame(height: 190)

            HStack(spacing: 14) {
                chartLegendSwatch(label: "Sustained", color: .teal, dashed: false)
                chartLegendSwatch(label: "Gusts", color: .indigo, dashed: false)
                chartLegendSwatch(label: "Wind Hold (\(windHoldLabel))", color: .red, dashed: true)
                Spacer()
            }
        }
    }

    private func chartLegendSwatch(label: String, color: Color, dashed: Bool) -> some View {
        HStack(spacing: 5) {
            if dashed {
                HStack(spacing: 2) {
                    Capsule().fill(color).frame(width: 5, height: 2)
                    Capsule().fill(color).frame(width: 5, height: 2)
                }
            } else {
                Capsule().fill(color).frame(width: 12, height: 2.5)
            }
            Text(label)
                .font(.caption2)
                .foregroundStyle(.secondary)
        }
    }

    func elevationComparisonSection(forecast: ForecastResponse) -> some View {
        let unitLabel = CirqueUnits.snowUnitLabel(store.unitSystem)
        let horizons: [(String, (BandForecast) -> Double)] = [
            ("24h", { $0.snow24h.p50Cm }),
            ("48h", { $0.snow48h.p50Cm }),
            ("7d", { $0.snow7d.p50Cm })
        ]
        let barPoints: [ElevationSnowBarPoint] = horizons.flatMap { horizon, extractor in
            ElevationBandKey.allCases.map { key in
                let bandForecast = forecast.bands[key]
                return ElevationSnowBarPoint(
                    id: "\(horizon)-\(key.rawValue)",
                    horizon: horizon,
                    bandLabel: key.title,
                    snow: CirqueUnits.snowValue(extractor(bandForecast), unit: store.unitSystem)
                )
            }
        }
        let activeBand = forecast.bands[store.selectedBand]
        let slrPoints = atmosphericPoints(for: activeBand)
        let slrHorizonAvg = slrPoints.isEmpty
            ? activeBand.avgSlr24h
            : slrPoints.map(\.slr).reduce(0.0, +) / Double(slrPoints.count)

        return VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 8) {
                Label("Elevation Band Comparison", systemImage: "mountain.2.fill")
                    .font(.headline)
                    .lineLimit(1)
                    .minimumScaleFactor(0.82)
                Spacer(minLength: 6)
                Text("Base · Mid · Summit (\(unitLabel))")
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
                    .fixedSize()
            }

            HStack(spacing: 12) {
                ForEach(ElevationBandKey.allCases) { key in
                    let bandItem = forecast.bands[key]
                    let isSelected = key == store.selectedBand
                    HStack(spacing: 4) {
                        Circle()
                            .fill(elevationBandColor(key))
                            .frame(width: 7, height: 7)
                        Text("\(key.title) \(store.formatElevation(bandItem.elevationM))")
                            .font(.caption2.weight(isSelected ? .bold : .medium))
                            .foregroundStyle(isSelected ? .primary : .secondary)
                    }
                }
                Spacer()
            }

            Chart(barPoints) { point in
                BarMark(
                    x: .value("Window", point.horizon),
                    y: .value("Snow", point.snow)
                )
                .position(by: .value("Band", point.bandLabel))
                .foregroundStyle(by: .value("Band", point.bandLabel))
                .cornerRadius(4)
            }
            .chartForegroundStyleScale([
                ElevationBandKey.base.title: Color.teal,
                ElevationBandKey.mid.title: Color.cyan,
                ElevationBandKey.summit.title: Color.indigo
            ])
            .chartYAxisLabel(unitLabel)
            .frame(height: 190)

            Divider()

            HStack {
                Label("\(store.selectedBand.title) SLR Trend (\(screen.hourlyHorizon.rawValue))", systemImage: "sparkles")
                    .font(.subheadline.weight(.semibold))
                Spacer()
                Text(
                    screen.hourlyHorizon == .h24
                        ? String(format: "24h avg %.1f:1", activeBand.avgSlr24h)
                        : String(format: "24h %.1f:1 · %@ %.1f:1", activeBand.avgSlr24h, screen.hourlyHorizon.rawValue, slrHorizonAvg)
                )
                    .font(.caption.weight(.medium))
                    .foregroundStyle(.cyan)
                    .contentTransition(.numericText())
                    .animation(.snappy, value: store.selectedBand)
            }

            if slrPoints.isEmpty {
                Text("No hourly SLR data available.")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            } else {
                let slrValues = slrPoints.map(\.slr)
                let minSlr = max(0.0, floor((slrValues.min() ?? 8.0) - 2.0))
                let maxSlr = max(minSlr + 4.0, ceil((slrValues.max() ?? 16.0) + 2.0))

                Chart {
                    ForEach(slrPoints) { point in
                        AreaMark(
                            x: .value("Time", point.date),
                            yStart: .value("Min", minSlr),
                            yEnd: .value("SLR", point.slr)
                        )
                        .interpolationMethod(.catmullRom)
                        .foregroundStyle(
                            LinearGradient(
                                colors: [Color.cyan.opacity(0.24), Color.cyan.opacity(0.02)],
                                startPoint: .top,
                                endPoint: .bottom
                            )
                        )

                        LineMark(
                            x: .value("Time", point.date),
                            y: .value("SLR", point.slr)
                        )
                        .interpolationMethod(.catmullRom)
                        .foregroundStyle(Color.cyan)
                        .lineStyle(StrokeStyle(lineWidth: 2))

                        if slrPoints.count == 1 {
                            PointMark(
                                x: .value("Time", point.date),
                                y: .value("SLR", point.slr)
                            )
                            .foregroundStyle(Color.cyan)
                        }
                    }
                }
                .chartYScale(domain: minSlr...maxSlr)
                .chartXAxis(.hidden)
                .chartYAxisLabel(":1")
                .frame(height: 84)
            }
        }
        .padding(16)
        .cirqueGlassCard(cornerRadius: 18)
    }

    private func atmosphericPoints(for band: BandForecast) -> [AtmosphericChartPoint] {
        let hours = Array(band.hourly.prefix(screen.hourlyHorizon.hourLimit))
        let baseDate = hours.first?.parsedDate ?? Date()

        return hours.enumerated().map { index, hour in
            let date = hour.parsedDate ?? baseDate.addingTimeInterval(Double(index) * 3600)
            return AtmosphericChartPoint(
                id: "\(index)-\(hour.id)",
                date: date,
                temp: tempValue(hour.tempC),
                apparentTemp: tempValue(hour.apparentTempC),
                wind: windValue(hour.windKph),
                gust: windValue(hour.windGustKph),
                slr: hour.slr
            )
        }
    }

    private func tempValue(_ tempC: Double) -> Double {
        switch store.unitSystem {
        case .imperial: CirqueUnits.celsiusToFahrenheit(tempC)
        case .metric: tempC
        }
    }

    private func windValue(_ windKph: Double) -> Double {
        switch store.unitSystem {
        case .imperial: CirqueUnits.kphToMph(windKph)
        case .metric: windKph
        }
    }

    private func elevationBandColor(_ key: ElevationBandKey) -> Color {
        switch key {
        case .base: .teal
        case .mid: .cyan
        case .summit: .indigo
        }
    }

    func snowfallChartSection(band: BandForecast) -> some View {
        let unitLabel = CirqueUnits.snowUnitLabel(store.unitSystem)
        let points = band.daily.map { day in
            DailyChartPoint(
                id: day.id,
                label: "\(day.dayName) \(day.date.suffix(2))",
                p10: CirqueUnits.snowValue(day.snow.p10Cm, unit: store.unitSystem),
                p50: CirqueUnits.snowValue(day.snow.p50Cm, unit: store.unitSystem),
                p90: CirqueUnits.snowValue(day.snow.p90Cm, unit: store.unitSystem)
            )
        }
        return VStack(alignment: .leading, spacing: 12) {
            HStack {
                Label("Forecast Snowfall & Confidence Band", systemImage: "chart.bar.fill")
                    .font(.headline)
                Spacer()
                Text("p50 + p10–p90 (\(unitLabel))")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }

            if points.isEmpty {
                Text("No daily forecast data available.")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            } else {
                Chart(points) { point in
                    AreaMark(
                        x: .value("Day", point.label),
                        yStart: .value("Low", point.p10),
                        yEnd: .value("High", point.p90)
                    )
                    .foregroundStyle(Color.cyan.opacity(0.22))

                    BarMark(
                        x: .value("Day", point.label),
                        y: .value("Snow", point.p50)
                    )
                    .foregroundStyle(Color.cyan.gradient)
                    .cornerRadius(6)
                }
                .chartYAxisLabel(unitLabel)
                .frame(height: 190)
            }
        }
        .padding(16)
        .cirqueGlassCard(cornerRadius: 18)
    }

}
