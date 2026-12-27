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
}
