import CirqueCore
import MapKit
import SwiftUI

public enum MapCameraPreset: String, CaseIterable, Identifiable, Sendable {
    case northAmerica = "N. America"
    case europe = "Europe"
    case japan = "Japan"
    case southernHemisphere = "S. Hemisphere"
    case global = "Global"

    public var id: String { rawValue }
}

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
    @State private var horizon: MapSnowHorizon = .h48
    @State private var cameraPosition: MapCameraPosition
    @State private var latitudeDelta: Double = 26.0
    private let onSelectResort: ((String) -> Void)?

    public init(store: ResortStore, onSelectResort: ((String) -> Void)? = nil) {
        self.store = store
        self.onSelectResort = onSelectResort
        let initialState = Self.targetCameraState(for: store)
        _preset = State(initialValue: initialState.preset)
        _cameraPosition = State(initialValue: initialState.position)
    }

    private var selectedPinSlug: String? {
        store.activePointLocation == nil ? store.selectedResortSlug : nil
    }

    private var allPins: [ResortMapPin] {
        let compareBySlug = Dictionary(uniqueKeysWithValues: store.compareItems.map { ($0.slug, $0) })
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
        allPins.map { MapPinCandidate(slug: $0.resort.slug, snowCm: $0.snowCm(for: horizon)) }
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
                if let snowCm = pin.snowCm(for: horizon), snowCm >= 1.0 {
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
                    .accessibilityLabel("\(pin.resort.name), \(horizon.rawValue) snow \(pinSnowText(pin))")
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
        }
        .overlay(alignment: .top) {
            if MapPinSelection.isSnowDataUnavailable(candidates: candidates, selectedSlug: selectedPinSlug) {
                Label("Snow totals unavailable", systemImage: "snowflake.slash")
                    .font(.caption.weight(.semibold))
                    .padding(.horizontal, 10)
                    .padding(.vertical, 6)
                    .background(.regularMaterial, in: Capsule())
                    .padding(.top, 8)
                    .accessibilityElement(children: .combine)
            }
        }
        .mapStyle(.hybrid(elevation: .realistic))
        .mapControls {
            MapCompass()
            MapScaleView()
        }
        .safeAreaInset(edge: .top) {
            presetPickerBar
        }
        .onAppear {
            let target = Self.targetCameraState(for: store)
            preset = target.preset
            cameraPosition = target.position
        }
        .onChange(of: store.selectedResortSlug) { _, _ in
            animateCameraToSelection()
        }
        .onChange(of: store.activePointLocation?.name) { _, _ in
            animateCameraToSelection()
        }
        .navigationTitle("Resort Map")
        #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        .toolbarBackground(.ultraThinMaterial, for: .navigationBar)
        #endif
    }

    private var presetPickerBar: some View {
        VStack(spacing: 8) {
            ScrollView(.horizontal, showsIndicators: false) {
                CirqueGlassGroup(spacing: 6) {
                    HStack(spacing: 6) {
                        ForEach(MapCameraPreset.allCases) { option in
                            let isSelected = preset == option
                            Button {
                                withAnimation(.easeInOut(duration: 0.45)) {
                                    preset = option
                                    cameraPosition = Self.cameraPosition(for: option)
                                }
                            } label: {
                                Text(option.rawValue)
                                    .font(.caption.weight(isSelected ? .bold : .semibold))
                                    .padding(.horizontal, 11)
                                    .padding(.vertical, 6)
                                    .contentShape(Capsule())
                            }
                            .buttonStyle(.plain)
                            .foregroundStyle(isSelected ? .primary : .secondary)
                            .cirqueGlassCapsule(tint: isSelected ? .cyan : nil, interactive: true)
                            .accessibilityAddTraits(isSelected ? .isSelected : [])
                        }
                    }
                    .padding(.horizontal, 12)
                }
            }

            HStack(spacing: 10) {
                Picker("Forecast Horizon", selection: $horizon) {
                    ForEach(MapSnowHorizon.allCases) { option in
                        Text(option.rawValue).tag(option)
                    }
                }
                .pickerStyle(.segmented)
                .frame(maxWidth: 180)

                Spacer()

                legendPill
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            .cirqueGlassCard(cornerRadius: 16)
            .padding(.horizontal, 12)
        }
        .padding(.top, 6)
        .padding(.bottom, 4)
    }

    private var legendPill: some View {
        HStack(spacing: 8) {
            legendDot(color: .cyan, label: "8.5+")
            legendDot(color: .green, label: "7+")
            legendDot(color: .orange, label: "5+")
            legendDot(color: .gray, label: "<5")
        }
        .font(.caption2.weight(.semibold))
        .padding(.horizontal, 8)
        .padding(.vertical, 4)
        .background(Color.primary.opacity(0.06), in: Capsule())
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
                    .background(.regularMaterial, in: Capsule())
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
    }

    private func pinSnowText(_ pin: ResortMapPin) -> String {
        guard let snow = pin.snowCm(for: horizon) else { return "--" }
        return store.formatSnow(snow, decimals: 0)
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

    private func animateCameraToSelection() {
        let target = Self.targetCameraState(for: store)
        withAnimation(.easeInOut(duration: 0.45)) {
            preset = target.preset
            cameraPosition = target.position
        }
    }

    private static func targetCameraState(
        for store: ResortStore
    ) -> (preset: MapCameraPreset, position: MapCameraPosition) {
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
        switch preset {
        case .northAmerica:
            .region(
                MKCoordinateRegion(
                    center: CLLocationCoordinate2D(latitude: 44.5, longitude: -98.5),
                    span: MKCoordinateSpan(latitudeDelta: 26.0, longitudeDelta: 56.0)
                )
            )
        case .europe:
            .region(
                MKCoordinateRegion(
                    center: CLLocationCoordinate2D(latitude: 53.5, longitude: 10.0),
                    span: MKCoordinateSpan(latitudeDelta: 22.0, longitudeDelta: 16.0)
                )
            )
        case .japan:
            .region(
                MKCoordinateRegion(
                    center: CLLocationCoordinate2D(latitude: 40.0, longitude: 140.0),
                    span: MKCoordinateSpan(latitudeDelta: 9.5, longitudeDelta: 8.5)
                )
            )
        case .southernHemisphere:
            .region(
                MKCoordinateRegion(
                    center: CLLocationCoordinate2D(latitude: -36.5, longitude: -135.0),
                    span: MKCoordinateSpan(latitudeDelta: 42.0, longitudeDelta: 165.0)
                )
            )
        case .global:
            .region(
                MKCoordinateRegion(
                    center: CLLocationCoordinate2D(latitude: 22.0, longitude: 10.0),
                    span: MKCoordinateSpan(latitudeDelta: 130.0, longitudeDelta: 340.0)
                )
            )
        }
    }
}
