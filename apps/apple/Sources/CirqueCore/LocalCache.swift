import CryptoKit
import Dependencies
import Foundation
import Sharing

/// Identifies a cached payload in `LocalCache`.
public enum CacheKey: Hashable, Sendable {
    case resorts
    case forecast(slug: String)
    case alerts(slug: String)
    case observations(slug: String)
    case travelCorridor(id: String)
    case trackRecord(slug: String)
    case dashboard
    case compare
    case accuracy
    case liveVerification

    var fileName: String {
        switch self {
        case .resorts: "resorts.json"
        case .forecast(let slug): "forecast-\(Self.digest(slug)).json"
        case .alerts(let slug): "alerts-\(Self.digest(slug)).json"
        case .observations(let slug): "observations-\(Self.digest(slug)).json"
        case .travelCorridor(let id): "travel-\(Self.digest(id)).json"
        case .trackRecord(let slug): "track-record-\(Self.digest(slug)).json"
        case .dashboard: "dashboard.json"
        case .compare: "compare.json"
        case .accuracy: "accuracy.json"
        case .liveVerification: "live-verification.json"
        }
    }

    private static func digest(_ input: String) -> String {
        CacheHexDigest.sha256Hex(input)
    }
}

enum CacheHexDigest {
    private static let hexDigits: [UInt8] = Array("0123456789abcdef".utf8)

    static func sha256Hex(_ input: String) -> String {
        let digest = SHA256.hash(data: Data(input.utf8))
        return String(unsafeUninitializedCapacity: 64) { buffer in
            var index = 0
            for byte in digest {
                buffer[index] = hexDigits[Int(byte >> 4)]
                buffer[index + 1] = hexDigits[Int(byte & 0x0F)]
                index += 2
            }
            return 64
        }
    }
}

/// A cached payload paired with the timestamp when it was saved.
public struct CachedValue<Value: Sendable>: Sendable {
    public let value: Value
    public let savedAt: Date

    public init(value: Value, savedAt: Date) {
        self.value = value
        self.savedAt = savedAt
    }
}

extension CachedValue: Equatable where Value: Equatable {}

/// Persisted alerts snapshot for a resort, preserving status and check timestamp.
public struct CachedAlerts: Codable, Sendable, Equatable {
    public let alerts: [WeatherAlert]
    public let status: AlertsStatus?
    public let checkedAt: Date

    public init(alerts: [WeatherAlert], status: AlertsStatus?, checkedAt: Date) {
        self.alerts = alerts
        self.status = status
        self.checkedAt = checkedAt
    }

    public func alertsState() -> AlertsState {
        switch status {
        case .current:
            .current(checkedAt: checkedAt)
        case .notCovered:
            .notCovered
        case .unavailable, .unknown, nil:
            .unavailable(lastCheckedAt: checkedAt)
        }
    }
}

/// Synchronous-read local cache for stale-while-revalidate hydration.
public protocol LocalCache: Sendable {
    func loadEntry<T: Codable & Sendable>(_ type: T.Type, for key: CacheKey) -> CachedValue<T>?
    func save<T: Codable & Sendable>(_ value: T, for key: CacheKey, savedAt: Date)
    func remove(for key: CacheKey)
    func clearAll()
}

public extension LocalCache {
    func load<T: Codable & Sendable>(_ type: T.Type, for key: CacheKey) -> T? {
        loadEntry(type, for: key)?.value
    }

    func save<T: Codable & Sendable>(_ value: T, for key: CacheKey) {
        save(value, for: key, savedAt: Date())
    }
}

/// Versioned disk envelope so schema bumps or corrupt files cleanly fall back to a cache miss.
struct CacheEnvelope<Value: Sendable>: Sendable {
    let schemaVersion: Int
    let savedAt: Date
    let value: Value
}

extension CacheEnvelope: Encodable where Value: Encodable {}
extension CacheEnvelope: Decodable where Value: Decodable {}

/// `swift-sharing` (`.fileStorage`) backed local cache, scoped per API origin and schema version.
/// Reads hydrate synchronously from `FileStorage` so `@MainActor` models render without a blank loading
/// frame; `Sharing` handles thread-safe locking, atomic writes, and in-memory test isolation.
public final class SharingLocalCache: LocalCache, Sendable {
    public static let schemaVersion = 1

    private struct Entry: Sendable {
        let shared: any Sendable
        let clear: @Sendable () -> Void
    }

    public let directory: URL
    private let fileStorage: FileStorage
    private let isFileSystem: Bool
    private let entries = LockIsolated<[CacheKey: Entry]>([:])

    public convenience init(baseURL: URL, cacheName: String? = nil) {
        let cachesRoot = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first
            ?? FileManager.default.temporaryDirectory
        let name = cacheName
            ?? ProcessInfo.processInfo.environment["CIRQUE_OFFLINE_CACHE_NAME"]
            ?? "cirque-local-cache"
        let dir = Self.defaultDirectory(root: cachesRoot.appending(path: name, directoryHint: .isDirectory), baseURL: baseURL)
        self.init(directory: dir, fileStorage: .fileSystem, isFileSystem: true)
    }

    public convenience init(directory: URL) {
        self.init(directory: directory, fileStorage: .fileSystem, isFileSystem: true)
    }

    static func defaultDirectory(root: URL, baseURL: URL) -> URL {
        let originHash = CacheHexDigest.sha256Hex(baseURL.absoluteString)
        return root
            .appending(path: originHash, directoryHint: .isDirectory)
            .appending(path: "v\(schemaVersion)", directoryHint: .isDirectory)
    }

    /// Isolated in-memory cache backed by `Sharing`'s `FileStorage.inMemory`, for unit tests.
    public static func inMemory() -> SharingLocalCache {
        let virtualDir = URL(filePath: "/cirque-in-memory-cache/\(UUID().uuidString)", directoryHint: .isDirectory)
        return SharingLocalCache(directory: virtualDir, fileStorage: .inMemory, isFileSystem: false)
    }

    private init(directory: URL, fileStorage: FileStorage, isFileSystem: Bool) {
        self.directory = directory
        self.fileStorage = fileStorage
        self.isFileSystem = isFileSystem
    }

    private enum CacheDecodeError: Error {
        case invalidEnvelope
    }

    private static let coderLock = NSLock()
    nonisolated(unsafe) private static let isoDecoder: JSONDecoder = {
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .iso8601
        return decoder
    }()
    nonisolated(unsafe) private static let isoEncoder: JSONEncoder = {
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .iso8601
        return encoder
    }()

    private static func decodeEnvelope<T: Decodable>(_ type: T.Type, from data: Data) throws -> T {
        try coderLock.withLock {
            try isoDecoder.decode(type, from: data)
        }
    }

    private static func encodeEnvelope<T: Encodable>(_ value: T) throws -> Data {
        try coderLock.withLock {
            try isoEncoder.encode(value)
        }
    }

    public func loadEntry<T: Codable & Sendable>(_ type: T.Type, for key: CacheKey) -> CachedValue<T>? {
        let box = sharedEnvelope(T.self, for: key)
        guard let envelope = box.wrappedValue else {
            if isFileSystem {
                _ = entries.withValue { $0.removeValue(forKey: key) }
                try? FileManager.default.removeItem(at: fileURL(for: key))
            }
            return nil
        }
        return CachedValue(value: envelope.value, savedAt: envelope.savedAt)
    }

    public func save<T: Codable & Sendable>(_ value: T, for key: CacheKey, savedAt: Date = Date()) {
        let envelope = CacheEnvelope(schemaVersion: Self.schemaVersion, savedAt: savedAt, value: value)
        sharedEnvelope(T.self, for: key).withLock { $0 = envelope }
    }

    public func remove(for key: CacheKey) {
        if isFileSystem {
            _ = entries.withValue { $0.removeValue(forKey: key) }
            try? FileManager.default.removeItem(at: fileURL(for: key))
        } else {
            let entry = entries.withValue { $0.removeValue(forKey: key) }
            entry?.clear()
        }
    }

    public func clearAll() {
        if isFileSystem {
            // Drop all Shared instances first so FileStorageKey cancels its DispatchSource
            // before we delete the directory (otherwise `.delete` recreates an empty file).
            entries.withValue { $0.removeAll() }
            try? FileManager.default.removeItem(at: directory)
        } else {
            let all = entries.withValue { dict in
                let values = Array(dict.values)
                dict.removeAll()
                return values
            }
            for entry in all {
                entry.clear()
            }
        }
    }

    private func sharedEnvelope<T: Codable & Sendable>(
        _ type: T.Type,
        for key: CacheKey
    ) -> Shared<CacheEnvelope<T>?> {
        entries.withValue { dict in
            if let existing = dict[key]?.shared as? Shared<CacheEnvelope<T>?> {
                return existing
            }
            let url = fileURL(for: key)
            let dir = directory
            let storage = fileStorage
            let removeOnCorrupt = isFileSystem
            let decode: @Sendable (Data) throws -> CacheEnvelope<T>? = { data in
                guard let envelope = try? Self.decodeEnvelope(CacheEnvelope<T>.self, from: data),
                      envelope.schemaVersion == Self.schemaVersion
                else {
                    if removeOnCorrupt {
                        try? FileManager.default.removeItem(at: url)
                    }
                    throw CacheDecodeError.invalidEnvelope
                }
                if let forecast = envelope.value as? ForecastResponse,
                   forecast.provenance.cacheStatus == .fallback {
                    if removeOnCorrupt {
                        try? FileManager.default.removeItem(at: url)
                    }
                    throw CacheDecodeError.invalidEnvelope
                }
                return envelope
            }
            let encode: @Sendable (CacheEnvelope<T>?) throws -> Data = { envelope in
                guard let envelope else { return Data() }
                if removeOnCorrupt {
                    try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
                }
                return try Self.encodeEnvelope(envelope)
            }
            let box = withDependencies {
                $0.defaultFileStorage = storage
            } operation: {
                Shared<CacheEnvelope<T>?>(wrappedValue: nil, .fileStorage(url, decode: decode, encode: encode))
            }
            dict[key] = Entry(shared: box, clear: { box.withLock { $0 = nil } })
            return box
        }
    }

    private func fileURL(for key: CacheKey) -> URL {
        directory.appending(path: key.fileName, directoryHint: .notDirectory)
    }
}

/// Disabled cache, used when no persistence is desired (e.g., previews or isolated tests).
public struct NoOpLocalCache: LocalCache {
    public init() {}
    public func loadEntry<T: Codable & Sendable>(_ type: T.Type, for key: CacheKey) -> CachedValue<T>? { nil }
    public func save<T: Codable & Sendable>(_ value: T, for key: CacheKey, savedAt: Date) {}
    public func remove(for key: CacheKey) {}
    public func clearAll() {}
}
