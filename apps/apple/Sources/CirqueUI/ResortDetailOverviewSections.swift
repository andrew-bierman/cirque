import CirqueCore
import Foundation
import SwiftUI

extension ResortDetailView {
    func heroHeader(forecast: ForecastResponse, band: BandForecast) -> some View {
        VStack(alignment: .leading, spacing: 14) {
            let headerLayout = dynamicTypeSize.isAccessibilitySize
                ? AnyLayout(VStackLayout(alignment: .leading, spacing: 10))
                : AnyLayout(HStackLayout(alignment: .top))
            headerLayout {
                VStack(alignment: .leading, spacing: 4) {
                    Text(forecast.region.uppercased())
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(.secondary)
                    Text(forecast.resortName)
                        .font(.title.bold())
                    Text("\(store.formatElevation(band.elevationM)) • \(band.snowQuality.displayName)")
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                        .cirqueNumericTransition(value: store.selectedBand)
                }
                if !dynamicTypeSize.isAccessibilitySize { Spacer() }
                VStack(alignment: dynamicTypeSize.isAccessibilitySize ? .leading : .trailing, spacing: 6) {
                    if forecast.briefing.powderDayAlert {
                        Label("Powder Alert", systemImage: "snowflake")
                            .font(.caption.weight(.semibold))
                            .padding(.horizontal, 10)
                            .padding(.vertical, 5)
                            .cirqueGlassSurface(in: Capsule(), tint: .cyan)
                            .foregroundStyle(.cyan)
                    }
                    Text(String(format: "Score %.1f/10", band.powderScore))
                        .font(.subheadline.weight(.semibold).monospacedDigit())
                        .padding(.horizontal, 10)
                        .padding(.vertical, 4)
                        .background(Color.accentColor.opacity(0.14), in: Capsule())
                        .cirqueNumericTransition(value: store.selectedBand)
                }
            }

            Text(formattedBriefingText(forecast.briefing.headline))
                .font(.headline)

            let statLayout = dynamicTypeSize.isAccessibilitySize
                ? AnyLayout(VStackLayout(spacing: 8))
                : AnyLayout(HStackLayout(spacing: 12))
            statLayout {
                snowStatCard(title: "24h", range: band.snow24h, highlight: true)
                snowStatCard(title: "48h", range: band.snow48h, highlight: false)
                snowStatCard(title: "7d", range: band.snow7d, highlight: false)
            }

            SnowUncertaintySummaryView(
                range: band.snow24h,
                modelAgreementPct: forecast.briefing.modelAgreementPct,
                unitSystem: store.unitSystem
            )
            .equatable()

            let stormWaves = StormWaveAnalyzer.detectWaves(in: band.hourly)
            if !stormWaves.isEmpty {
                stormWavesStrip(stormWaves)
            }

            let rowLayout = dynamicTypeSize.isAccessibilitySize
                ? AnyLayout(VStackLayout(alignment: .leading, spacing: 6))
                : AnyLayout(HStackLayout(spacing: 16))
            rowLayout {
                HStack(spacing: 4) {
                    Image(systemName: "thermometer.snowflake")
                    Text(store.formatTemp(band.currentTempC))
                        .cirqueNumericTransition(value: store.selectedBand)
                }
                HStack(spacing: 4) {
                    Image(systemName: "wind")
                    Text(store.formatWind(band.currentWindKph))
                        .cirqueNumericTransition(value: store.selectedBand)
                }
                HStack(spacing: 4) {
                    Image(systemName: "sparkles")
                    Text(String(format: "%.1f:1 SLR", band.avgSlr24h))
                        .cirqueNumericTransition(value: store.selectedBand)
                }
                if !dynamicTypeSize.isAccessibilitySize { Spacer() }
                Text("\(Int(forecast.briefing.modelAgreementPct.rounded()))% agree")
                    .foregroundStyle(.secondary)
            }
            .font(.caption.weight(.medium))

            let windowLayout = dynamicTypeSize.isAccessibilitySize
                ? AnyLayout(VStackLayout(alignment: .leading, spacing: 6))
                : AnyLayout(HStackLayout(spacing: 8))
            windowLayout {
                Image(systemName: "clock")
                    .foregroundStyle(.cyan)
                Text("Best window: \(formattedBriefingText(forecast.briefing.bestWindow))")
                    .font(.caption.weight(.medium))
                    .lineLimit(dynamicTypeSize.isAccessibilitySize ? nil : 2)
                if !dynamicTypeSize.isAccessibilitySize { Spacer(minLength: 6) }
                Text("Wind hold: \(forecast.briefing.windHoldRisk.displayName)")
                    .font(.caption)
                    .foregroundStyle(windHoldColor(forecast.briefing.windHoldRisk))
                    .lineLimit(dynamicTypeSize.isAccessibilitySize ? nil : 1)
                    .fixedSize(horizontal: !dynamicTypeSize.isAccessibilitySize, vertical: true)
            }

            if let station = store.currentObservations?.stations.first {
                stationSummary(station)
                .padding(.horizontal, 10)
                .padding(.vertical, 7)
                .background(Color.green.opacity(0.1), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            }
        }
        .padding(18)
        .cirqueGlassCard(cornerRadius: 20)
    }

    /// One line when it fits, otherwise two. A sidebar can leave this card narrow at any size class.
    private func stationSummary(_ station: SnotelObservation) -> some View {
        let reading = Text("Past 24h: \(snow24hText(station)) • Base: \(store.formatSnow(station.snowDepthCm))")
            .accessibilityLabel(spokenStationText(station))
            .font(.caption.weight(.semibold))
            .monospacedDigit()
        let source = Text("\(station.stationName) (\(station.network))")
            .font(.caption2)
            .foregroundStyle(.secondary)
        let icon = Image(systemName: "sensor.tag.radiowaves.forward.fill")
            .foregroundStyle(.green)

        return ViewThatFits(in: .horizontal) {
            HStack(spacing: 8) {
                icon
                reading
                Spacer()
                source
            }
            .lineLimit(1)

            HStack(alignment: .top, spacing: 8) {
                icon.padding(.top, 2)
                VStack(alignment: .leading, spacing: 2) {
                    reading
                    source
                }
                Spacer(minLength: 0)
            }
        }
    }

    private func snowStatCard(title: String, range: SnowRange, highlight: Bool) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title)
                .font(.caption.weight(.semibold))
                .foregroundStyle(.secondary)
            Text(store.formatSnow(range.p50Cm))
                .font(.system(.title2, design: .rounded, weight: .bold).monospacedDigit())
                .foregroundStyle(highlight ? Color.cyan : Color.primary)
                .cirqueNumericTransition(value: store.selectedBand)
            Text("p10–p90: \(store.formatSnowRange(range))")
                .font(.caption2.monospacedDigit())
                .foregroundStyle(.secondary)
                .cirqueNumericTransition(value: store.selectedBand)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(12)
        .background(Color.primary.opacity(highlight ? 0.07 : 0.04), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
    }

    private func stormWavesStrip(_ waves: [StormWave]) -> some View {
        ScrollView(.horizontal, showsIndicators: false) {
            CirqueGlassContainer(spacing: 8) {
                HStack(spacing: 8) {
                    ForEach(waves) { wave in
                        HStack(spacing: 6) {
                            Image(systemName: wave.isMajor ? "cloud.snow.fill" : "snowflake")
                                .font(.caption2.weight(.semibold))
                                .foregroundStyle(.cyan)
                            VStack(alignment: .leading, spacing: 1) {
                                Text("Wave \(wave.index) · \(store.formatSnow(wave.totalSnowCm, decimals: 0))")
                                    .font(.caption2.weight(.semibold).monospacedDigit())
                                Text("Peak \(store.formatSnow(wave.peakRateCmPerHour))/h • \(wave.durationHours)h")
                                    .font(.caption2.monospacedDigit())
                                    .foregroundStyle(.secondary)
                            }
                        }
                        .padding(.horizontal, 10)
                        .padding(.vertical, 6)
                        .cirqueGlassSurface(
                            in: RoundedRectangle(cornerRadius: 12, style: .continuous),
                            tint: wave.isMajor ? .cyan : nil
                        )
                        .accessibilityElement(children: .combine)
                    }
                }
            }
        }
    }

    func bentoMetricsGrid(forecast: ForecastResponse, band: BandForecast) -> some View {
        let firstHour = band.hourly.first
        let firstDay = band.daily.first
        let snowLineM = firstHour?.snowLineM ?? firstDay?.snowLineMinM
        let gustKph = firstHour?.windGustKph ?? firstDay?.gustMaxKph

        return LazyVGrid(
            columns: [GridItem(.flexible()), GridItem(.flexible())],
            spacing: 12
        ) {
            bentoTile(title: "Snow Line", systemImage: "mountain.2.fill") {
                Text(snowLineM.map { store.formatElevation($0) } ?? "--")
                    .font(.system(.title2, design: .rounded, weight: .bold))
                    .cirqueNumericTransition(value: store.selectedBand)
                Spacer(minLength: 4)
                if let firstDay {
                    Text("Range \(store.formatElevation(firstDay.snowLineMinM))–\(store.formatElevation(firstDay.snowLineMaxM))")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
                if let freezingLevelM = firstHour?.freezingLevelM {
                    Text("Freezing lvl \(store.formatElevation(freezingLevelM))")
                        .font(.caption2)
                        .foregroundStyle(.secondary)
                }
            }

            bentoTile(title: "Wind & Gusts", systemImage: "wind") {
                Text(store.formatWind(band.currentWindKph))
                    .font(.system(.title2, design: .rounded, weight: .bold))
                    .cirqueNumericTransition(value: store.selectedBand)
                Spacer(minLength: 4)
                if let gustKph {
                    Text("Gusts to \(store.formatWind(gustKph))")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .cirqueNumericTransition(value: store.selectedBand)
                }
                Text("Hold risk: \(forecast.briefing.windHoldRisk.displayName)")
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(windHoldColor(forecast.briefing.windHoldRisk))
            }

            bentoTile(title: "SLR & Quality", systemImage: "sparkles") {
                Text(String(format: "%.1f:1", band.avgSlr24h))
                    .font(.system(.title2, design: .rounded, weight: .bold))
                    .cirqueNumericTransition(value: store.selectedBand)
                Spacer(minLength: 4)
                Text(band.snowQuality.displayName)
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(.cyan)
                Text("Overnight \(store.formatSnow(band.snowOvernightCm))")
                    .font(.caption2)
                    .foregroundStyle(.secondary)
                    .cirqueNumericTransition(value: store.selectedBand)
            }

            bentoTile(title: "Powder Score", systemImage: "snowflake") {
                HStack(alignment: .firstTextBaseline, spacing: 3) {
                    Text(String(format: "%.1f", band.powderScore))
                        .font(.system(.title2, design: .rounded, weight: .bold))
                        .cirqueNumericTransition(value: store.selectedBand)
                    Text("/ 10")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(.secondary)
                }
                Spacer(minLength: 4)
                Gauge(value: min(10.0, max(0.0, band.powderScore)), in: 0.0...10.0) {
                    EmptyView()
                }
                .gaugeStyle(.linearCapacity)
                .tint(.cyan)
                .accessibilityHidden(true)
                if let reason = band.powderScoreBreakdown?.summary {
                    Text(reason)
                        .font(.caption)
                        .fixedSize(horizontal: false, vertical: true)
                }
                Text("\(Int(forecast.briefing.modelAgreementPct.rounded()))% model consensus")
                    .font(.caption2)
                    .foregroundStyle(.secondary)
            }
        }
    }

    private func bentoTile<Content: View>(
        title: String,
        systemImage: String,
        @ViewBuilder content: () -> Content
    ) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Label(title.uppercased(), systemImage: systemImage)
                .font(.caption2.weight(.semibold))
                .foregroundStyle(.secondary)
                .lineLimit(1)

            content()
        }
        .padding(14)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .cirqueGlassCard(cornerRadius: 16)
    }

    func elevationPicker(resort: Resort?, forecast: ForecastResponse) -> some View {
        ElevationBandPickerSection(
            store: store,
            resort: resort,
            forecast: forecast,
            snowQualityNote: formattedBriefingText(forecast.briefing.snowQualityNote)
        )
    }


    func windHoldColor(_ risk: WindHoldRisk) -> Color {
        switch risk {
        case .low: .green
        case .moderate: .orange
        case .high: .red
        }
    }
}

private struct ElevationBandPickerSection: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Bindable var store: ResortStore
    let resort: Resort?
    let forecast: ForecastResponse
    let snowQualityNote: String

    private var bandSelection: Binding<ElevationBandKey> {
        CirqueMotionPolicy.shouldAnimate(reduceMotion: reduceMotion)
            ? $store.selectedBand.animation(.snappy)
            : $store.selectedBand
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Picker("Elevation Band", selection: bandSelection) {
                ForEach(ElevationBandKey.allCases) { key in
                    let bandElevationM = resort?.bands[key].elevationM ?? forecast.bands[key].elevationM
                    Text("\(key.title) \(store.formatElevation(bandElevationM))").tag(key)
                }
            }
            .pickerStyle(.segmented)
            .labelsHidden()
            .sensoryFeedback(.selection, trigger: store.selectedBand)

            let bandMeta = resort?.bands[store.selectedBand]
            let bandLabel = bandMeta?.label ?? store.selectedBand.title
            let bandElevationM = bandMeta?.elevationM ?? forecast.bands[store.selectedBand].elevationM
            VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: 6) {
                    Text(bandLabel)
                        .font(.caption.weight(.semibold))
                    Text("• \(store.formatElevation(bandElevationM))")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
                Text(snowQualityNote)
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }
}
