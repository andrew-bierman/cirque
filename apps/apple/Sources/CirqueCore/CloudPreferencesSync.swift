import Foundation

/// Minimal abstraction over `NSUbiquitousKeyValueStore` so `ResortStore` can sync preferences
/// across iCloud-signed-in Apple devices and remain deterministic in unit tests.
@MainActor
public protocol CloudKeyValueStoring: AnyObject {
    func string(forKey aKey: String) -> String?
    func array(forKey aKey: String) -> [Any]?
    func data(forKey aKey: String) -> Data?
    func double(forKey aKey: String) -> Double
    func set(_ value: Any?, forKey aKey: String)
    @discardableResult func synchronize() -> Bool
    func startObservingExternalChanges(_ handler: @escaping @MainActor ([String]) -> Void)
}

@MainActor
public final class UbiquitousKeyValueStoreBridge: CloudKeyValueStoring {
    public static let shared = UbiquitousKeyValueStoreBridge()

    private let store: NSUbiquitousKeyValueStore
    private var observer: NSObjectProtocol?

    public init(store: NSUbiquitousKeyValueStore = .default) {
        self.store = store
    }

    public func string(forKey aKey: String) -> String? {
        store.string(forKey: aKey)
    }

    public func array(forKey aKey: String) -> [Any]? {
        store.array(forKey: aKey)
    }

    public func data(forKey aKey: String) -> Data? {
        store.data(forKey: aKey)
    }

    public func double(forKey aKey: String) -> Double {
        store.double(forKey: aKey)
    }

    public func set(_ value: Any?, forKey aKey: String) {
        store.set(value, forKey: aKey)
    }

    @discardableResult
    public func synchronize() -> Bool {
        store.synchronize()
    }

    public func startObservingExternalChanges(_ handler: @escaping @MainActor ([String]) -> Void) {
        guard observer == nil else { return }
        observer = NotificationCenter.default.addObserver(
            forName: NSUbiquitousKeyValueStore.didChangeExternallyNotification,
            object: store,
            queue: .main
        ) { notification in
            let reason = notification.userInfo?[NSUbiquitousKeyValueStoreChangeReasonKey] as? Int
            guard reason == NSUbiquitousKeyValueStoreServerChange
                || reason == NSUbiquitousKeyValueStoreInitialSyncChange
                || reason == NSUbiquitousKeyValueStoreAccountChange
            else {
                return
            }
            let keys = notification.userInfo?[NSUbiquitousKeyValueStoreChangedKeysKey] as? [String] ?? []
            MainActor.assumeIsolated {
                handler(keys)
            }
        }
    }
}
