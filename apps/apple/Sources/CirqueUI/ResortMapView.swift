import CirqueCore
import MapKit
import SwiftUI

public enum MapCameraPreset: String, CaseIterable, Identifiable, Sendable {
    case wasatch = "Wasatch"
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

private struct ResortMapPin: Identifiable {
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
    @State private var preset: MapCameraPreset = .wasatch
    @State private var horizon: MapSnowHorizon = .h48
    @State private var cameraPosition: MapCameraPosition
    private let onSelectResort: ((String) -> Void)?

    public init(store: ResortStore, onSelectResort: ((String) -> Void)? = nil) {
        self.store = store
        self.onSelectResort = onSelectResort
        _cameraPosition = State(initialValue: Self.cameraPosition(for: .wasatch))
    }

    private var pins: [ResortMapPin] {
        let compareBySlug = Dictionary(uniqueKeysWithValues: store.compareItems.map { ($0.slug, $0) })
        return store.resorts.map { resort in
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

            if let point = store.activePointLocation, !point.isCurated {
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
        .mapStyle(.hybrid(elevation: .realistic))
        .mapControls {
            MapCompass()
            MapScaleView()
        }
        .safeAreaInset(edge: .top) {
            presetPickerBar
        }
        .onChange(of: preset) { _, newPreset in
            withAnimation(.easeInOut(duration: 0.45)) {
                cameraPosition = Self.cameraPosition(for: newPreset)
            }
        }
        .navigationTitle("Resort Map")
        #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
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
                                withAnimation(.snappy) {
                                    preset = option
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
            legendDot(color: .orange, label: "<7")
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

        return VStack(spacing: 3) {
            HStack(spacing: 4) {
                Image(systemName: "snowflake")
                    .font(.caption2.weight(.bold))
                Text(pinSnowText(pin))
                    .font(.caption.weight(.bold))
                if let score = pin.powderScore {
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
            .background(scoreColor.gradient, in: Capsule())
            .overlay {
                Capsule()
                    .strokeBorder(isSelected ? Color.white : Color.white.opacity(0.55), lineWidth: isSelected ? 2.5 : 1)
            }
            .shadow(color: .black.opacity(0.35), radius: 4, y: 2)

            Text(pin.resort.name)
                .font(.caption2.weight(.semibold))
                .foregroundStyle(.primary)
                .padding(.horizontal, 7)
                .padding(.vertical, 3)
                .cirqueGlassCapsule(interactive: true)
        }
        .scaleEffect(isSelected ? 1.08 : 1.0)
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

    private static func cameraPosition(for preset: MapCameraPreset) -> MapCameraPosition {
        switch preset {
        case .wasatch:
            .region(
                MKCoordinateRegion(
                    center: CLLocationCoordinate2D(latitude: 40.98, longitude: -111.67),
                    span: MKCoordinateSpan(latitudeDelta: 1.05, longitudeDelta: 0.75)
                )
            )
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
