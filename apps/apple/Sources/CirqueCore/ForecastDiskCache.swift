import Foundation

public struct CachedForecastEntry: Codable, Sendable, Equatable {
    public let forecast: ForecastResponse
    public let cachedAt: Date

    public init(forecast: ForecastResponse, cachedAt: Date) {
        self.forecast = forecast
        self.cachedAt = cachedAt
    }
}

public struct CachedDashboardEntry: Codable, Sendable, Equatable {
    public let dashboard: DashboardResponse
    public let cachedAt: Date

    public init(dashboard: DashboardResponse, cachedAt: Date) {
        self.dashboard = dashboard
        self.cachedAt = cachedAt
    }
}

public actor ForecastDiskCache {
    public nonisolated let directoryURL: URL
    public nonisolated let maxForecastEntries: Int
    private let encoder: JSONEncoder
    private let decoder: JSONDecoder

    private static let allowedKeyCharacters = CharacterSet.alphanumerics
        .union(CharacterSet(charactersIn: "-_"))

    public init(directoryURL: URL? = nil, maxForecastEntries: Int = 64) {
        if let directoryURL {
            self.directoryURL = directoryURL
        } else {
            let cachesBase = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first
                ?? FileManager.default.temporaryDirectory
            // UI tests pass a unique name to start from an empty cache.
            let name = ProcessInfo.processInfo.environment["CIRQUE_OFFLINE_CACHE_NAME"] ?? "cirque-offline-cache"
            self.directoryURL = cachesBase.appendingPathComponent(name, isDirectory: true)
        }
        self.maxForecastEntries = max(1, maxForecastEntries)

        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .iso8601
        self.encoder = encoder

        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .iso8601
        self.decoder = decoder
    }

    public func saveForecast(_ forecast: ForecastResponse, for slug: String, cachedAt: Date = Date()) throws {
        try ensureDirectoryExists()
        let entry = CachedForecastEntry(forecast: forecast, cachedAt: cachedAt)
        let data = try encoder.encode(entry)
        let url = forecastFileURL(for: slug)
        try data.write(to: url, options: [.atomic])
        pruneOverflowForecastsIfNeeded(keeping: url.lastPathComponent)
    }

    public func loadForecast(for slug: String) -> CachedForecastEntry? {
        let url = forecastFileURL(for: slug)
        guard let data = try? Data(contentsOf: url) else {
            return nil
        }
        guard let entry = try? decoder.decode(CachedForecastEntry.self, from: data),
              // Earlier app versions saved the API's invented outage forecasts
              entry.forecast.provenance.cacheStatus != .fallback else {
            return nil
        }
        return entry
    }

    public func saveDashboard(_ dashboard: DashboardResponse, key: String = "default", cachedAt: Date = Date()) throws {
        try ensureDirectoryExists()
        let entry = CachedDashboardEntry(dashboard: dashboard, cachedAt: cachedAt)
        let data = try encoder.encode(entry)
        let url = dashboardFileURL(for: key)
        try data.write(to: url, options: [.atomic])
    }

    public func loadDashboard(key: String = "default") -> CachedDashboardEntry? {
        let url = dashboardFileURL(for: key)
        guard let data = try? Data(contentsOf: url) else {
            return nil
        }
        return try? decoder.decode(CachedDashboardEntry.self, from: data)
    }

    /// Removes expired or unreadable `forecast-*.json` files while leaving dashboards untouched.
    @discardableResult
    public func pruneExpiredForecasts(maxAge: TimeInterval, now: Date = Date()) -> Int {
        guard maxAge >= 0 else { return 0 }
        let cutoff = now.addingTimeInterval(-maxAge)
        let files = forecastFiles()
        var removed = 0
        for file in files {
            let shouldRemove: Bool
            if let data = try? Data(contentsOf: file),
               let entry = try? decoder.decode(CachedForecastEntry.self, from: data),
               entry.forecast.provenance.cacheStatus != .fallback {
                shouldRemove = entry.cachedAt < cutoff
            } else {
                shouldRemove = true
            }
            if shouldRemove, (try? FileManager.default.removeItem(at: file)) != nil {
                removed += 1
            }
        }
        return removed
    }

    public func clearAll() throws {
        if FileManager.default.fileExists(atPath: directoryURL.path) {
            try FileManager.default.removeItem(at: directoryURL)
        }
    }

    private func pruneOverflowForecastsIfNeeded(keeping protectedFileName: String) {
        let files = forecastFiles()
        guard files.count > maxForecastEntries else { return }

        let overflow = files.count - maxForecastEntries
        let candidates = files
            .filter { $0.lastPathComponent != protectedFileName }
            .map { url -> (url: URL, modified: Date) in
                let values = try? url.resourceValues(forKeys: [.contentModificationDateKey])
                return (url, values?.contentModificationDate ?? .distantPast)
            }
            .sorted { lhs, rhs in
                if lhs.modified != rhs.modified {
                    return lhs.modified < rhs.modified
                }
                return lhs.url.lastPathComponent < rhs.url.lastPathComponent
            }

        for item in candidates.prefix(overflow) {
            try? FileManager.default.removeItem(at: item.url)
        }
    }

    private func forecastFiles() -> [URL] {
        guard let urls = try? FileManager.default.contentsOfDirectory(
            at: directoryURL,
            includingPropertiesForKeys: [.contentModificationDateKey],
            options: [.skipsHiddenFiles]
        ) else {
            return []
        }
        return urls.filter { url in
            let name = url.lastPathComponent
            return name.hasPrefix("forecast-") && name.hasSuffix(".json")
        }
    }

    private func ensureDirectoryExists() throws {
        if !FileManager.default.fileExists(atPath: directoryURL.path) {
            try FileManager.default.createDirectory(at: directoryURL, withIntermediateDirectories: true)
        }
    }

    private func forecastFileURL(for slug: String) -> URL {
        directoryURL.appendingPathComponent("forecast-\(sanitizedKey(slug)).json", isDirectory: false)
    }

    private func dashboardFileURL(for key: String) -> URL {
        directoryURL.appendingPathComponent("dashboard-\(sanitizedKey(key)).json", isDirectory: false)
    }

    private func sanitizedKey(_ raw: String) -> String {
        let mapped = raw.unicodeScalars.map { Self.allowedKeyCharacters.contains($0) ? Character($0) : "_" }
        let result = String(mapped)
        return result.isEmpty ? "default" : result
    }
}
