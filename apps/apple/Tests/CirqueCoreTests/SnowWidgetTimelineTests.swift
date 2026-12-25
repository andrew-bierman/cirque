import CirqueCore
import Foundation
import Testing

@Suite("Snow widget timeline")
struct SnowWidgetTimelineTests {
    // Whole seconds: the cache writes `.iso8601` dates.
    private static let t0 = Date(timeIntervalSince1970: 1_765_344_000)
    private static let hour: TimeInterval = 3600

    // Typed constants: inline tuples of literals are too slow to type-check inside `@Test`.
    private static let clampCases: [(Double, Double)] = [
        (-3, 0), (-0.0, 0), (0, 0), (10, 10), (42, 10)
    ]
    /// Cache age in seconds, and whether a forecast that old is still shown. The limit is 6h (21,600s).
    private static let ageLimitCases: [(TimeInterval, Bool)] = [
        (21_599, true), (21_600, false), (172_800, false), (-60, true), (-7_200, false)
    ]

    // MARK: - Content

    @Test("Content takes the mid band's median values")
    func contentMapsForecast() throws {
        let content = try #require(SnowWidgetContent(forecast: try Self.forecast()))
        #expect(content.resortName == "Alta Ski Area")
        #expect(content.bandTitle == "Mid")
        #expect(content.snow24hCm == 18.2)
        #expect(content.snow48hCm == 28.4)
        #expect(content.powderScore == 9.1)
        #expect(content.isPlaceholder == false)
        #expect(content.cachedAgeHours == nil)
        #expect(content.ageLabel == nil)
        #expect(content.compactAgeLabel == nil)
    }

    @Test("Finite values outside the valid range are clamped", arguments: clampCases)
    func scoreIsClamped(raw: Double, expected: Double) throws {
        let content = try #require(SnowWidgetContent(forecast: try Self.forecast(snow24h: -1, score: raw)))
        #expect(content.powderScore == expected)
        #expect(content.powderScore.sign == .plus)
        #expect(content.snow24hCm == 0)
    }

    @Test("Non-finite values make the forecast unusable instead of reading as zero", arguments: [
        Double.nan, .infinity, -.infinity
    ])
    func nonFiniteIsRejected(bad: Double) throws {
        let forecasts = [
            try Self.forecast(score: bad),
            try Self.forecast(snow24h: bad),
            try Self.forecast(snow48h: bad)
        ]
        for forecast in forecasts {
            #expect(SnowWidgetContent(forecast: forecast) == nil)
        }
    }

    @Test("The placeholder carries no sample numbers; the gallery sample is readable")
    func placeholderAndSample() {
        let placeholder = SnowWidgetContent.placeholder
        #expect(placeholder.isPlaceholder)
        #expect(placeholder.snow24hCm == 0)
        #expect(placeholder.snow48hCm == 0)
        #expect(placeholder.powderScore == 0)
        #expect(placeholder.accessibilitySummary == "Cirque snow forecast unavailable")

        let sample = SnowWidgetContent.gallerySample()
        #expect(sample.isPlaceholder == false)
        #expect(sample.snow24hCm > 0)
    }

    @Test("Age labels", arguments: [(0, "<1h ago"), (1, "1h ago"), (5, "5h ago")])
    func ageLabels(hours: Int, expected: String) throws {
        let content = try #require(SnowWidgetContent(forecast: try Self.forecast(), cachedAgeHours: hours))
        #expect(content.compactAgeLabel == expected)
        #expect(content.ageLabel == "Cached \(expected)")
    }

    @Test("The spoken summary gives units, score and age")
    func accessibilitySummary() throws {
        let forecast = try Self.forecast()
        let live = try #require(SnowWidgetContent(forecast: forecast)).accessibilitySummary
        #expect(live.contains("Alta Ski Area"))
        #expect(live.contains("24 hour snowfall 7.2 inches"))
        #expect(live.contains("powder score 9.1 out of 10"))
        #expect(!live.contains("cached"))

        let metric = try #require(SnowWidgetContent(forecast: forecast, unitSystem: .metric, cachedAgeHours: 1))
        #expect(metric.accessibilitySummary.contains("24 hour snowfall 18.2 centimeters"))
        #expect(metric.accessibilitySummary.hasSuffix("cached 1 hour ago"))

        let recent = try #require(SnowWidgetContent(forecast: forecast, cachedAgeHours: 0))
        #expect(recent.accessibilitySummary.hasSuffix("cached less than 1 hour ago"))
        let older = try #require(SnowWidgetContent(forecast: forecast, cachedAgeHours: 3))
        #expect(older.accessibilitySummary.hasSuffix("cached 3 hours ago"))
    }

    // MARK: - Timeline, end to end

    @Test("A live fetch is shown, saved, and planned through to expiry")
    func liveTimeline() async throws {
        let forecast = try Self.forecast(snow24h: 33)
        let rig = try Rig(.respond(200, JSONEncoder().encode(forecast)))
        defer { rig.remove() }

        let timeline = await rig.loader(now: Self.t0).loadTimeline()

        #expect(timeline.refreshAfter == Self.t0.addingTimeInterval(30 * 60))
        let first = try #require(timeline.entries.first)
        #expect(first.date == Self.t0)
        #expect(first.content.snow24hCm == 33)
        #expect(first.content.cachedAgeHours == nil)
        #expect(timeline.entries.map(\.date) == (0 ... 6).map { Self.t0.addingTimeInterval(Double($0) * Self.hour) })
        #expect(timeline.entries.map(\.content.cachedAgeHours) == [nil, 1, 2, 3, 4, 5, nil])
        #expect(timeline.entries.map(\.content.isPlaceholder) == [false, false, false, false, false, false, true])

        let saved = await rig.cache.loadForecast(for: "alta")
        #expect(saved?.forecast == forecast)
        #expect(saved?.cachedAt == Self.t0)
        #expect(rig.requestedPaths == ["/v1/resorts/alta/forecast"])
    }

    @Test("The loader fetches and caches the slug it was given")
    func usesInjectedSlug() async throws {
        let rig = try Rig(.respond(200, JSONEncoder().encode(try Self.forecast())))
        defer { rig.remove() }
        _ = await rig.loader(slug: "snowbird", now: Self.t0).loadTimeline()
        #expect(rig.requestedPaths == ["/v1/resorts/snowbird/forecast"])
        #expect(await rig.cache.loadForecast(for: "snowbird") != nil)
        #expect(await rig.cache.loadForecast(for: "alta") == nil)
    }

    @Test("A failed fetch shows the cached forecast with its age and retries sooner", arguments: [
        SnowWidgetStubReply.respond(503, Data()),
        .respond(200, Data("{\"not\":\"a forecast\"}".utf8)),
        .fail(.notConnectedToInternet)
    ])
    func cachedTimeline(reply: SnowWidgetStubReply) async throws {
        let rig = try Rig(reply)
        defer { rig.remove() }
        let forecast = try Self.forecast(snow24h: 12)
        try await rig.cache.saveForecast(forecast, for: "alta", cachedAt: Self.t0)
        let now = Self.t0.addingTimeInterval(2.5 * Self.hour)

        let timeline = await rig.loader(now: now).loadTimeline()

        #expect(timeline.refreshAfter == now.addingTimeInterval(15 * 60))
        #expect(timeline.entries.first?.content.snow24hCm == 12)
        #expect(timeline.entries.first?.content.ageLabel == "Cached 2h ago")
        #expect(timeline.entries.map(\.date) == [now] + (3 ... 6).map { Self.t0.addingTimeInterval(Double($0) * Self.hour) })
        #expect(timeline.entries.map(\.content.cachedAgeHours) == [2, 3, 4, 5, nil])
        #expect(timeline.entries.last?.content == .placeholder)
        // The failure must not refresh the cached copy's timestamp.
        #expect(await rig.cache.loadForecast(for: "alta")?.cachedAt == Self.t0)
    }

    @Test("Cached forecasts stop being used at the age limit, or when dated in the future", arguments: ageLimitCases)
    func cacheAgeLimits(age: TimeInterval, usable: Bool) async throws {
        let rig = try Rig(.fail(.timedOut))
        defer { rig.remove() }
        try await rig.cache.saveForecast(try Self.forecast(), for: "alta", cachedAt: Self.t0)

        let timeline = await rig.loader(now: Self.t0.addingTimeInterval(age)).loadTimeline()

        let first = try #require(timeline.entries.first)
        #expect(first.content.isPlaceholder == !usable)
        #expect(timeline.entries.last?.content.isPlaceholder == true)
        #expect(timeline.entries.map(\.date) == timeline.entries.map(\.date).sorted())
        if age < 0, usable {
            #expect(first.content.cachedAgeHours == 0)
        }
    }

    @Test("With no network and no cache the widget shows only the placeholder")
    func nothingUsable() async throws {
        let rig = try Rig(.fail(.notConnectedToInternet))
        defer { rig.remove() }
        let timeline = await rig.loader(now: Self.t0).loadTimeline()
        #expect(timeline.entries == [SnowWidgetTimelineEntry(date: Self.t0, content: .placeholder)])
        #expect(timeline.refreshAfter == Self.t0.addingTimeInterval(15 * 60))
    }

    @Test("A corrupt cache file reads as no forecast")
    func corruptCache() async throws {
        let rig = try Rig(.fail(.notConnectedToInternet))
        defer { rig.remove() }
        try FileManager.default.createDirectory(at: rig.directory, withIntermediateDirectories: true)
        try Data("garbage".utf8).write(to: rig.directory.appendingPathComponent("forecast-alta.json"))
        let timeline = await rig.loader(now: Self.t0).loadTimeline()
        #expect(timeline.entries.map(\.content) == [.placeholder])
    }

    @Test("A stalled request is dropped at the deadline and the cache is used", .timeLimit(.minutes(1)))
    func stalledRequest() async throws {
        let rig = try Rig(.stall)
        defer { rig.remove() }
        try await rig.cache.saveForecast(try Self.forecast(), for: "alta", cachedAt: Self.t0)
        let clock = ContinuousClock()
        let start = clock.now

        let timeline = await rig.loader(now: Self.t0, fetchDeadline: .milliseconds(100)).loadTimeline()

        // Under the client's own 12s timeout, so the deadline is what ended the request.
        #expect(clock.now - start < .seconds(8))
        #expect(timeline.entries.first?.content.ageLabel == "Cached <1h ago")
    }

    @Test("An outage after a live load: live, then cached, then live again")
    func outageAndRecovery() async throws {
        let rig = try Rig(.respond(200, JSONEncoder().encode(try Self.forecast(snow24h: 10))))
        defer { rig.remove() }
        let live = await rig.loader(now: Self.t0).loadTimeline()
        #expect(live.entries.first?.content.ageLabel == nil)

        rig.setReply(.respond(500, Data()))
        let during = await rig.loader(now: live.refreshAfter).loadTimeline()
        #expect(during.entries.first?.content.snow24hCm == 10)
        #expect(during.entries.first?.content.ageLabel == "Cached <1h ago")

        rig.setReply(.respond(200, try JSONEncoder().encode(try Self.forecast(snow24h: 20))))
        let after = await rig.loader(now: during.refreshAfter).loadTimeline()
        #expect(after.entries.first?.content.snow24hCm == 20)
        #expect(after.entries.first?.content.ageLabel == nil)
    }

    // MARK: - Snapshot

    @Test("A snapshot uses a recent cached forecast without the network")
    func snapshotFromCache() async throws {
        let rig = try Rig(.respond(200, JSONEncoder().encode(try Self.forecast(snow24h: 99))))
        defer { rig.remove() }
        try await rig.cache.saveForecast(try Self.forecast(snow24h: 7), for: "alta", cachedAt: Self.t0)

        let entry = await rig.loader(now: Self.t0.addingTimeInterval(20 * 60)).loadSnapshot()
        #expect(entry.content.snow24hCm == 7)
        #expect(rig.requestedPaths.isEmpty)
    }

    @Test("A snapshot with an older cache fetches, and never shows sample data on failure")
    func snapshotFetches() async throws {
        let rig = try Rig(.respond(200, JSONEncoder().encode(try Self.forecast(snow24h: 99))))
        defer { rig.remove() }
        try await rig.cache.saveForecast(try Self.forecast(snow24h: 7), for: "alta", cachedAt: Self.t0)
        let entry = await rig.loader(now: Self.t0.addingTimeInterval(Self.hour)).loadSnapshot()
        #expect(entry.content.snow24hCm == 99)

        let empty = try Rig(.fail(.notConnectedToInternet))
        defer { empty.remove() }
        #expect(await empty.loader(now: Self.t0).loadSnapshot().content == .placeholder)
    }

    // MARK: - Helpers

    private static func forecast(
        snow24h: Double = 18.2,
        snow48h: Double = 28.4,
        score: Double = 9.1
    ) throws -> ForecastResponse {
        let base = try CirqueFixtures.loadAltaForecast()
        let mid = base.bands.mid
        return ForecastResponse(
            resortSlug: base.resortSlug,
            resortName: base.resortName,
            region: base.region,
            timezone: base.timezone,
            briefing: base.briefing,
            bands: ForecastBands(
                base: base.bands.base,
                mid: BandForecast(
                    band: mid.band,
                    elevationM: mid.elevationM,
                    elevationFt: mid.elevationFt,
                    snowOvernightCm: mid.snowOvernightCm,
                    snow24h: SnowRange(p10Cm: 0, p50Cm: snow24h, p90Cm: 100),
                    snow48h: SnowRange(p10Cm: 0, p50Cm: snow48h, p90Cm: 100),
                    snow7d: mid.snow7d,
                    currentTempC: mid.currentTempC,
                    currentWindKph: mid.currentWindKph,
                    avgSlr24h: mid.avgSlr24h,
                    snowQuality: mid.snowQuality,
                    powderScore: score,
                    hourly: mid.hourly,
                    daily: mid.daily
                ),
                summit: base.bands.summit
            ),
            models: base.models,
            provenance: base.provenance
        )
    }

    /// One stubbed API host and cache directory per test, so parallel tests cannot affect each other.
    private struct Rig {
        let host = "\(UUID().uuidString.lowercased()).widget.test"
        let directory: URL
        let cache: ForecastDiskCache
        let client: CirqueAPIClient

        init(_ reply: SnowWidgetStubReply) throws {
            let cachesBase = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first!
            directory = cachesBase.appendingPathComponent("cirque-widget-test-\(UUID().uuidString)", isDirectory: true)
            cache = ForecastDiskCache(directoryURL: directory)
            let config = URLSessionConfiguration.ephemeral
            config.protocolClasses = [SnowWidgetStubURLProtocol.self]
            client = CirqueAPIClient(baseURL: URL(string: "https://\(host)")!, session: URLSession(configuration: config))
            setReply(reply)
        }

        var requestedPaths: [String] { SnowWidgetStubURLProtocol.registry.paths(host: host) }

        func setReply(_ reply: SnowWidgetStubReply) {
            SnowWidgetStubURLProtocol.registry.set(reply, host: host)
        }

        func loader(
            slug: String = "alta",
            now: Date,
            fetchDeadline: Duration = .seconds(10)
        ) -> SnowWidgetTimelineLoader {
            SnowWidgetTimelineLoader(
                client: client,
                diskCache: cache,
                slug: slug,
                fetchDeadline: fetchDeadline,
                now: { now }
            )
        }

        func remove() {
            SnowWidgetStubURLProtocol.registry.remove(host: host)
            try? FileManager.default.removeItem(at: directory)
        }
    }
}

enum SnowWidgetStubReply: Sendable {
    case respond(Int, Data)
    case fail(URLError.Code)
    /// Never answers.
    case stall
}

/// Replies are keyed by host, and every test uses its own host.
private final class SnowWidgetStubRegistry: @unchecked Sendable {
    private let lock = NSLock()
    private var replies: [String: SnowWidgetStubReply] = [:]
    private var requested: [String: [String]] = [:]

    func set(_ reply: SnowWidgetStubReply, host: String) {
        lock.withLock { replies[host] = reply }
    }

    func reply(to url: URL) -> SnowWidgetStubReply? {
        let host = url.host ?? ""
        return lock.withLock {
            requested[host, default: []].append(url.path)
            return replies[host]
        }
    }

    func paths(host: String) -> [String] {
        lock.withLock { requested[host] ?? [] }
    }

    func remove(host: String) {
        lock.withLock {
            replies[host] = nil
            requested[host] = nil
        }
    }
}

private final class SnowWidgetStubURLProtocol: URLProtocol, @unchecked Sendable {
    static let registry = SnowWidgetStubRegistry()

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}

    override func startLoading() {
        guard let url = request.url, let reply = Self.registry.reply(to: url) else {
            client?.urlProtocol(self, didFailWithError: URLError(.badURL))
            return
        }
        switch reply {
        case .respond(let status, let body):
            let response = HTTPURLResponse(url: url, statusCode: status, httpVersion: nil, headerFields: nil)!
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: body)
            client?.urlProtocolDidFinishLoading(self)
        case .fail(let code):
            client?.urlProtocol(self, didFailWithError: URLError(code))
        case .stall:
            break
        }
    }
}
