import Charts
import CirqueCore
import Foundation
import SwiftUI

extension ResortDetailView {
    func atmosphericChartSection(band: BandForecast) -> some View {
        let limit = screen.hourlyHorizon.hourLimit
        let slice = band.hourly.prefix(limit)
        let points = Self.makeAtmosphericPoints(from: slice, unitSystem: store.unitSystem)
        let dates = points.map(\.date)
        let bounds = StormWaveAnalyzer.atmosphericBounds(
            for: slice,
            unitSystem: store.unitSystem,
            fallbackSLR: band.avgSlr24h
        )
        let waves = StormWaveAnalyzer.detectWaves(in: band.hourly, limit: limit)

        return AtmosphericProfileChartCard(
            horizonLabel: screen.hourlyHorizon.rawValue,
            mode: screen.atmosphericChartMode,
            points: points,
            dates: dates,
            bounds: bounds,
            waves: waves,
            unitSystem: store.unitSystem,
            onSelectMode: { screen.atmosphericChartMode = $0 }
        )
        .equatable()
    }

    func elevationComparisonSection(forecast: ForecastResponse) -> some View {
        let unitLabel = CirqueUnits.snowUnitLabel(store.unitSystem)
        let horizons: [(String, (BandForecast) -> Double)] = [
            ("24h", { $0.snow24h.p50Cm }),
            ("48h", { $0.snow48h.p50Cm }),
            ("7d", { $0.snow7d.p50Cm })
        ]
        var barPoints: [ElevationSnowBarPoint] = []
        barPoints.reserveCapacity(horizons.count * ElevationBandKey.allCases.count)
        for (horizon, extractor) in horizons {
            for key in ElevationBandKey.allCases {
                let bandForecast = forecast.bands[key]
                barPoints.append(
                    ElevationSnowBarPoint(
                        id: "\(horizon)-\(key.rawValue)",
                        horizon: horizon,
                        bandLabel: key.title,
                        snow: CirqueUnits.snowValue(extractor(bandForecast), unit: store.unitSystem)
                    )
                )
            }
        }

        let activeBand = forecast.bands[store.selectedBand]
        let slice = activeBand.hourly.prefix(screen.hourlyHorizon.hourLimit)
        let slrPoints = Self.makeAtmosphericPoints(from: slice, unitSystem: store.unitSystem)
        let slrDates = slrPoints.map(\.date)
        let bounds = StormWaveAnalyzer.atmosphericBounds(
            for: slice,
            unitSystem: store.unitSystem,
            fallbackSLR: activeBand.avgSlr24h
        )
        let bandElevations = ElevationBandKey.allCases.map { key in
            ElevationBandBadgeData(
                key: key,
                elevationText: store.formatElevation(forecast.bands[key].elevationM),
                isSelected: key == store.selectedBand
            )
        }

        return ElevationComparisonChartCard(
            unitLabel: unitLabel,
            unitSystem: store.unitSystem,
            selectedBandTitle: store.selectedBand.title,
            horizonLabel: screen.hourlyHorizon.rawValue,
            is24hHorizon: screen.hourlyHorizon == .h24,
            avgSlr24h: activeBand.avgSlr24h,
            bandElevations: bandElevations,
            barPoints: barPoints,
            slrPoints: slrPoints,
            slrDates: slrDates,
            bounds: bounds
        )
        .equatable()
    }

    func snowfallChartSection(band: BandForecast) -> some View {
        let unitLabel = CirqueUnits.snowUnitLabel(store.unitSystem)
        let points = band.daily.map { day in
            DailyChartPoint(
                id: day.id,
                label: "\(day.dayName) \(day.date.suffix(2))",
                p10: CirqueUnits.snowValue(day.snow.p10Cm, unit: store.unitSystem),
                p50: CirqueUnits.snowValue(day.snow.p50Cm, unit: store.unitSystem),
                p90: CirqueUnits.snowValue(day.snow.p90Cm, unit: store.unitSystem),
                p50Text: store.formatSnow(day.snow.p50Cm),
                rangeText: store.formatSnowRange(day.snow)
            )
        }

        return DailySnowfallChartCard(
            unitLabel: unitLabel,
            points: points
        )
        .equatable()
    }

    private static func makeAtmosphericPoints(
        from slice: ArraySlice<HourlyPoint>,
        unitSystem: UnitSystem
    ) -> [AtmosphericChartPoint] {
        guard let first = slice.first else { return [] }
        let baseDate = first.parsedDate ?? Date()
        var points: [AtmosphericChartPoint] = []
        points.reserveCapacity(slice.count)
        for (index, hour) in slice.enumerated() {
            let date = hour.parsedDate ?? baseDate.addingTimeInterval(Double(index) * 3600)
            let temp = unitSystem == .imperial ? CirqueUnits.celsiusToFahrenheit(hour.tempC) : hour.tempC
            let chill = unitSystem == .imperial ? CirqueUnits.celsiusToFahrenheit(hour.apparentTempC) : hour.apparentTempC
            let wind = unitSystem == .imperial ? CirqueUnits.kphToMph(hour.windKph) : hour.windKph
            let gust = unitSystem == .imperial ? CirqueUnits.kphToMph(hour.windGustKph) : hour.windGustKph
            points.append(
                AtmosphericChartPoint(
                    id: "\(index)-\(hour.id)",
                    date: date,
                    temp: temp,
                    apparentTemp: chill,
                    wind: wind,
                    gust: gust,
                    slr: hour.slr
                )
            )
        }
        return points
    }
}

private struct DailyChartPoint: Identifiable, Equatable, Sendable {
    let id: String
    let label: String
    let p10: Double
    let p50: Double
    let p90: Double
    let p50Text: String
    let rangeText: String
}

private struct AtmosphericChartPoint: Identifiable, Equatable, Sendable {
    let id: String
    let date: Date
    let temp: Double
    let apparentTemp: Double
    let wind: Double
    let gust: Double
    let slr: Double
}

private struct ElevationSnowBarPoint: Identifiable, Equatable, Sendable {
    let id: String
    let horizon: String
    let bandLabel: String
    let snow: Double
}

private struct ElevationBandBadgeData: Identifiable, Equatable, Sendable {
    let key: ElevationBandKey
    let elevationText: String
    let isSelected: Bool

    var id: String { key.rawValue }
}

// MARK: - Interactive Daily Snowfall Chart

private struct DailySnowfallChartCard: View, Equatable {
    let unitLabel: String
    let points: [DailyChartPoint]

    @State private var selectedLabel: String?

    nonisolated static func == (lhs: Self, rhs: Self) -> Bool {
        lhs.unitLabel == rhs.unitLabel && lhs.points == rhs.points
    }

    private var selectedPoint: DailyChartPoint? {
        guard let selectedLabel else { return nil }
        return points.first { $0.label == selectedLabel }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Label("Forecast Snowfall & Confidence Band", systemImage: "chart.bar.fill")
                    .font(.headline)
                Spacer()
                Text("p50 + p10–p90 (\(unitLabel))")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }

            if let selected = selectedPoint {
                HStack(spacing: 10) {
                    Text(selected.label)
                        .font(.caption.weight(.bold))
                    Text(selected.p50Text)
                        .font(.caption.weight(.bold).monospacedDigit())
                        .foregroundStyle(.cyan)
                    Spacer()
                    Text("Range \(selected.rangeText)")
                        .font(.caption2.monospacedDigit())
                        .foregroundStyle(.secondary)
                }
                .padding(.horizontal, 10)
                .padding(.vertical, 6)
                .cirqueGlassSurface(in: RoundedRectangle(cornerRadius: 10, style: .continuous))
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
                    .foregroundStyle(
                        selectedLabel == nil || selectedLabel == point.label
                            ? Color.cyan.gradient
                            : Color.cyan.opacity(0.35).gradient
                    )
                    .cornerRadius(6)

                    if selectedLabel == point.label {
                        RuleMark(x: .value("Selected", point.label))
                            .foregroundStyle(Color.cyan.opacity(0.55))
                            .lineStyle(StrokeStyle(lineWidth: 1, dash: [3, 3]))
                    }
                }
                .chartXSelection(value: $selectedLabel)
                .chartYAxisLabel(unitLabel)
                .frame(height: 190)
                .sensoryFeedback(.selection, trigger: selectedLabel)
            }
        }
        .padding(16)
        .cirqueGlassCard(cornerRadius: 18)
    }
}

// MARK: - Interactive Atmospheric Profile & Storm Wave Jump Chart

private struct AtmosphericProfileChartCard: View, Equatable {
    let horizonLabel: String
    let mode: AtmosphericChartMode
    let points: [AtmosphericChartPoint]
    let dates: [Date]
    let bounds: AtmosphericSeriesBounds
    let waves: [StormWave]
    let unitSystem: UnitSystem
    let onSelectMode: @MainActor (AtmosphericChartMode) -> Void

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var selectedDate: Date?

    nonisolated static func == (lhs: Self, rhs: Self) -> Bool {
        lhs.horizonLabel == rhs.horizonLabel
            && lhs.mode == rhs.mode
            && lhs.points == rhs.points
            && lhs.bounds == rhs.bounds
            && lhs.waves == rhs.waves
            && lhs.unitSystem == rhs.unitSystem
    }

    private var modeBinding: Binding<AtmosphericChartMode> {
        Binding(
            get: { mode },
            set: { next in
                if next != mode {
                    onSelectMode(next)
                }
            }
        )
    }

    private var tempUnitLabel: String { unitSystem == .imperial ? "°F" : "°C" }
    private var windUnitLabel: String { unitSystem == .imperial ? "mph" : "km/h" }

    private var selectedPoint: AtmosphericChartPoint? {
        guard let selectedDate, !points.isEmpty else { return nil }
        guard let idx = StormWaveAnalyzer.nearestIndex(in: dates, to: selectedDate) else {
            return nil
        }
        return points[idx]
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Label(
                    "\(horizonLabel) Atmospheric Profile",
                    systemImage: mode == .tempChill ? "thermometer.medium" : "wind"
                )
                .font(.headline)
                Spacer()
                Text(mode == .tempChill ? tempUnitLabel : windUnitLabel)
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }

            Picker("Atmospheric Metric", selection: modeBinding) {
                ForEach(AtmosphericChartMode.allCases) { option in
                    Text(option.rawValue).tag(option)
                }
            }
            .pickerStyle(.segmented)
            .labelsHidden()
            .sensoryFeedback(.selection, trigger: mode)

            if !waves.isEmpty {
                stormWaveJumpBar
            }

            if let selected = selectedPoint {
                scrubInspector(for: selected)
            }

            if points.isEmpty {
                Text("No \(horizonLabel) atmospheric data available.")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            } else if mode == .tempChill {
                tempChillChart(selected: selectedPoint)
            } else {
                windGustsChart(selected: selectedPoint)
            }
        }
        .padding(16)
        .cirqueGlassCard(cornerRadius: 18)
        .sensoryFeedback(.selection, trigger: selectedPoint?.id)
    }

    private var stormWaveJumpBar: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            CirqueGlassContainer(spacing: 6) {
                HStack(spacing: 6) {
                    ForEach(waves) { wave in
                        let isSelected = wave.peakDate != nil && selectedPoint?.date == wave.peakDate
                        Button {
                            withAnimation(reduceMotion ? nil : .snappy) {
                                if isSelected {
                                    selectedDate = nil
                                } else {
                                    selectedDate = wave.peakDate
                                }
                            }
                        } label: {
                            HStack(spacing: 4) {
                                Image(systemName: wave.isMajor ? "cloud.snow.fill" : "snowflake")
                                    .font(.caption2)
                                Text("Wave \(wave.index) · \(CirqueUnits.formatSnow(wave.totalSnowCm, unit: unitSystem, decimals: 0))")
                                    .font(.caption2.weight(.semibold).monospacedDigit())
                            }
                            .padding(.horizontal, 9)
                            .padding(.vertical, 5)
                            .foregroundStyle(isSelected ? .cyan : .primary)
                            .cirqueGlassSurface(
                                in: Capsule(),
                                tint: isSelected ? .cyan : nil,
                                interactive: true
                            )
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(
                            "Inspect Storm Wave \(wave.index) peak, \(CirqueUnits.formatSnow(wave.totalSnowCm, unit: unitSystem, decimals: 0)) over \(wave.durationHours) hours"
                        )
                    }
                }
            }
        }
    }

    private func scrubInspector(for point: AtmosphericChartPoint) -> some View {
        HStack(spacing: 10) {
            Text(point.date.formatted(.dateTime.weekday(.abbreviated).hour()))
                .font(.caption.weight(.bold).monospacedDigit())
            if mode == .tempChill {
                Text("Temp \(Int(point.temp.rounded()))\(tempUnitLabel)")
                    .font(.caption.weight(.semibold).monospacedDigit())
                    .foregroundStyle(.orange)
                Text("Chill \(Int(point.apparentTemp.rounded()))\(tempUnitLabel)")
                    .font(.caption.weight(.semibold).monospacedDigit())
                    .foregroundStyle(.cyan)
            } else {
                Text("Wind \(Int(point.wind.rounded())) \(windUnitLabel)")
                    .font(.caption.weight(.semibold).monospacedDigit())
                    .foregroundStyle(.teal)
                Text("Gusts \(Int(point.gust.rounded())) \(windUnitLabel)")
                    .font(.caption.weight(.semibold).monospacedDigit())
                    .foregroundStyle(.indigo)
            }
            Spacer(minLength: 4)
            Button("Clear", systemImage: "xmark.circle.fill") {
                selectedDate = nil
            }
            .labelStyle(.iconOnly)
            .buttonStyle(.plain)
            .font(.caption)
            .foregroundStyle(.secondary)
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 6)
        .cirqueGlassSurface(in: RoundedRectangle(cornerRadius: 10, style: .continuous))
    }

    private func tempChillChart(selected: AtmosphericChartPoint?) -> some View {
        let freezingValue = unitSystem == .imperial ? 32.0 : 0.0
        let freezingLabel = unitSystem == .imperial ? "32°F" : "0°C"

        return VStack(alignment: .leading, spacing: 8) {
            Chart {
                ForEach(points) { point in
                    AreaMark(
                        x: .value("Time", point.date),
                        yStart: .value("Min", bounds.tempYMin),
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

                if let selected {
                    RuleMark(x: .value("Selected", selected.date))
                        .foregroundStyle(Color.primary.opacity(0.35))
                        .lineStyle(StrokeStyle(lineWidth: 1, dash: [3, 3]))
                    PointMark(x: .value("Time", selected.date), y: .value("Temp", selected.temp))
                        .foregroundStyle(Color.orange)
                    PointMark(x: .value("Time", selected.date), y: .value("Wind Chill", selected.apparentTemp))
                        .foregroundStyle(Color.cyan)
                }
            }
            .chartXSelection(value: $selectedDate)
            .chartYScale(domain: bounds.tempYMin...bounds.tempYMax)
            .chartYAxisLabel(tempUnitLabel)
            .frame(height: 190)

            HStack(spacing: 14) {
                ChartLegendSwatch(label: "Temp", color: .orange, dashed: false)
                ChartLegendSwatch(label: "Wind Chill", color: .cyan, dashed: true)
                ChartLegendSwatch(label: "Freezing (\(freezingLabel))", color: .blue, dashed: true)
                Spacer()
            }
        }
    }

    private func windGustsChart(selected: AtmosphericChartPoint?) -> some View {
        let windHoldThreshold = unitSystem == .imperial ? 35.0 : 56.0
        let windHoldLabel = unitSystem == .imperial ? "35 mph" : "56 km/h"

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

                if let selected {
                    RuleMark(x: .value("Selected", selected.date))
                        .foregroundStyle(Color.primary.opacity(0.35))
                        .lineStyle(StrokeStyle(lineWidth: 1, dash: [3, 3]))
                    PointMark(x: .value("Time", selected.date), y: .value("Wind", selected.wind))
                        .foregroundStyle(Color.teal)
                    PointMark(x: .value("Time", selected.date), y: .value("Gusts", selected.gust))
                        .foregroundStyle(Color.indigo)
                }
            }
            .chartXSelection(value: $selectedDate)
            .chartYScale(domain: 0.0...bounds.windYMax)
            .chartYAxisLabel(windUnitLabel)
            .frame(height: 190)

            HStack(spacing: 14) {
                ChartLegendSwatch(label: "Sustained", color: .teal, dashed: false)
                ChartLegendSwatch(label: "Gusts", color: .indigo, dashed: false)
                ChartLegendSwatch(label: "Wind Hold (\(windHoldLabel))", color: .red, dashed: true)
                Spacer()
            }
        }
    }
}

// MARK: - Elevation Band & SLR Trend Card

private struct ElevationComparisonChartCard: View, Equatable {
    let unitLabel: String
    let unitSystem: UnitSystem
    let selectedBandTitle: String
    let horizonLabel: String
    let is24hHorizon: Bool
    let avgSlr24h: Double
    let bandElevations: [ElevationBandBadgeData]
    let barPoints: [ElevationSnowBarPoint]
    let slrPoints: [AtmosphericChartPoint]
    let slrDates: [Date]
    let bounds: AtmosphericSeriesBounds

    @State private var selectedSlrDate: Date?

    nonisolated static func == (lhs: Self, rhs: Self) -> Bool {
        lhs.unitLabel == rhs.unitLabel
            && lhs.unitSystem == rhs.unitSystem
            && lhs.selectedBandTitle == rhs.selectedBandTitle
            && lhs.horizonLabel == rhs.horizonLabel
            && lhs.is24hHorizon == rhs.is24hHorizon
            && lhs.avgSlr24h == rhs.avgSlr24h
            && lhs.bandElevations == rhs.bandElevations
            && lhs.barPoints == rhs.barPoints
            && lhs.slrPoints == rhs.slrPoints
            && lhs.bounds == rhs.bounds
    }

    private var selectedSlrPoint: AtmosphericChartPoint? {
        guard let selectedSlrDate, !slrPoints.isEmpty,
              let idx = StormWaveAnalyzer.nearestIndex(in: slrDates, to: selectedSlrDate) else {
            return nil
        }
        return slrPoints[idx]
    }

    private var tempUnitLabel: String { unitSystem == .imperial ? "°F" : "°C" }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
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
                ForEach(bandElevations) { item in
                    HStack(spacing: 4) {
                        Circle()
                            .fill(elevationBandColor(item.key))
                            .frame(width: 7, height: 7)
                        Text("\(item.key.title) \(item.elevationText)")
                            .font(.caption2.weight(item.isSelected ? .bold : .medium))
                            .foregroundStyle(item.isSelected ? .primary : .secondary)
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
                Label("\(selectedBandTitle) SLR Trend (\(horizonLabel))", systemImage: "sparkles")
                    .font(.subheadline.weight(.semibold))
                Spacer()
                Text(
                    is24hHorizon
                        ? String(format: "24h avg %.1f:1", avgSlr24h)
                        : String(format: "24h %.1f:1 · %@ %.1f:1", avgSlr24h, horizonLabel, bounds.avgSLR)
                )
                .font(.caption.weight(.medium).monospacedDigit())
                .foregroundStyle(.cyan)
                .cirqueNumericTransition(value: bounds.avgSLR)
            }

            if let selected = selectedSlrPoint {
                HStack(spacing: 10) {
                    Text(selected.date.formatted(.dateTime.weekday(.abbreviated).hour()))
                        .font(.caption.weight(.bold).monospacedDigit())
                    Text(String(format: "SLR %.1f:1", selected.slr))
                        .font(.caption.weight(.semibold).monospacedDigit())
                        .foregroundStyle(.cyan)
                    Text("\(Int(selected.temp.rounded()))\(tempUnitLabel)")
                        .font(.caption.monospacedDigit())
                        .foregroundStyle(.secondary)
                    Spacer(minLength: 4)
                    Button("Clear", systemImage: "xmark.circle.fill") {
                        selectedSlrDate = nil
                    }
                    .labelStyle(.iconOnly)
                    .buttonStyle(.plain)
                    .font(.caption)
                    .foregroundStyle(.secondary)
                }
                .padding(.horizontal, 10)
                .padding(.vertical, 6)
                .cirqueGlassSurface(in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            }

            if slrPoints.isEmpty {
                Text("No hourly SLR data available.")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            } else {
                let selected = selectedSlrPoint
                Chart {
                    ForEach(slrPoints) { point in
                        AreaMark(
                            x: .value("Time", point.date),
                            yStart: .value("Min", bounds.slrYMin),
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

                    if let selected {
                        RuleMark(x: .value("Selected", selected.date))
                            .foregroundStyle(Color.primary.opacity(0.35))
                            .lineStyle(StrokeStyle(lineWidth: 1, dash: [3, 3]))
                        PointMark(x: .value("Time", selected.date), y: .value("SLR", selected.slr))
                            .foregroundStyle(Color.cyan)
                    }
                }
                .chartXSelection(value: $selectedSlrDate)
                .chartYScale(domain: bounds.slrYMin...bounds.slrYMax)
                .chartXAxis(.hidden)
                .chartYAxisLabel(":1")
                .frame(height: 84)
                .sensoryFeedback(.selection, trigger: selected?.id)
            }
        }
        .padding(16)
        .cirqueGlassCard(cornerRadius: 18)
    }

    private func elevationBandColor(_ key: ElevationBandKey) -> Color {
        switch key {
        case .base: .teal
        case .mid: .cyan
        case .summit: .indigo
        }
    }
}

private struct ChartLegendSwatch: View, Equatable {
    let label: String
    let color: Color
    let dashed: Bool

    var body: some View {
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
}
