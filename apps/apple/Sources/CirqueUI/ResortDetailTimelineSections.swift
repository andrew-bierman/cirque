import CirqueCore
import Foundation
import SwiftUI

extension ResortDetailView {
    func hourlyStripSection(band: BandForecast) -> some View {
        let hours = Array(band.hourly.prefix(screen.hourlyHorizon.hourLimit))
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

            if let highlights = band.hourlyHighlights {
                hourlyHighlightsStrip(highlights)
            }

            ScrollViewReader { proxy in
                if dayBuckets.count > 1 {
                    // Scrolls the strip rather than filtering it, so this is a menu of actions, not a picker.
                    Menu {
                        ForEach(dayBuckets, id: \.dayKey) { bucket in
                            Button(bucket.label) {
                                withAnimation {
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
                            VStack(spacing: 5) {
                                Text(formattedHourDayTag(hour))
                                    .font(.caption2)
                                    .foregroundStyle(.tertiary)
                                Text(formattedHour(hour))
                                    .font(.caption2.weight(.semibold))
                                    .foregroundStyle(.secondary)
                                Image(systemName: snowSymbol(for: hour))
                                    .font(.title3)
                                    .foregroundStyle(.cyan)
                                Text(store.formatSnow(hour.snowfallCm))
                                    .font(.subheadline.weight(.bold))
                                if hour.snowP90Cm > hour.snowP10Cm {
                                    Text(
                                        store.formatSnowRange(
                                            SnowRange(
                                                p10Cm: hour.snowP10Cm,
                                                p50Cm: hour.snowfallCm,
                                                p90Cm: hour.snowP90Cm
                                            )
                                        )
                                    )
                                    .font(.caption2)
                                    .foregroundStyle(.secondary)
                                    .lineLimit(1)
                                    .minimumScaleFactor(0.8)
                                }
                                Text(store.formatTemp(hour.tempC))
                                    .font(.caption)
                                Text(store.formatWind(hour.windGustKph))
                                    .font(.caption2)
                                    .foregroundStyle(.secondary)
                                Text("\(String(format: "%.0f:1", hour.slr)) · \(Int(hour.precipProbPct.rounded()))%")
                                    .font(.caption2)
                                    .foregroundStyle(.secondary)
                                    .lineLimit(1)
                            }
                            .frame(width: 76)
                            .padding(.vertical, 10)
                            .padding(.horizontal, 6)
                            .background(Color.primary.opacity(0.05), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                            .accessibilityElement(children: .combine)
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
    private func hourlyHighlightsStrip(_ highlights: HourlyHighlights) -> some View {
        if isCompactWidth {
            LazyVGrid(
                columns: [
                    GridItem(.flexible(), spacing: 8),
                    GridItem(.flexible(), spacing: 8)
                ],
                spacing: 8
            ) {
                hourlyHighlightItems(highlights, expandWidth: true)
            }
        } else {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 10) {
                    hourlyHighlightItems(highlights, expandWidth: false)
                }
            }
        }
    }

    @ViewBuilder
    private func hourlyHighlightItems(_ highlights: HourlyHighlights, expandWidth: Bool) -> some View {
        if let peakSnow = highlights.peakSnowHour {
            highlightPill(
                title: "Peak Snow",
                value: "\(store.formatSnow(peakSnow.snowfallCm))/hr",
                detail: "\(formattedShortTime(peakSnow.time)) • \(String(format: "%.0f:1", peakSnow.slr))",
                expandWidth: expandWidth
            )
        }
        if let peakGust = highlights.peakGustHour {
            highlightPill(
                title: "Peak Gust",
                value: store.formatWind(peakGust.windGustKph),
                detail: formattedShortTime(peakGust.time),
                expandWidth: expandWidth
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

    private func highlightPill(title: String, value: String, detail: String, expandWidth: Bool = false) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(title.uppercased())
                .font(.caption2.weight(.semibold))
                .foregroundStyle(.secondary)
                .lineLimit(1)
            Text(value)
                .font(.caption.weight(.bold))
                .foregroundStyle(.primary)
                .lineLimit(1)
                .minimumScaleFactor(0.85)
            Text(detail)
                .font(.caption2)
                .foregroundStyle(.secondary)
                .lineLimit(1)
        }
        .frame(maxWidth: expandWidth ? .infinity : nil, alignment: .leading)
        .padding(.horizontal, 10)
        .padding(.vertical, 8)
        .background(Color.cyan.opacity(0.09), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
    }

    private func hourlyDayBuckets(
        for hours: [HourlyPoint],
        daily: [DailySummary]
    ) -> [(dayKey: String, label: String, firstHourId: String)] {
        let dayNamesByDate = Dictionary(daily.map { ($0.date, $0.dayName) }, uniquingKeysWith: { first, _ in first })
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
        if let date = try? Date.ISO8601FormatStyle().parse(iso) {
            return date.formatted(.dateTime.weekday(.abbreviated).hour(.defaultDigits(amPM: .abbreviated)))
        }
        return String(iso.dropFirst(11).prefix(5))
    }

    func dailyForecastSection(band: BandForecast) -> some View {
        let days = Array(band.daily.prefix(15))
        let overallMin = days.map(\.tempMinC).min() ?? -10.0
        let overallMax = days.map(\.tempMaxC).max() ?? 0.0
        let span = max(overallMax - overallMin, 1.0)
        let totalSnowCm = days.reduce(0.0) { $0 + $1.snow.p50Cm }

        return VStack(alignment: .leading, spacing: 12) {
            HStack {
                Label("\(days.count)-Day Forecast", systemImage: "calendar")
                    .font(.headline)
                Spacer()
                Text("Total \(store.formatSnow(totalSnowCm))")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(.cyan)
            }

            ForEach(days) { day in
                VStack(alignment: .leading, spacing: 6) {
                    HStack(spacing: 8) {
                        Text(day.dayName)
                            .font(.subheadline.weight(.semibold))
                            .frame(width: 38, alignment: .leading)

                        Text(store.formatSnowRange(day.snow))
                            .font(.subheadline.weight(.bold))
                            .foregroundStyle(.cyan)
                            .frame(minWidth: 56, alignment: .leading)

                        Spacer(minLength: 4)

                        Text(store.formatTemp(day.tempMinC))
                            .font(.caption.monospacedDigit())
                            .foregroundStyle(.secondary)
                            .frame(minWidth: 36, alignment: .trailing)

                        temperatureRangeBar(day: day, overallMin: overallMin, span: span)

                        Text(store.formatTemp(day.tempMaxC))
                            .font(.caption.monospacedDigit().weight(.medium))
                            .frame(minWidth: 36, alignment: .leading)
                    }

                    HStack(spacing: 6) {
                        Text(day.snowQuality.displayName)
                            .font(.caption2.weight(.semibold))
                            .foregroundStyle(.cyan)
                        Text("•")
                            .font(.caption2)
                            .foregroundStyle(.secondary)
                        Text("\(Int(day.confidencePct.rounded()))% conf")
                            .font(.caption2.weight(.medium))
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
                if day.id != days.last?.id {
                    Divider()
                }
            }
        }
        .padding(16)
        .cirqueGlassCard(cornerRadius: 18)
    }

    private func temperatureRangeBar(day: DailySummary, overallMin: Double, span: Double) -> some View {
        GeometryReader { geo in
            let width = max(geo.size.width, 1)
            let lowFrac = max(0.0, min(1.0, (day.tempMinC - overallMin) / span))
            let highFrac = max(lowFrac, min(1.0, (day.tempMaxC - overallMin) / span))
            let startX = width * lowFrac
            let barWidth = min(width - startX, max(8.0, width * (highFrac - lowFrac)))

            ZStack(alignment: .leading) {
                Capsule()
                    .fill(Color.primary.opacity(0.10))
                Capsule()
                    .fill(
                        LinearGradient(
                            colors: temperatureBarColors(minC: day.tempMinC, maxC: day.tempMaxC),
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
