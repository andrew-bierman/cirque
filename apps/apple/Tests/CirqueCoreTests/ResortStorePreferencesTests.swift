import CirqueCore
import Foundation
import Testing

/// Preferences live in UserDefaults. Every test here uses its own suite and never touches the network:
/// the stores are created and inspected, never loaded.
@Suite("ResortStore preference persistence")
struct ResortStorePreferencesTests {
    private struct Sandbox {
        let suiteName = "cirque-prefs-\(UUID().uuidString)"
        let cacheDirectory: URL

        init() {
            let cachesBase = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first!
            cacheDirectory = cachesBase.appendingPathComponent(
                "cirque-prefs-test-\(UUID().uuidString)", isDirectory: true
            )
        }

        /// A fresh handle on the suite, as a relaunched app would get.
        func defaults() throws -> UserDefaults {
            try #require(UserDefaults(suiteName: suiteName))
        }

        /// A new store reading the same suite, standing in for the next app launch.
        @MainActor
        func makeStore() throws -> ResortStore {
            ResortStore(defaults: try defaults(), diskCache: ForecastDiskCache(directoryURL: cacheDirectory))
        }

        func remove() {
            UserDefaults(suiteName: suiteName)?.removePersistentDomain(forName: suiteName)
            try? FileManager.default.removeItem(at: cacheDirectory)
        }
    }

    @Test("A first launch starts on Alta, mid band, imperial units, no favourites and two default rules")
    @MainActor
    func firstLaunchDefaults() throws {
        let box = Sandbox()
        defer { box.remove() }
        let store = try box.makeStore()

        #expect(store.selectedResortSlug == "alta")
        #expect(store.selectedBand == .mid)
        #expect(store.unitSystem == .imperial)
        #expect(store.favoriteSlugs.isEmpty)
        #expect(store.alertRules.count == 2)
        #expect(store.alertRules.map(\.resortSlug) == ["alta", nil])
        #expect(store.alertRules.map(\.preferredBand) == [.mid, .summit])
        #expect(store.alertRules.map(\.minSnow24hCm) == [15.0, 20.0])
        #expect(store.alertRules.map(\.minPowderScore) == [8.0, 8.5])
        #expect(store.alertRules.allSatisfy { $0.isEnabled })
    }

    @Test("Unit system, band, selected resort and favourites persist to the next store")
    @MainActor
    func preferencesPersistAcrossStores() throws {
        let box = Sandbox()
        defer { box.remove() }
        let first = try box.makeStore()

        first.unitSystem = .metric
        first.selectedBand = .summit
        first.selectedResortSlug = "snowbird"
        first.toggleFavorite("zermatt")
        first.toggleFavorite("alta")
        first.toggleFavorite("niseko")
        first.toggleFavorite("niseko")  // on, then off again

        let second = try box.makeStore()
        #expect(second.unitSystem == .metric)
        #expect(second.selectedBand == .summit)
        #expect(second.selectedResortSlug == "snowbird")
        #expect(second.favoriteSlugs == ["alta", "zermatt"])
        #expect(second.isFavorite("alta"))
        #expect(!second.isFavorite("niseko"))

        // Storage keys and formats are part of the upgrade path; a rename would silently reset users.
        let defaults = try box.defaults()
        #expect(defaults.string(forKey: "cirque.unitSystem") == "metric")
        #expect(defaults.string(forKey: "cirque.selectedBand") == "summit")
        #expect(defaults.string(forKey: "cirque.selectedResortSlug") == "snowbird")
        #expect(defaults.stringArray(forKey: "cirque.favoriteSlugs") == ["alta", "zermatt"])
    }

    @Test("Unrecognised stored raw values fall back to the defaults")
    @MainActor
    func invalidRawValuesFallBack() throws {
        let box = Sandbox()
        defer { box.remove() }
        let defaults = try box.defaults()
        defaults.set("kelvin", forKey: "cirque.unitSystem")
        defaults.set("ridge", forKey: "cirque.selectedBand")
        defaults.set(Data("not json".utf8), forKey: "cirque.alertRules")

        let store = try box.makeStore()

        #expect(store.unitSystem == .imperial)
        #expect(store.selectedBand == .mid)
        #expect(store.alertRules.count == 2)
    }

    @Test("Deleting every powder-alert rule stays deleted on the next launch")
    @MainActor
    func emptyAlertRulesPersist() throws {
        let box = Sandbox()
        defer { box.remove() }
        let first = try box.makeStore()
        #expect(first.alertRules.count == 2)

        for rule in first.alertRules {
            first.removeAlertRule(rule.id)
        }
        #expect(first.alertRules.isEmpty)

        let second = try box.makeStore()
        #expect(second.alertRules.isEmpty)
        #expect(second.alertMatches.isEmpty)
    }

    @Test("Added, toggled and removed powder-alert rules persist to the next store")
    @MainActor
    func alertRuleEditsPersist() throws {
        let box = Sandbox()
        defer { box.remove() }
        let first = try box.makeStore()
        let defaultRules = first.alertRules
        let added = PowderAlertRule(resortSlug: "snowbird", preferredBand: .base, minSnow24hCm: 10, minPowderScore: 7)

        first.addAlertRule(added)
        first.toggleAlertRule(added.id)
        first.removeAlertRule(defaultRules[0].id)
        first.toggleAlertRule(UUID())  // unknown id: no effect
        first.removeAlertRule(UUID())

        let second = try box.makeStore()
        #expect(second.alertRules == first.alertRules)
        #expect(second.alertRules.count == 2)
        #expect(second.alertRules.first == defaultRules[1])
        #expect(second.alertRules.last?.id == added.id)
        #expect(second.alertRules.last?.isEnabled == false)
    }

    @Test("Store formatting helpers follow the selected unit system")
    @MainActor
    func formattingFollowsUnitSystem() throws {
        let box = Sandbox()
        defer { box.remove() }
        let store = try box.makeStore()
        let range = SnowRange(p10Cm: 12.7, p50Cm: 18.2, p90Cm: 25.4)

        #expect(store.formatSnow(25.4) == "10.0\"")
        #expect(store.formatSnow(25.4, decimals: 0) == "10\"")
        #expect(store.formatSnowRange(range) == "5–10\"")
        #expect(store.formatTemp(0) == "32°F")
        #expect(store.formatWind(100) == "62 mph")
        #expect(store.formatElevation(1000) == CirqueUnits.formatElevation(1000, unit: .imperial))

        store.unitSystem = .metric

        #expect(store.formatSnow(25.4) == "25.4 cm")
        #expect(store.formatSnowRange(range) == "13–25 cm")
        #expect(store.formatTemp(0) == "0°C")
        #expect(store.formatWind(100) == "100 km/h")
        #expect(store.formatElevation(1000) == CirqueUnits.formatElevation(1000, unit: .metric))
        #expect(store.formatElevation(1000) != CirqueUnits.formatElevation(1000, unit: .imperial))
    }

    @Test("A stored slug that is not in the catalogue falls back to the first resort for display")
    @MainActor
    func unknownSelectedSlugFallsBackToFirstResort() throws {
        let box = Sandbox()
        defer { box.remove() }
        try box.defaults().set("retired-resort", forKey: "cirque.selectedResortSlug")

        let store = try box.makeStore()

        // Pinned behaviour: the name shown is the first catalogue resort while the slug (and so the forecast
        // lookup) still points at the unknown resort.
        #expect(store.selectedResortSlug == "retired-resort")
        #expect(store.selectedResort == store.resorts.first)
        #expect(store.activeDisplayName == store.resorts.first?.name)
        #expect(store.currentForecast == nil)
        #expect(store.currentObservations == nil)
    }
}
