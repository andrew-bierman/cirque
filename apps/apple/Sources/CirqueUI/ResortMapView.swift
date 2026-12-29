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

public struct ResortMapView: View {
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

    private var allPins: [ResortMapPin] {
        let compareBySlug = Dictionary(store.compareItems.map { ($0.slug, $0) }, uniquingKeysWith: { first, _ in first })
        return store.resorts.map { resort -> ResortMapPin in
            let compare = compareBySlug[resort.slug]
            let forecastBand = store.forecasts[resort.slug]?.bands[store.selectedBand]
            return ResortMapPin(
                resort: resort,
                compareItem: compare,
                snow24hCm: compare?.snow24h.p50Cm ?? forecastBand?.snow24h.p50Cm,
                snow48hCm: compare?.snow48h.p50Cm ?? forecastBand?.snow48h.p50Cm,
                snow7dCm: compare?.snow7d.p50Cm ?? forecastBand?.snow7d.p50Cm,
                powderScore: compare?.powderScore ?? forecastBand?.powderScore
            )
        }
    }

    private var candidates: [MapPinCandidate] {
        allPins.map { MapPinCandidate(slug: $0.resort.slug, snowCm: $0.snowCm(for: screen.mapHorizon)) }
    }

    private var pins: [ResortMapPin] {
        // Plot only resorts with snow data for this horizon (like web); keep the selection.
        let visible = Set(MapPinSelection.visibleSlugs(candidates: candidates, selectedSlug: selectedPinSlug))
        let shown = allPins.filter { visible.contains($0.resort.slug) }
        // Draw the selected pin last so it sits on top of neighbours.
        return shown.filter { $0.resort.slug != selectedPinSlug } + shown.filter { $0.resort.slug == selectedPinSlug }
    }

    public var body: some View {
        Map(position: $cameraPosition) {
            ForEach(pins) { pin in
                if let snowCm = pin.snowCm(for: screen.mapHorizon), snowCm >= 1.0 {
                    let radius = min(26000.0, max(4000.0, snowCm * 450.0))
                    MapCircle(center: pin.coordinate, radius: radius)
                        .foregroundStyle(pinColor(for: pin.powderScore).opacity(0.22))
                        .stroke(pinColor(for: pin.powderScore).opacity(0.6), lineWidth: 1.2)
                }
                Annotation(pin.resort.name, coordinate: pin.coordinate, anchor: .bottom) {
                    Button {
                        onSelectResort?(pin.resort.slug)
                    } label: {
                        pinBadge(for: pin)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("\(pin.resort.name), \(screen.mapHorizon.rawValue) snow \(spokenPinSnow(pin))")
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
                            .padding(.horizontal, 8)
                            .padding(.vertical, 4)
                            .background(Color.indigo, in: Capsule())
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
            mapLegend
        }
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

    private var mapLegend: some View {
        VStack(alignment: .leading, spacing: 4) {
            // iOS shows the toolbar menu as an icon only, so the period the pins cover is named here.
            Text("\(screen.mapHorizon.rawValue) snowfall")
            if store.isCompareSample {
                Text("Sample data, not a forecast")
            } else if let ageText = RankingStatus.ageText(store.compareItems, now: Date()) {
                Text(ageText)
            }
            if !store.compareResortsWithoutForecast.isEmpty {
                Text("No current forecast: \(store.compareResortsWithoutForecast.map(\.name).joined(separator: ", "))")
                    .lineLimit(2)
            }
            if MapPinSelection.isSnowDataUnavailable(candidates: candidates, selectedSlug: selectedPinSlug) {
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
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .allowsHitTesting(false)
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

    private func pinBadge(for pin: ResortMapPin) -> some View {
        let isSelected = store.activePointLocation == nil && pin.resort.slug == store.selectedResortSlug
        let scoreColor = powderScoreColor(pin.powderScore)
        let compact = MapPinSelection.usesCompactPins(latitudeDelta: latitudeDelta) && !isSelected

        return VStack(spacing: 3) {
            // Name sits above the badge: MapKit stacks southern pins on top, so a
            // label below the badge gets covered by a neighbouring resort's pin.
            if isSelected {
                Text(pin.resort.name)
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(.primary)
                    .padding(.horizontal, 7)
                    .padding(.vertical, 3)
                    .cirqueGlassSurface(in: Capsule())
            }
            HStack(spacing: 4) {
                Image(systemName: "snowflake")
                    .font(.caption2.weight(.bold))
                Text(pinSnowText(pin))
                    .font(.caption.weight(.bold))
                if !compact, let score = pin.powderScore {
                    Text(String(format: "%.1f", score))
                        .font(.caption2.weight(.semibold))
                        .padding(.horizontal, 5)
                        .padding(.vertical, 1)
                        .background(.black.opacity(0.22), in: Capsule())
                }
            }
            .foregroundStyle(.white)
            .padding(.horizontal, 8)
            .padding(.vertical, 5)
            .background(scoreColor, in: Capsule())
        }
        // Small pins still get the standard touch target. The badge stays at the coordinate.
        .frame(minWidth: 44, minHeight: 44, alignment: .bottom)
        .contentShape(Rectangle())
    }

    private func pinSnowText(_ pin: ResortMapPin) -> String {
        guard let snow = pin.snowCm(for: screen.mapHorizon) else { return unknownValueText }
        return store.formatSnow(snow, decimals: 0)
    }

    private func spokenPinSnow(_ pin: ResortMapPin) -> String {
        guard pin.snowCm(for: screen.mapHorizon) != nil else { return "unavailable, no current forecast" }
        let oldText = pin.compareItem.map { RankingStatus.oldText($0, now: Date()) }
            ?? store.oldForecastText(for: pin.resort.slug)
        return [pinSnowText(pin), oldText].compactMap { $0 }.joined(separator: ", ")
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
        if latitude < 0 || ["CL", "AR", "NZ", "AU"].contains(normalizedCountry) {
            return .southernHemisphere
        }
        if normalizedCountry == "JP"
            || (latitude >= 30.0 && latitude <= 46.0 && longitude >= 128.0 && longitude <= 146.0) {
            return .japan
        }
        if ["FR", "AT", "CH", "IT", "SE", "NO", "DE", "ES", "AD", "FI", "GB", "SI", "BG", "RO", "PL", "SK", "CZ"].contains(normalizedCountry)
            || (latitude >= 35.0 && latitude <= 71.0 && longitude >= -15.0 && longitude <= 40.0) {
            return .europe
        }
        if ["US", "CA", "MX", "USA", "CANADA"].contains(normalizedCountry)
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
