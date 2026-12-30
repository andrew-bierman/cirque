import CirqueCore
import MapKit
import SwiftUI

public typealias MapCameraPreset = MapRegionPreset

public enum MapSnowHorizon: String, CaseIterable, Identifiable, Sendable {
    case h24 = "24h"
    case h48 = "48h"
    case d7 = "7d"

    public var id: String { rawValue }
}

private struct ResortMapPin: Identifiable, Sendable {
    let resort: Resort
    let compareItem: CompareResortItem?
    let snow24hCm: Double?
    let snow48hCm: Double?
    let snow7dCm: Double?
    let powderScore: Double?

    var id: String { resort.slug }

    var coordinate: CLLocationCoordinate2D {
        CLLocationCoordinate2D(latitude: resort.latitude, longitude: resort.longitude)
    }

    func snowCm(for horizon: MapSnowHorizon) -> Double? {
        switch horizon {
        case .h24: snow24hCm
        case .h48: snow48hCm
        case .d7: snow7dCm
        }
    }
}

private struct ResolvedMapPins {
    let pins: [ResortMapPin]
    let topStormPins: [ResortMapPin]
    let isSnowDataUnavailable: Bool
}

public struct ResortMapView: View {
    private static let southernHemisphereCountries: Set<String> = ["CL", "AR", "NZ", "AU"]
    private static let europeCountries: Set<String> = [
        "FR", "AT", "CH", "IT", "SE", "NO", "DE", "ES", "AD", "FI", "GB", "SI", "BG", "RO", "PL", "SK", "CZ"
    ]
    private static let northAmericaCountries: Set<String> = ["US", "CA", "MX", "USA", "CANADA"]

    @Bindable private var store: ResortStore
    @State private var preset: MapCameraPreset
    @Bindable private var screen: CirqueScreenState
    @State private var cameraPosition: MapCameraPosition
    @State private var latitudeDelta: Double = 26.0
    private let onSelectResort: ((String) -> Void)?
    /// Screenshot tour only: a fixed camera that replaces the focus-on-selection camera.
    private let screenshotRegion: ScreenshotMapRegion?

    public init(
        store: ResortStore,
        screen: CirqueScreenState,
        screenshotRegion: ScreenshotMapRegion? = nil,
        onSelectResort: ((String) -> Void)? = nil
    ) {
        self.store = store
        self.screen = screen
        self.onSelectResort = onSelectResort
        self.screenshotRegion = screenshotRegion
        let initialState = Self.targetCameraState(for: store, screenshotRegion: screenshotRegion)
        _preset = State(initialValue: initialState.preset)
        _cameraPosition = State(initialValue: initialState.position)
    }

    private var selectedPinSlug: String? {
        store.activePointLocation == nil ? store.selectedResortSlug : nil
    }

    /// Resolves map pins, visibility, and snow availability in a single pass per render.
    private func resolveMapPins() -> ResolvedMapPins {
        let horizon = screen.mapHorizon
        let selectedSlug = selectedPinSlug
        let compareBySlug = Dictionary(store.compareItems.map { ($0.slug, $0) }, uniquingKeysWith: { first, _ in first })
        var allPins: [ResortMapPin] = []
        allPins.reserveCapacity(store.resorts.count)
        var candidates: [MapPinCandidate] = []
        candidates.reserveCapacity(store.resorts.count)

        for resort in store.resorts {
            let compare = compareBySlug[resort.slug]
            let forecastBand = store.forecasts[resort.slug]?.bands[store.selectedBand]
            let pin = ResortMapPin(
                resort: resort,
                compareItem: compare,
                snow24hCm: compare?.snow24h.p50Cm ?? forecastBand?.snow24h.p50Cm,
                snow48hCm: compare?.snow48h.p50Cm ?? forecastBand?.snow48h.p50Cm,
                snow7dCm: compare?.snow7d.p50Cm ?? forecastBand?.snow7d.p50Cm,
                powderScore: compare?.powderScore ?? forecastBand?.powderScore
            )
            allPins.append(pin)
            candidates.append(MapPinCandidate(slug: resort.slug, snowCm: pin.snowCm(for: horizon)))
        }

        // Plot only resorts with snow data for this horizon (like web); keep the selection.
        let visible = Set(MapPinSelection.visibleSlugs(candidates: candidates, selectedSlug: selectedSlug))
        var orderedPins: [ResortMapPin] = []
        orderedPins.reserveCapacity(visible.count)
        var selectedPin: ResortMapPin?
        for pin in allPins where visible.contains(pin.resort.slug) {
            if pin.resort.slug == selectedSlug {
                selectedPin = pin
            } else {
                orderedPins.append(pin)
            }
        }
        // Draw the selected pin last so it sits on top of neighbours.
        if let selectedPin {
            orderedPins.append(selectedPin)
        }

        let topSlugs = MapPinSelection.topStormSlugs(candidates: candidates, limit: 3)
        let pinBySlug = Dictionary(allPins.map { ($0.resort.slug, $0) }, uniquingKeysWith: { first, _ in first })
        let topStormPins = topSlugs.compactMap { pinBySlug[$0] }

        return ResolvedMapPins(
            pins: orderedPins,
            topStormPins: topStormPins,
            isSnowDataUnavailable: MapPinSelection.isSnowDataUnavailable(
                candidates: candidates,
                selectedSlug: selectedSlug
            )
        )
    }

    public var body: some View {
        let resolved = resolveMapPins()
        let now = Date()
        let horizon = screen.mapHorizon
        let selectedSlug = selectedPinSlug
        let usesCompact = MapPinSelection.usesCompactPins(latitudeDelta: latitudeDelta)

        Map(position: $cameraPosition) {
            ForEach(resolved.pins) { pin in
                if let snowCm = pin.snowCm(for: horizon), snowCm >= 1.0 {
                    let radius = min(26000.0, max(4000.0, snowCm * 450.0))
                    MapCircle(center: pin.coordinate, radius: radius)
                        .foregroundStyle(pinColor(for: pin.powderScore).opacity(0.22))
                        .stroke(pinColor(for: pin.powderScore).opacity(0.6), lineWidth: 1.2)
                }
                Annotation(pin.resort.name, coordinate: pin.coordinate, anchor: .bottom) {
                    let isSelected = pin.resort.slug == selectedSlug
                    let snowText = pinSnowText(pin, horizon: horizon)
                    Button {
                        onSelectResort?(pin.resort.slug)
                    } label: {
                        ResortMapPinBadge(
                            resortName: pin.resort.name,
                            snowText: snowText,
                            scoreText: pin.powderScore.map { String(format: "%.1f", $0) },
                            scoreColor: powderScoreColor(pin.powderScore),
                            isSelected: isSelected,
                            isCompact: usesCompact && !isSelected
                        )
                        .equatable()
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("\(pin.resort.name), \(horizon.rawValue) snow \(spokenPinSnow(pin, horizon: horizon, snowText: snowText, now: now))")
                    .accessibilityIdentifier("map-pin-\(pin.resort.slug)")
                }
            }

            if let point = store.activePointLocation {
                Annotation(
                    point.name,
                    coordinate: CLLocationCoordinate2D(latitude: point.latitude, longitude: point.longitude),
                    anchor: .bottom
                ) {
                    VStack(spacing: 3) {
                        Label(point.name, systemImage: "mappin.circle.fill")
                            .font(.caption2.weight(.bold))
                            .lineLimit(1)
                            .fixedSize()
                            .padding(.horizontal, 8)
                            .padding(.vertical, 4)
                            .cirqueGlassSurface(in: Capsule(), tint: .indigo, tintOpacity: 0.85)
                            .foregroundStyle(.white)
                    }
                }
            }
        }
        .onMapCameraChange(frequency: .onEnd) { context in
            latitudeDelta = context.region.span.latitudeDelta
            screen.mapRegion = context.region
            let followed = MapRegionPreset.resolve(
                centerLatitude: context.region.center.latitude,
                centerLongitude: context.region.center.longitude,
                latitudeDelta: context.region.span.latitudeDelta,
                current: preset
            )
            if followed != preset {
                preset = followed
            }
        }
        .mapStyle(.hybrid(elevation: .realistic))
        .mapControls {
            MapCompass()
            MapScaleView()
        }
        // An inset (not an overlay) so MapKit lifts its legal label and controls clear of the legend.
        .safeAreaInset(edge: .bottom, alignment: .leading, spacing: 0) {
            VStack(alignment: .leading, spacing: 6) {
                if screenshotRegion == nil, !resolved.topStormPins.isEmpty {
                    let chips = resolved.topStormPins.map { pin in
                        MapStormLeaderChipData(
                            id: pin.resort.slug,
                            name: pin.resort.name,
                            snowText: pinSnowText(pin, horizon: horizon),
                            tint: powderScoreColor(pin.powderScore),
                            isSelected: pin.resort.slug == selectedSlug
                        )
                    }
                    MapStormLeadersStrip(items: chips) { slug in
                        if let pin = resolved.topStormPins.first(where: { $0.resort.slug == slug }) {
                            focusCamera(on: pin.resort)
                        }
                    }
                    .equatable()
                    .padding(.horizontal, 12)
                }

                let missingResorts = store.compareResortsWithoutForecast
                MapLegendCard(
                    horizonLabel: "\(horizon.rawValue) snowfall",
                    statusLine: store.isCompareSample
                        ? "Sample data, not a forecast"
                        : RankingStatus.ageText(store.compareItems, now: now),
                    missingResortsLine: missingResorts.isEmpty
                        ? nil
                        : "No current forecast: \(missingResorts.map(\.name).joined(separator: ", "))",
                    isSnowDataUnavailable: resolved.isSnowDataUnavailable
                )
                .equatable()
                .padding(.horizontal, 12)
                .padding(.bottom, 8)
                .allowsHitTesting(false)
            }
            .padding(.top, 4)
        }
        .sensoryFeedback(.selection, trigger: screen.mapHorizon)
        .onAppear {
            if screenshotRegion == nil, screen.mapFocusID == focusID, let region = screen.mapRegion {
                // Same selection as before: return to where the map was left.
                cameraPosition = .region(region)
                return
            }
            screen.mapFocusID = focusID
            let target = Self.targetCameraState(for: store, screenshotRegion: screenshotRegion)
            preset = target.preset
            cameraPosition = target.position
            if let screenshotRegion { latitudeDelta = screenshotRegion.span }
        }
        .onChange(of: store.selectedResortSlug) { _, _ in
            animateCameraToSelection()
        }
        .onChange(of: store.activePointLocation?.id) { _, _ in
            animateCameraToSelection()
        }
        .navigationTitle("Resort Map")
        #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        #endif
        .toolbar {
            ToolbarItem(placement: .cirquePinnedTrailing) {
                MapOptionsMenu(preset: preset, screen: screen) { regionSelection.wrappedValue = $0 }
                    .equatable()
            }
        }
    }

    /// Moves the camera only for an explicit choice; `preset` also follows the user's panning.
    private var regionSelection: Binding<MapCameraPreset> {
        Binding(
            get: { preset },
            set: { option in
                withAnimation(.easeInOut(duration: 0.45)) {
                    preset = option
                    cameraPosition = Self.cameraPosition(for: option)
                }
            }
        )
    }

    private func focusCamera(on resort: Resort) {
        let nextPreset = Self.matchingPreset(
            country: resort.country,
            latitude: resort.latitude,
            longitude: resort.longitude
        )
        let targetPosition = Self.focusedCameraPosition(
            latitude: resort.latitude,
            longitude: resort.longitude
        )
        withAnimation(.easeInOut(duration: 0.45)) {
            preset = nextPreset
            cameraPosition = targetPosition
        }
    }

    private func pinSnowText(_ pin: ResortMapPin, horizon: MapSnowHorizon) -> String {
        guard let snow = pin.snowCm(for: horizon) else { return unknownValueText }
        return store.formatSnow(snow, decimals: 0)
    }

    private func spokenPinSnow(
        _ pin: ResortMapPin,
        horizon: MapSnowHorizon,
        snowText: String,
        now: Date
    ) -> String {
        guard pin.snowCm(for: horizon) != nil else { return "unavailable, no current forecast" }
        let oldText = pin.compareItem.map { RankingStatus.oldText($0, now: now) }
            ?? store.oldForecastText(for: pin.resort.slug, now: now)
        return [snowText, oldText].compactMap { $0 }.joined(separator: ", ")
    }

    private func pinColor(for score: Double?) -> Color {
        powderScoreColor(score)
    }

    private func powderScoreColor(_ score: Double?) -> Color {
        guard let score else { return .gray }
        if score >= 8.5 { return .cyan }
        if score >= 7.0 { return .green }
        if score >= 5.0 { return .orange }
        return .gray
    }

    private var focusID: String? {
        store.activePointLocation?.id ?? store.selectedResort?.slug
    }

    private func animateCameraToSelection() {
        screen.mapFocusID = focusID
        // Forget the old view: a hidden map may not report the move before it is rebuilt.
        screen.mapRegion = nil
        let target = Self.targetCameraState(for: store, screenshotRegion: screenshotRegion)
        withAnimation(.easeInOut(duration: 0.45)) {
            preset = target.preset
            cameraPosition = target.position
        }
    }

    private static func targetCameraState(
        for store: ResortStore,
        screenshotRegion: ScreenshotMapRegion? = nil
    ) -> (preset: MapCameraPreset, position: MapCameraPosition) {
        if let region = screenshotRegion {
            return (
                .northAmerica,
                .region(
                    MKCoordinateRegion(
                        center: CLLocationCoordinate2D(latitude: region.centerLatitude, longitude: region.centerLongitude),
                        span: MKCoordinateSpan(latitudeDelta: region.span, longitudeDelta: region.span * 1.5)
                    )
                )
            )
        }
        if let point = store.activePointLocation {
            return (
                matchingPreset(
                    country: point.country,
                    latitude: point.latitude,
                    longitude: point.longitude
                ),
                focusedCameraPosition(latitude: point.latitude, longitude: point.longitude)
            )
        }
        if let resort = store.selectedResort {
            return (
                matchingPreset(
                    country: resort.country,
                    latitude: resort.latitude,
                    longitude: resort.longitude
                ),
                focusedCameraPosition(latitude: resort.latitude, longitude: resort.longitude)
            )
        }
        return (.global, cameraPosition(for: .global))
    }

    private static func focusedCameraPosition(latitude: Double, longitude: Double) -> MapCameraPosition {
        .region(
            MKCoordinateRegion(
                center: CLLocationCoordinate2D(latitude: latitude, longitude: longitude),
                span: MKCoordinateSpan(latitudeDelta: 0.18, longitudeDelta: 0.18)
            )
        )
    }

    private static func matchingPreset(
        country: String,
        latitude: Double,
        longitude: Double
    ) -> MapCameraPreset {
        let normalizedCountry = country.trimmingCharacters(in: .whitespacesAndNewlines).uppercased()
        if latitude < 0 || southernHemisphereCountries.contains(normalizedCountry) {
            return .southernHemisphere
        }
        if normalizedCountry == "JP"
            || (latitude >= 30.0 && latitude <= 46.0 && longitude >= 128.0 && longitude <= 146.0) {
            return .japan
        }
        if europeCountries.contains(normalizedCountry)
            || (latitude >= 35.0 && latitude <= 71.0 && longitude >= -15.0 && longitude <= 40.0) {
            return .europe
        }
        if northAmericaCountries.contains(normalizedCountry)
            || (latitude >= 15.0 && latitude <= 72.0 && longitude >= -170.0 && longitude <= -50.0) {
            return .northAmerica
        }
        return .global
    }

    private static func cameraPosition(for preset: MapCameraPreset) -> MapCameraPosition {
        .region(
            MKCoordinateRegion(
                center: CLLocationCoordinate2D(
                    latitude: preset.centerLatitude,
                    longitude: preset.centerLongitude
                ),
                span: MKCoordinateSpan(
                    latitudeDelta: preset.latitudeDelta,
                    longitudeDelta: preset.longitudeDelta
                )
            )
        )
    }
}

private struct MapStormLeaderChipData: Identifiable, Equatable, Sendable {
    let id: String
    let name: String
    let snowText: String
    let tint: Color
    let isSelected: Bool
}

private struct MapStormLeadersStrip: View, Equatable {
    let items: [MapStormLeaderChipData]
    let onSelectSlug: @MainActor (String) -> Void

    nonisolated static func == (lhs: Self, rhs: Self) -> Bool {
        lhs.items == rhs.items
    }

    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            CirqueGlassContainer(spacing: 6) {
                HStack(spacing: 6) {
                    ForEach(items) { item in
                        Button {
                            onSelectSlug(item.id)
                        } label: {
                            HStack(spacing: 5) {
                                Image(systemName: "snowflake")
                                    .font(.caption2.weight(.bold))
                                    .foregroundStyle(item.tint)
                                Text(item.name)
                                    .font(.caption2.weight(.semibold))
                                    .lineLimit(1)
                                Text(item.snowText)
                                    .font(.caption2.weight(.bold).monospacedDigit())
                                    .foregroundStyle(item.tint)
                            }
                            .padding(.horizontal, 9)
                            .padding(.vertical, 5)
                            .cirqueGlassSurface(
                                in: Capsule(),
                                tint: item.isSelected ? item.tint : nil,
                                interactive: true
                            )
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("Focus map on \(item.name), \(item.snowText)")
                    }
                }
            }
        }
    }
}

private struct MapLegendCard: View, Equatable {
    let horizonLabel: String
    let statusLine: String?
    let missingResortsLine: String?
    let isSnowDataUnavailable: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            // iOS shows the toolbar menu as an icon only, so the period the pins cover is named here.
            Text(horizonLabel)
            if let statusLine {
                Text(statusLine)
            }
            if let missingResortsLine {
                Text(missingResortsLine)
                    .lineLimit(2)
            }
            if isSnowDataUnavailable {
                Label("Snow totals unavailable", systemImage: "snowflake.slash")
                    .accessibilityElement(children: .combine)
            }
            HStack(spacing: 8) {
                Text("Powder")
                legendDot(color: .cyan, label: "8.5+")
                legendDot(color: .green, label: "7+")
                legendDot(color: .orange, label: "5+")
                legendDot(color: .gray, label: "<5")
            }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(
                "Powder score colors: cyan 8.5 and above, green 7 and above, orange 5 and above, gray below 5 or no score"
            )
        }
        .font(.caption2.weight(.semibold))
        .padding(.horizontal, 10)
        .padding(.vertical, 6)
        .cirqueGlassSurface(in: RoundedRectangle(cornerRadius: 10, style: .continuous))
    }

    private func legendDot(color: Color, label: String) -> some View {
        HStack(spacing: 3) {
            Circle()
                .fill(color)
                .frame(width: 7, height: 7)
            Text(label)
                .foregroundStyle(.secondary)
        }
    }
}

/// Isolated equatable pin view so unchanged pins skip SwiftUI body re-evaluation during map pans.
private struct ResortMapPinBadge: View, Equatable {
    let resortName: String
    let snowText: String
    let scoreText: String?
    let scoreColor: Color
    let isSelected: Bool
    let isCompact: Bool

    var body: some View {
        CirqueGlassContainer(spacing: 3) {
            VStack(spacing: 3) {
                // Name sits above the badge: MapKit stacks southern pins on top, so a
                // label below the badge gets covered by a neighbouring resort's pin.
                if isSelected {
                    Text(resortName)
                        .font(.caption2.weight(.semibold))
                        .lineLimit(1)
                        .fixedSize()
                        .foregroundStyle(.primary)
                        .padding(.horizontal, 7)
                        .padding(.vertical, 3)
                        .cirqueGlassSurface(in: Capsule())
                }
                pinPill
            }
        }
        // Small pins still get the standard touch target. The badge stays at the coordinate.
        .frame(minWidth: 44, minHeight: 44, alignment: .bottom)
        .contentShape(Rectangle())
    }

    @ViewBuilder
    private var pinPill: some View {
        let content = HStack(spacing: 4) {
            Image(systemName: "snowflake")
                .font(.caption2.weight(.bold))
            Text(snowText)
                .font(.caption.weight(.bold))
                .monospacedDigit()
                .lineLimit(1)
                .fixedSize()
            if !isCompact, let scoreText {
                Text(scoreText)
                    .font(.caption2.weight(.semibold).monospacedDigit())
                    .lineLimit(1)
                    .fixedSize()
                    .padding(.horizontal, 5)
                    .padding(.vertical, 1)
                    .background(.black.opacity(0.22), in: Capsule())
            }
        }
        .fixedSize()
        .foregroundStyle(.white)
        .padding(.horizontal, 8)
        .padding(.vertical, 5)

        #if os(iOS) || os(macOS) || os(tvOS)
        if #available(iOS 26.0, macOS 26.0, tvOS 26.0, *) {
            content.cirqueGlassSurface(
                in: Capsule(),
                tint: scoreColor,
                tintOpacity: isSelected ? 0.92 : 0.82,
                interactive: true
            )
        } else {
            content.background(scoreColor, in: Capsule())
        }
        #else
        content.background(scoreColor, in: Capsule())
        #endif
    }
}

/// A view of its own, so that the map and its forecasts changing do not rebuild an open menu:
/// UIKit drops the tap on a row if the menu is rebuilt while the finger is down.
private struct MapOptionsMenu: View, Equatable {
    let preset: MapCameraPreset
    let screen: CirqueScreenState
    let selectRegion: @MainActor (MapCameraPreset) -> Void

    /// The region is the only input that changes; the horizon is observed from `screen`.
    nonisolated static func == (lhs: Self, rhs: Self) -> Bool {
        lhs.preset == rhs.preset
    }

    var body: some View {
        @Bindable var screen = screen
        Menu {
            Section("Region") {
                Picker("Region", selection: Binding(get: { preset }, set: { selectRegion($0) })) {
                    ForEach(MapCameraPreset.allCases) { option in
                        Text(option.rawValue).tag(option)
                    }
                }
                .pickerStyle(.inline)
                .labelsHidden()
            }
            Section("Snow Horizon") {
                Picker("Snow Horizon", selection: $screen.mapHorizon) {
                    ForEach(MapSnowHorizon.allCases) { option in
                        Text(option.rawValue).tag(option)
                    }
                }
                .pickerStyle(.inline)
                .labelsHidden()
            }
        } label: {
            // Mac only: the iOS toolbar draws just the icon either way, and built with the iOS 26 SDK
            // this style makes the title replace the menu's accessibility label.
            #if os(macOS)
            Label(screen.mapHorizon.rawValue, systemImage: "snowflake")
                .labelStyle(.titleAndIcon)
            #else
            Label(screen.mapHorizon.rawValue, systemImage: "snowflake")
            #endif
        }
        .accessibilityLabel("Map options, region \(preset.rawValue), snow horizon \(screen.mapHorizon.rawValue)")
        .accessibilityIdentifier("map-options-menu")
    }
}
