import CirqueCore
import Foundation
import Testing

@Suite("ResortStore iCloud preference sync")
struct ResortStoreCloudSyncTests {
    @MainActor
    private final class MockCloudStore: CloudKeyValueStoring {
        var storage: [String: Any] = [:]
        var synchronizeCount = 0
        private var externalChangeHandler: (@MainActor ([String]) -> Void)?

        func string(forKey aKey: String) -> String? {
            storage[aKey] as? String
        }

        func array(forKey aKey: String) -> [Any]? {
            storage[aKey] as? [Any]
        }

        func data(forKey aKey: String) -> Data? {
            storage[aKey] as? Data
        }

        func double(forKey aKey: String) -> Double {
            (storage[aKey] as? NSNumber)?.doubleValue ?? 0
        }

        func set(_ value: Any?, forKey aKey: String) {
            if let value {
                storage[aKey] = value
            } else {
                storage.removeValue(forKey: aKey)
            }
        }

        @discardableResult
        func synchronize() -> Bool {
            synchronizeCount += 1
            return true
        }

        func startObservingExternalChanges(_ handler: @escaping @MainActor ([String]) -> Void) {
            externalChangeHandler = handler
        }

        func simulateExternalChange(keys: [String]) {
            externalChangeHandler?(keys)
        }
    }

    private func makeDefaultsSuite() -> (suiteName: String, defaults: UserDefaults, cleanup: () -> Void) {
        let suiteName = "cirque-icloud-test-\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suiteName)!
        return (suiteName, defaults, {
            UserDefaults(suiteName: suiteName)?.removePersistentDomain(forName: suiteName)
        })
    }

    @Test("Local preference changes push to iCloud KVS and hydrate a fresh device")
    @MainActor
    func pushesLocalChangesAndHydratesNewDevice() throws {
        let deviceA = makeDefaultsSuite()
        let deviceB = makeDefaultsSuite()
        let cachesBase = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first!
        let cacheDirA = cachesBase.appendingPathComponent("cirque-cloud-a-\(UUID().uuidString)", isDirectory: true)
        let cacheDirB = cachesBase.appendingPathComponent("cirque-cloud-b-\(UUID().uuidString)", isDirectory: true)
        defer {
            deviceA.cleanup()
            deviceB.cleanup()
            try? FileManager.default.removeItem(at: cacheDirA)
            try? FileManager.default.removeItem(at: cacheDirB)
        }

        let cloud = MockCloudStore()
        let storeA = ResortStore(
            defaults: deviceA.defaults,
            diskCache: ForecastDiskCache(directoryURL: cacheDirA),
            cloudStore: cloud
        )
        let initialSyncs = cloud.synchronizeCount
        #expect(initialSyncs >= 1)

        storeA.unitSystem = .metric
        storeA.selectedBand = .summit
        storeA.selectedResortSlug = "niseko"
        storeA.toggleFavorite("alta")
        storeA.toggleFavorite("niseko")
        storeA.removeAlertRule(storeA.alertRules[0].id)

        #expect(cloud.synchronizeCount > initialSyncs)

        let storeB = ResortStore(
            defaults: deviceB.defaults,
            diskCache: ForecastDiskCache(directoryURL: cacheDirB),
            cloudStore: cloud
        )
        #expect(storeB.unitSystem == .metric)
        #expect(storeB.selectedBand == .summit)
        #expect(storeB.selectedResortSlug == "niseko")
        #expect(storeB.favoriteSlugs == ["alta", "niseko"])
        #expect(storeB.alertRules.count == 1)
    }

    @Test("External iCloud changes update an active store without echoing back")
    @MainActor
    func appliesExternalChangesWithoutEcho() throws {
        let device = makeDefaultsSuite()
        let cachesBase = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first!
        let cacheDir = cachesBase.appendingPathComponent("cirque-cloud-ext-\(UUID().uuidString)", isDirectory: true)
        defer {
            device.cleanup()
            try? FileManager.default.removeItem(at: cacheDir)
        }

        let cloud = MockCloudStore()
        let store = ResortStore(
            defaults: device.defaults,
            diskCache: ForecastDiskCache(directoryURL: cacheDir),
            cloudStore: cloud
        )
        let syncsBeforeExternal = cloud.synchronizeCount

        cloud.set("metric", forKey: "cirque.unitSystem")
        cloud.set("base", forKey: "cirque.selectedBand")
        cloud.set("chamonix", forKey: "cirque.selectedResortSlug")
        cloud.set(["chamonix", "zermatt"], forKey: "cirque.favoriteSlugs")
        cloud.simulateExternalChange(keys: [
            "cirque.unitSystem",
            "cirque.selectedBand",
            "cirque.selectedResortSlug",
            "cirque.favoriteSlugs"
        ])

        #expect(store.unitSystem == .metric)
        #expect(store.selectedBand == .base)
        #expect(store.selectedResortSlug == "chamonix")
        #expect(store.favoriteSlugs == ["chamonix", "zermatt"])
        #expect(cloud.synchronizeCount == syncsBeforeExternal)
    }

    @Test("Last-write-wins adopts newer cloud preferences on launch and pushes newer offline edits")
    @MainActor
    func timestampedReconciliationOnLaunch() throws {
        let deviceA = makeDefaultsSuite()
        let deviceB = makeDefaultsSuite()
        let cachesBase = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first!
        let cacheDirA = cachesBase.appendingPathComponent("cirque-lww-a-\(UUID().uuidString)", isDirectory: true)
        let cacheDirB = cachesBase.appendingPathComponent("cirque-lww-b-\(UUID().uuidString)", isDirectory: true)
        defer {
            deviceA.cleanup()
            deviceB.cleanup()
            try? FileManager.default.removeItem(at: cacheDirA)
            try? FileManager.default.removeItem(at: cacheDirB)
        }

        let cloud = MockCloudStore()

        // Device B wrote older favorites at t=100, but newer unitSystem offline at t=300.
        var clockB = Date(timeIntervalSince1970: 100)
        let initialB = ResortStore(
            defaults: deviceB.defaults,
            diskCache: ForecastDiskCache(directoryURL: cacheDirB),
            cloudStore: nil,
            now: { clockB }
        )
        initialB.toggleFavorite("snowbird")
        clockB = Date(timeIntervalSince1970: 300)
        initialB.unitSystem = .metric

        // Device A wrote newer favorites at t=200 and older unitSystem at t=200.
        let clockA = Date(timeIntervalSince1970: 200)
        let storeA = ResortStore(
            defaults: deviceA.defaults,
            diskCache: ForecastDiskCache(directoryURL: cacheDirA),
            cloudStore: cloud,
            now: { clockA }
        )
        storeA.toggleFavorite("alta")
        storeA.toggleFavorite("niseko")
        storeA.unitSystem = .imperial

        // Re-launching Device B with cloudStore reconciles both directions by timestamp.
        let relaunchedB = ResortStore(
            defaults: deviceB.defaults,
            diskCache: ForecastDiskCache(directoryURL: cacheDirB),
            cloudStore: cloud,
            now: { Date(timeIntervalSince1970: 350) }
        )
        #expect(relaunchedB.favoriteSlugs == ["alta", "niseko"])
        #expect(relaunchedB.unitSystem == .metric)
        #expect(cloud.string(forKey: "cirque.unitSystem") == "metric")
        #expect(cloud.double(forKey: "cirque.unitSystem.updatedAt") == 300)
    }

    @Test("Stale external iCloud updates do not overwrite newer local preferences")
    @MainActor
    func ignoresStaleExternalChangesAndAcceptsNewerOnes() throws {
        let device = makeDefaultsSuite()
        let cachesBase = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first!
        let cacheDir = cachesBase.appendingPathComponent("cirque-lww-ext-\(UUID().uuidString)", isDirectory: true)
        defer {
            device.cleanup()
            try? FileManager.default.removeItem(at: cacheDir)
        }

        let cloud = MockCloudStore()
        let currentNow = Date(timeIntervalSince1970: 200)
        let store = ResortStore(
            defaults: device.defaults,
            diskCache: ForecastDiskCache(directoryURL: cacheDir),
            cloudStore: cloud,
            now: { currentNow }
        )

        store.toggleFavorite("alta")
        store.selectedResortSlug = "alta"
        let syncsAfterLocal = cloud.synchronizeCount

        // Stale external change (t=100 < local t=200) is ignored.
        cloud.set(["snowbird"], forKey: "cirque.favoriteSlugs")
        cloud.set(100.0, forKey: "cirque.favoriteSlugs.updatedAt")
        cloud.set("snowbird", forKey: "cirque.selectedResortSlug")
        cloud.set(100.0, forKey: "cirque.selectedResortSlug.updatedAt")
        cloud.simulateExternalChange(keys: ["cirque.favoriteSlugs", "cirque.selectedResortSlug"])

        #expect(store.favoriteSlugs == ["alta"])
        #expect(store.selectedResortSlug == "alta")
        #expect(cloud.synchronizeCount == syncsAfterLocal)

        // Newer external change (t=300 > local t=200) is applied without echoing.
        cloud.set(["chamonix", "zermatt"], forKey: "cirque.favoriteSlugs")
        cloud.set(300.0, forKey: "cirque.favoriteSlugs.updatedAt")
        cloud.simulateExternalChange(keys: ["cirque.favoriteSlugs"])

        #expect(store.favoriteSlugs == ["chamonix", "zermatt"])
        #expect(cloud.synchronizeCount == syncsAfterLocal)
    }

    @Test("Fresh device persists pulled iCloud preferences to local UserDefaults on launch")
    @MainActor
    func freshDevicePersistsCloudPreferencesLocallyOnLaunch() throws {
        let deviceA = makeDefaultsSuite()
        let deviceB = makeDefaultsSuite()
        let cachesBase = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first!
        let cacheDirA = cachesBase.appendingPathComponent("cirque-persist-a-\(UUID().uuidString)", isDirectory: true)
        let cacheDirB = cachesBase.appendingPathComponent("cirque-persist-b-\(UUID().uuidString)", isDirectory: true)
        defer {
            deviceA.cleanup()
            deviceB.cleanup()
            try? FileManager.default.removeItem(at: cacheDirA)
            try? FileManager.default.removeItem(at: cacheDirB)
        }

        let cloud = MockCloudStore()
        let storeA = ResortStore(
            defaults: deviceA.defaults,
            diskCache: ForecastDiskCache(directoryURL: cacheDirA),
            cloudStore: cloud,
            now: { Date(timeIntervalSince1970: 500) }
        )
        storeA.unitSystem = .metric
        storeA.selectedBand = .summit
        storeA.selectedResortSlug = "zermatt"
        storeA.toggleFavorite("zermatt")
        storeA.removeAlertRule(storeA.alertRules[0].id)

        // Fresh device launches with iCloud available: must persist pulled values into local UserDefaults.
        _ = ResortStore(
            defaults: deviceB.defaults,
            diskCache: ForecastDiskCache(directoryURL: cacheDirB),
            cloudStore: cloud,
            now: { Date(timeIntervalSince1970: 600) }
        )
        #expect(deviceB.defaults.string(forKey: "cirque.unitSystem") == "metric")
        #expect(deviceB.defaults.string(forKey: "cirque.selectedBand") == "summit")
        #expect(deviceB.defaults.string(forKey: "cirque.selectedResortSlug") == "zermatt")
        #expect(deviceB.defaults.stringArray(forKey: "cirque.favoriteSlugs") == ["zermatt"])
        #expect(deviceB.defaults.data(forKey: "cirque.alertRules") != nil)

        // Subsequent offline launch (cloudStore: nil) must still have all synced preferences locally.
        let offlineB = ResortStore(
            defaults: deviceB.defaults,
            diskCache: ForecastDiskCache(directoryURL: cacheDirB),
            cloudStore: nil
        )
        #expect(offlineB.unitSystem == .metric)
        #expect(offlineB.selectedBand == .summit)
        #expect(offlineB.selectedResortSlug == "zermatt")
        #expect(offlineB.favoriteSlugs == ["zermatt"])
        #expect(offlineB.alertRules.count == 1)
    }
}
