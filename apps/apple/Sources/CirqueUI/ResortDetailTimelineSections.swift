import CirqueCore
import Foundation
import SwiftUI

extension ResortDetailView {
    func hourlyStripSection(band: BandForecast) -> some View {
        let hours = band.hourly.prefix(screen.hourlyHorizon.hourLimit)
        let hourIds: Set<String> = band.hourlyHighlights == nil ? [] : Set(hours.map(\.id))
        let dayBuckets = hourlyDayBuckets(for: hours, daily: band.daily)

        return VStack(alignment: .leading, spacing: 12) {
            HStack {
                Label("Hourly Explorer", systemImage: "clock.fill")
                    .font(.headline)
                Spacer()
                Text("\(hours.count)h")
                    .font(.caption.weight(.semibold).monospacedDigit())
                    .foregroundStyle(.secondary)
            }

            Picker("Horizon", selection: $screen.hourlyHorizon) {
                ForEach(HourlyHorizon.allCases) { horizon in
                    Text(horizon.rawValue).tag(horizon)
                }
            }
            .pickerStyle(.segmented)
            .sensoryFeedback(.selection, trigger: screen.hourlyHorizon)

            ScrollViewReader { proxy in
                if let highlights = band.hourlyHighlights {
                    hourlyHighlightsStrip(
                        highlights,
                        availableHourIds: hourIds,
                        jumpToHour: { hourId in
                            withAnimation(reduceMotion ? nil : .snappy) {
                                proxy.scrollTo(hourId, anchor: .center)
                            }
                        }
                    )
                }

                if dayBuckets.count > 1 {
                    // Scrolls the strip rather than filtering it, so this is a menu of actions, not a picker.
                    Menu {
                        ForEach(dayBuckets, id: \.dayKey) { bucket in
                            Button(bucket.label) {
                                withAnimation(reduceMotion ? nil : .default) {
                                    proxy.scrollTo(bucket.firstHourId, anchor: .leading)
                                }
                            }
                        }
                    } label: {
                        Label("Jump to Day", systemImage: "calendar")
                    }
                    .menuOrder(.fixed)
                    .fixedSize()
                }

                ScrollView(.horizontal, showsIndicators: false) {
                    LazyHStack(spacing: 10) {
                        ForEach(hours) { hour in
                            let rangeText: String? = hour.snowP90Cm > hour.snowP10Cm
                                ? store.formatSnowRange(
                                    SnowRange(
                                        p10Cm: hour.snowP10Cm,
                                        p50Cm: hour.snowfallCm,
                                        p90Cm: hour.snowP90Cm
                                    )
                                )
                                : nil
                            HourlyForecastCard(
                                dayTag: formattedHourDayTag(hour),
                                hourLabel: formattedHour(hour),
                                symbol: snowSymbol(for: hour),
                                snowText: store.formatSnow(hour.snowfallCm),
                                rangeText: rangeText,
                                tempText: store.formatTemp(hour.tempC),
                                windText: store.formatWind(hour.windGustKph),
                                slrPopText: "\(String(format: "%.0f:1", hour.slr)) · \(Int(hour.precipProbPct.rounded()))%",
                                isHeavySnow: hour.snowfallCm >= 2.0,
                                isActiveSnow: hour.snowfallCm >= 0.25
                            )
                            .equatable()
                            .id(hour.id)
                        }
                    }
                }
            }
        }
        .padding(16)
        .cirqueGlassCard(cornerRadius: 18)
    }

    @ViewBuilder
    private func hourlyHighlightsStrip(
        _ highlights: HourlyHighlights,
        availableHourIds: Set<String>,
        jumpToHour: @escaping @MainActor (String) -> Void
    ) -> some View {
        if isCompactWidth {
            LazyVGrid(
                columns: [
                    GridItem(.flexible(), spacing: 8),
                    GridItem(.flexible(), spacing: 8)
                ],
                spacing: 8
            ) {
                hourlyHighlightItems(
                    highlights,
                    expandWidth: true,
                    availableHourIds: availableHourIds,
                    jumpToHour: jumpToHour
                )
            }
        } else {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 10) {
                    hourlyHighlightItems(
                        highlights,
                        expandWidth: false,
                        availableHourIds: availableHourIds,
                        jumpToHour: jumpToHour
                    )
                }
            }
        }
    }

    @ViewBuilder
    private func hourlyHighlightItems(
        _ highlights: HourlyHighlights,
        expandWidth: Bool,
        availableHourIds: Set<String>,
        jumpToHour: @escaping @MainActor (String) -> Void
    ) -> some View {
        if let peakSnow = highlights.peakSnowHour {
            let canJump = availableHourIds.contains(peakSnow.time)
            highlightPill(
                title: "Peak Snow",
                value: "\(store.formatSnow(peakSnow.snowfallCm))/hr",
                detail: "\(formattedShortTime(peakSnow.time)) • \(String(format: "%.0f:1", peakSnow.slr))",
                expandWidth: expandWidth,
                action: canJump ? { jumpToHour(peakSnow.time) } : nil
            )
        }
        if let peakGust = highlights.peakGustHour {
            let canJump = availableHourIds.contains(peakGust.time)
            highlightPill(
                title: "Peak Gust",
                value: store.formatWind(peakGust.windGustKph),
                detail: formattedShortTime(peakGust.time),
                expandWidth: expandWidth,
                action: canJump ? { jumpToHour(peakGust.time) } : nil
            )
        }
        highlightPill(
            title: "Temp Span",
            value: "\(store.formatTemp(highlights.minTempC)) – \(store.formatTemp(highlights.maxTempC))",
            detail: "Horizon",
            expandWidth: expandWidth
        )
        if let minLine = highlights.minSnowLineM, let maxLine = highlights.maxSnowLineM {
            highlightPill(
                title: "Snow Line",
                value: "\(store.formatElevation(minLine)) – \(store.formatElevation(maxLine))",
                detail: "Min – Max",
                expandWidth: expandWidth
            )
        }
        highlightPill(
            title: "24h / 72h / 7d",
            value: "\(store.formatSnow(highlights.total24hSnowCm)) / \(store.formatSnow(highlights.total72hSnowCm))",
            detail: "7d: \(store.formatSnow(highlights.total7dSnowCm))",
            expandWidth: expandWidth
        )
    }

    @ViewBuilder
    private func highlightPill(
        title: String,
        value: String,
        detail: String,
        expandWidth: Bool = false,
        action: (@MainActor () -> Void)? = nil
    ) -> some View {
        let isInteractive = action != nil
        let card = VStack(alignment: .leading, spacing: 3) {
            HStack(spacing: 4) {
                Text(title.uppercased())
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
                if isInteractive {
                    Spacer(minLength: 2)
                    Image(systemName: "arrow.forward.circle")
                        .font(.caption2)
                        .foregroundStyle(.cyan)
                        .accessibilityHidden(true)
                }
            }
            Text(value)
                .font(.caption.weight(.bold).monospacedDigit())
                .foregroundStyle(.primary)
                .lineLimit(1)
                .minimumScaleFactor(0.85)
            Text(detail)
                .font(.caption2.monospacedDigit())
                .foregroundStyle(.secondary)
                .lineLimit(1)
        }
        .frame(maxWidth: expandWidth ? .infinity : nil, alignment: .leading)
        .padding(.horizontal, 10)
        .padding(.vertical, 8)
        .cirqueGlassSurface(
            in: RoundedRectangle(cornerRadius: 12, style: .continuous),
            tint: isInteractive ? .cyan : nil,
            interactive: isInteractive
        )

        if let action {
            Button(action: action) {
                card
            }
            .buttonStyle(.plain)
            .accessibilityHint("Scrolls the hourly strip to \(title.lowercased())")
        } else {
            card
        }
    }

    private func hourlyDayBuckets(
        for hours: ArraySlice<HourlyPoint>,
        daily: [DailySummary]
    ) -> [(dayKey: String, label: String, firstHourId: String)] {
        let dayNamesByDate: [String: String] = daily.isEmpty
            ? [:]
            : Dictionary(daily.map { ($0.date, $0.dayName) }, uniquingKeysWith: { first, _ in first })
        var seen: Set<String> = []
        var buckets: [(dayKey: String, label: String, firstHourId: String)] = []

        for hour in hours {
            let dayKey = String(hour.time.prefix(10))
            guard !dayKey.isEmpty, seen.insert(dayKey).inserted else { continue }
            let label: String
            if let dayName = dayNamesByDate[dayKey] {
                label = "\(dayName) \(dayKey.suffix(2))"
            } else if let date = hour.parsedDate {
                label = date.formatted(.dateTime.weekday(.abbreviated).day())
            } else {
                label = dayKey
            }
            buckets.append((dayKey: dayKey, label: label, firstHourId: hour.id))
        }
        return buckets
    }

    private func formattedHourDayTag(_ hour: HourlyPoint) -> String {
        if let date = hour.parsedDate {
            return date.formatted(.dateTime.weekday(.abbreviated))
        }
        return String(hour.time.prefix(10).suffix(5))
    }

    func formattedShortTime(_ iso: String) -> String {
        if let date = CirqueTime.hourlyDate(from: iso) {
            return date.formatted(.dateTime.weekday(.abbreviated).hour(.defaultDigits(amPM: .abbreviated)))
        }
        return String(iso.dropFirst(11).prefix(5))
    }

    func dailyForecastSection(band: BandForecast) -> some View {
        let days = band.daily.prefix(15)
        var overallMin = Double.infinity
        var overallMax = -Double.infinity
        var totalSnowCm = 0.0
        for day in days {
            if day.tempMinC < overallMin { overallMin = day.tempMinC }
            if day.tempMaxC > overallMax { overallMax = day.tempMaxC }
            totalSnowCm += day.snow.p50Cm
        }
        let resolvedMin = overallMin.isFinite ? overallMin : -10.0
        let resolvedMax = overallMax.isFinite ? overallMax : 0.0
        let span = max(resolvedMax - resolvedMin, 1.0)

        let rows = days.map { day in
            DailyForecastRowData(
                id: day.id,
                dayName: day.dayName,
                snowRangeText: store.formatSnowRange(day.snow),
                tempMinText: store.formatTemp(day.tempMinC),
                tempMaxText: store.formatTemp(day.tempMaxC),
                tempMinC: day.tempMinC,
                tempMaxC: day.tempMaxC,
                snowQuality: day.snowQuality.displayName,
                confidenceText: "\(Int(day.confidencePct.rounded()))% conf",
                summary: CirqueUnits.formatText(day.summary, unit: store.unitSystem)
            )
        }

        return DailyForecastSectionCard(
            rows: rows,
            totalSnowText: store.formatSnow(totalSnowCm),
            overallMin: resolvedMin,
            span: span
        )
        .equatable()
    }

    private func formattedHour(_ hour: HourlyPoint) -> String {
        if let date = hour.parsedDate {
            return date.formatted(.dateTime.hour(.defaultDigits(amPM: .abbreviated)))
        }
        return String(hour.time.dropFirst(11).prefix(5))
    }

    private func snowSymbol(for hour: HourlyPoint) -> String {
        if hour.snowfallCm >= 2.0 {
            return "cloud.snow.fill"
        }
        if hour.windKph >= 35.0 {
            return "wind"
        }
        return "cloud.fill"
    }
}

private struct HourlyForecastCard: View, Equatable {
    let dayTag: String
    let hourLabel: String
    let symbol: String
    let snowText: String
    let rangeText: String?
    let tempText: String
    let windText: String
    let slrPopText: String
    let isHeavySnow: Bool
    let isActiveSnow: Bool

    var body: some View {
        VStack(spacing: 5) {
            Text(dayTag)
                .font(.caption2)
                .foregroundStyle(.tertiary)
            Text(hourLabel)
                .font(.caption2.weight(.semibold).monospacedDigit())
                .foregroundStyle(.secondary)
            Image(systemName: symbol)
                .font(.title3)
                .foregroundStyle(isActiveSnow ? .cyan : .secondary)
            Text(snowText)
                .font(.subheadline.weight(.bold).monospacedDigit())
                .foregroundStyle(isHeavySnow ? .cyan : .primary)
            if let rangeText {
                Text(rangeText)
                    .font(.caption2.monospacedDigit())
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
                    .minimumScaleFactor(0.8)
            }
            Text(tempText)
                .font(.caption.monospacedDigit())
            Text(windText)
                .font(.caption2.monospacedDigit())
                .foregroundStyle(.secondary)
            Text(slrPopText)
                .font(.caption2.monospacedDigit())
                .foregroundStyle(.secondary)
                .lineLimit(1)
        }
        .frame(width: 78)
        .padding(.vertical, 10)
        .padding(.horizontal, 6)
        .background(
            isHeavySnow ? Color.cyan.opacity(0.14) : Color.primary.opacity(0.05),
            in: RoundedRectangle(cornerRadius: 14, style: .continuous)
        )
        .accessibilityElement(children: .combine)
    }
}

private struct DailyForecastRowData: Identifiable, Equatable, Sendable {
    let id: String
    let dayName: String
    let snowRangeText: String
    let tempMinText: String
    let tempMaxText: String
    let tempMinC: Double
    let tempMaxC: Double
    let snowQuality: String
    let confidenceText: String
    let summary: String
}

private struct DailyForecastSectionCard: View, Equatable {
    let rows: [DailyForecastRowData]
    let totalSnowText: String
    let overallMin: Double
    let span: Double

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Label("\(rows.count)-Day Forecast", systemImage: "calendar")
                    .font(.headline)
                Spacer()
                Text("Total \(totalSnowText)")
                    .font(.caption.weight(.semibold).monospacedDigit())
                    .foregroundStyle(.cyan)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 3)
                    .cirqueGlassSurface(in: Capsule(), tint: .cyan)
            }

            ForEach(rows) { day in
                VStack(alignment: .leading, spacing: 6) {
                    HStack(spacing: 8) {
                        Text(day.dayName)
                            .font(.subheadline.weight(.semibold))
                            .frame(width: 38, alignment: .leading)

                        Text(day.snowRangeText)
                            .font(.subheadline.weight(.bold).monospacedDigit())
                            .foregroundStyle(.cyan)
                            .frame(minWidth: 56, alignment: .leading)

                        Spacer(minLength: 4)

                        Text(day.tempMinText)
                            .font(.caption.monospacedDigit())
                            .foregroundStyle(.secondary)
                            .frame(minWidth: 36, alignment: .trailing)

                        temperatureRangeBar(minC: day.tempMinC, maxC: day.tempMaxC)

                        Text(day.tempMaxText)
                            .font(.caption.monospacedDigit().weight(.medium))
                            .frame(minWidth: 36, alignment: .leading)
                    }

                    HStack(spacing: 6) {
                        Text(day.snowQuality)
                            .font(.caption2.weight(.semibold))
                            .foregroundStyle(.cyan)
                        Text("•")
                            .font(.caption2)
                            .foregroundStyle(.secondary)
                        Text(day.confidenceText)
                            .font(.caption2.weight(.medium).monospacedDigit())
                            .foregroundStyle(.secondary)
                        Text("•")
                            .font(.caption2)
                            .foregroundStyle(.secondary)
                        Text(day.summary)
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                }
                .padding(.vertical, 6)
                if day.id != rows.last?.id {
                    Divider()
                }
            }
        }
        .padding(16)
        .cirqueGlassCard(cornerRadius: 18)
    }

    private func temperatureRangeBar(minC: Double, maxC: Double) -> some View {
        GeometryReader { geo in
            let width = max(geo.size.width, 1)
            let lowFrac = max(0.0, min(1.0, (minC - overallMin) / span))
            let highFrac = max(lowFrac, min(1.0, (maxC - overallMin) / span))
            let startX = width * lowFrac
            let barWidth = min(width - startX, max(8.0, width * (highFrac - lowFrac)))

            ZStack(alignment: .leading) {
                Capsule()
                    .fill(Color.primary.opacity(0.10))
                Capsule()
                    .fill(
                        LinearGradient(
                            colors: temperatureBarColors(minC: minC, maxC: maxC),
                            startPoint: .leading,
                            endPoint: .trailing
                        )
                    )
                    .frame(width: barWidth)
                    .offset(x: startX)
            }
        }
        .frame(minWidth: 64, maxWidth: 112)
        .frame(height: 6)
    }

    private func temperatureBarColors(minC: Double, maxC: Double) -> [Color] {
        if maxC <= -8.0 {
            return [.indigo, .blue, .cyan]
        }
        if maxC <= 0.0 {
            return [.blue, .cyan, .mint]
        }
        if minC < 0.0 {
            return [.cyan, .mint, .yellow, .orange]
        }
        return [.mint, .yellow, .orange]
    }
}
