@testable import CirqueCore
import Testing

@Suite("Map region chip follows camera")
struct MapRegionPresetTests {
    private func resolve(
        _ lat: Double, _ lon: Double, span: Double, current: MapRegionPreset
    ) -> MapRegionPreset {
        MapRegionPreset.resolve(
            centerLatitude: lat, centerLongitude: lon, latitudeDelta: span, current: current
        )
    }

    @Test("Panning from N. America to Europe selects Europe")
    func panToEurope() {
        #expect(resolve(48.0, 8.0, span: 12, current: .northAmerica) == .europe)
    }

    @Test("Small pan inside N. America keeps the chip")
    func smallPanStays() {
        #expect(resolve(40.5, -111.0, span: 8, current: .northAmerica) == .northAmerica)
        #expect(resolve(50.0, -80.0, span: 20, current: .northAmerica) == .northAmerica)
    }

    @Test("Zooming far out selects Global")
    func zoomOutGlobal() {
        #expect(resolve(44.5, -98.5, span: 140, current: .northAmerica) == .global)
        #expect(resolve(44.5, -98.5, span: 130, current: .europe) == .global)
    }

    @Test("Each chip's own camera maps back to itself", arguments: MapRegionPreset.allCases)
    func roundTrip(preset: MapRegionPreset) {
        #expect(
            resolve(preset.centerLatitude, preset.centerLongitude, span: preset.latitudeDelta, current: preset)
                == preset
        )
        // Even when the chip was stale, the camera it produced resolves back to it.
        for stale in MapRegionPreset.allCases {
            #expect(
                resolve(preset.centerLatitude, preset.centerLongitude, span: preset.latitudeDelta, current: stale)
                    == preset
            )
        }
    }

    @Test("Stability comes from wide disjoint boxes: panning around a region keeps its chip")
    func wideBoxesKeepChip() {
        // Europe's camera spans lon 2...18, but panning to lon -10 stays Europe.
        #expect(resolve(48.0, -10.0, span: 10, current: .europe) == .europe)
        // Boundary: just inside Europe's west edge (-15) stays Europe.
        #expect(resolve(48.0, -14.9, span: 10, current: .europe) == .europe)
        // Just outside, zoomed out beyond the regional limit -> Global.
        #expect(resolve(48.0, -15.1, span: 70, current: .europe) == .global)
        #expect(resolve(48.0, -60.0, span: 10, current: .northAmerica) == .northAmerica)
        // Open Atlantic in no box, zoomed out -> Global.
        #expect(resolve(50.0, -40.0, span: 70, current: .northAmerica) == .global)
    }

    @Test("Focused resort outside every box keeps the current chip")
    func outsideBoxKeepsCurrent() {
        #expect(resolve(78.2, 15.6, span: 0.18, current: .europe) == .europe)   // Svalbard-like
        #expect(resolve(28.1, -16.6, span: 0.18, current: .europe) == .europe)  // Canary-like
        #expect(resolve(28.1, -16.6, span: 0.18, current: .global) == .global)
        #expect(resolve(78.2, 15.6, span: MapRegionPreset.regionalSpanLimit, current: .europe) == .global)
    }

    @Test("Focused resort at Alta resolves to N. America from any chip")
    func altaFocus() {
        for stale in MapRegionPreset.allCases {
            #expect(resolve(40.5883, -111.6380, span: 0.18, current: stale) == .northAmerica)
        }
    }

    @Test("Focused resorts in other regions agree with their chip")
    func otherResorts() {
        #expect(resolve(61.0, -149.0, span: 0.18, current: .global) == .northAmerica) // Alaska
        #expect(resolve(45.9, 6.9, span: 0.18, current: .northAmerica) == .europe)    // Chamonix
        #expect(resolve(36.9, 137.8, span: 0.18, current: .global) == .japan)         // Hakuba
        #expect(resolve(-45.0, 168.7, span: 0.18, current: .northAmerica) == .southernHemisphere)
    }
}

@Suite("Map region chip is never stale after a manual pan or zoom")
struct MapRegionPresetStaleChipTests {
    private static let staleCombinations: [(target: MapRegionPreset, stale: MapRegionPreset)] =
        MapRegionPreset.allCases.flatMap { target in
            MapRegionPreset.allCases.filter { $0 != target }.map { (target: target, stale: $0) }
        }

    @Test("From a different stale chip, settling on a chip's own camera selects that chip",
          arguments: staleCombinations)
    func settlingOnCameraSelectsChip(combination: (target: MapRegionPreset, stale: MapRegionPreset)) {
        let target = combination.target
        let resolved = MapRegionPreset.resolve(
            centerLatitude: target.centerLatitude,
            centerLongitude: target.centerLongitude,
            latitudeDelta: target.latitudeDelta,
            current: combination.stale
        )
        #expect(resolved == target)
    }

    @Test("A regional view centred outside every box keeps whichever chip is current",
          arguments: MapRegionPreset.allCases)
    func outsideBoxKeepsCurrentChip(current: MapRegionPreset) {
        let resolved = MapRegionPreset.resolve(
            centerLatitude: 78.2, centerLongitude: 15.6, latitudeDelta: 0.18, current: current
        )
        #expect(resolved == current)
    }
}
