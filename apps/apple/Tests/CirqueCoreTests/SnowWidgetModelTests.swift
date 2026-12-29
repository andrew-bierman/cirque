import CirqueCore
import Foundation
import Testing

@Suite("Snow widget model & loader")
struct SnowWidgetModelTests {
    private let now = Date(timeIntervalSince1970: 1_765_400_400)
    private let hour: TimeInterval = 3600

    // MARK: Helpers

    /// Each test stubs its own host, so parallel tests never see each other's responses.
    private struct Fixture {
        let client: CirqueAPIClient
        let cache: ForecastDiskCache
        let loader: SnowWidgetLoader
        let host: String
        private let directory: URL

        init(_ respond: @escaping WidgetStubURLProtocol.Handler) {
            host = "\(UUID().uuidString.lowercased()).test"
            WidgetStubURLProtocol.register(host: host, handler: respond)
            let configuration = URLSessionConfiguration.ephemeral
            configuration.protocolClasses = [WidgetStubURLProtocol.self]
            client = CirqueAPIClient(
                baseURL: URL(string: "https://\(host)")!,
                session: URLSession(configuration: configuration)
            )
            directory = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first!
                .appendingPathComponent("cirque-widget-test-\(host)", isDirectory: true)
            cache = ForecastDiskCache(directoryURL: directory)
            loader = SnowWidgetLoader(client: client, cache: cache)
        }

        func remove() {
            WidgetStubURLProtocol.unregister(host: host)
            try? FileManager.default.removeItem(at: directory)
        }
    }

    private func forecast(
        slug: String = "alta",
        name: String = "Alta Ski Area",
        generatedAt: Date,
        status: CacheStatus = .live,
        headline: String? = nil
    ) throws -> ForecastResponse {
        let base = try CirqueFixtures.loadAltaForecast()
        return ForecastResponse(
            resortSlug: slug,
            resortName: name,
            region: base.region,
            timezone: base.timezone,
            briefing: StormBriefing(
                headline: headline ?? base.briefing.headline,
                powderDayAlert: base.briefing.powderDayAlert,
                bestWindow: base.briefing.bestWindow,
                snowQualityNote: base.briefing.snowQualityNote,
                windHoldRisk: base.briefing.windHoldRisk,
                modelAgreementPct: base.briefing.modelAgreementPct
            ),
            bands: base.bands,
            models: base.models,
            provenance: Provenance(
                generatedAt: generatedAt.formatted(.iso8601),
                engineVersion: base.provenance.engineVersion,
                mlModelVersion: base.provenance.mlModelVersion,
                modelsUsed: base.provenance.modelsUsed,
                dataSources: base.provenance.dataSources,
                cacheStatus: status
            )
        )
    }

    private func request(
        slug: String = "alta",
        name: String = "Alta Ski Area",
        band: ElevationBandKey = .mid,
        unitSystem: UnitSystem = .metric
    ) -> SnowWidgetRequest {
        SnowWidgetRequest(
            resort: SnowWidgetResort(slug: slug, name: name, region: "Utah"),
            band: band,
            unitSystem: unitSystem
        )
    }

    private static let offline: WidgetStubURLProtocol.Handler = { _ in
        throw URLError(.notConnectedToInternet)
    }

    // MARK: Loader

    @Test("A live forecast is shown without an age and saved for later")
    func live() async throws {
        let live = try forecast(generatedAt: now)
        let body = try JSONEncoder().encode(live)
        let fixture = Fixture { request in
            #expect(request.url?.path == "/v1/resorts/alta/forecast")
            return (200, body)
        }
        defer { fixture.remove() }

        let model = await fixture.loader.load(request(), now: now)

        #expect(model.source == .live)
        #expect(model.resort.slug == "alta")
        #expect(model.ageText(at: now) == nil)
        let saved = await fixture.cache.loadForecast(for: "alta")
        #expect(saved?.forecast == live)
        #expect(saved?.cachedAt == now)
    }

    @Test("A failed fetch shows the same resort's cached forecast with its age")
    func cachedFallback() async throws {
        let fixture = Fixture(Self.offline)
        defer { fixture.remove() }
        let generated = now.addingTimeInterval(-2.5 * hour)
        try await fixture.cache.saveForecast(
            forecast(generatedAt: generated),
            for: "alta",
            cachedAt: now.addingTimeInterval(-hour)
        )

        let model = await fixture.loader.load(request(), now: now)

        #expect(model.source == .cached)
        #expect(model.updatedAt == generated)
        #expect(model.ageText(at: now) == "2h ago")
        #expect(model.accessibilityLabel(at: now).contains("Updated 2 hours ago"))
    }

    @Test("With no cache the configured resort is shown without any numbers")
    func noCache() async {
        let fixture = Fixture { _ in (503, Data()) }
        defer { fixture.remove() }

        let model = await fixture.loader.load(request(slug: "niseko", name: "Niseko"), now: now)

        #expect(model.source == .unavailable)
        #expect(model.resort.name == "Niseko")
        #expect(model.report == nil)
        #expect(model.snow24hText() == "–")
        #expect(model.accessibilityLabel(at: now) == "Niseko, Mid. Forecast unavailable.")
    }

    @Test("Another resort's forecast is neither shown nor cached, live or from disk")
    func mismatchedSlug() async throws {
        let body = try JSONEncoder().encode(forecast(generatedAt: now))
        let fixture = Fixture { _ in (200, body) }
        defer { fixture.remove() }
        let niseko = request(slug: "niseko", name: "Niseko")

        #expect(await fixture.loader.load(niseko, now: now) == .unavailable(niseko))
        #expect(await fixture.cache.loadForecast(for: "niseko") == nil)

        try await fixture.cache.saveForecast(forecast(generatedAt: now), for: "niseko", cachedAt: now)
        #expect(await fixture.loader.load(niseko, now: now) == .unavailable(niseko))
    }

    @Test("The API's synthetic outage forecast never replaces a real cached one")
    func syntheticFallback() async throws {
        let body = try JSONEncoder().encode(forecast(generatedAt: now, status: .fallback))
        let fixture = Fixture { _ in (200, body) }
        defer { fixture.remove() }

        #expect(await fixture.loader.load(request(), now: now).source == .unavailable)

        let real = try forecast(generatedAt: now.addingTimeInterval(-hour))
        try await fixture.cache.saveForecast(real, for: "alta", cachedAt: now.addingTimeInterval(-hour))
        #expect(await fixture.loader.load(request(), now: now).source == .cached)
        #expect(await fixture.cache.loadForecast(for: "alta")?.forecast == real)
    }

    @Test("A cached forecast is dropped once its 24h window has passed", arguments: [(23.9, true), (24.0, false)])
    func expiry(ageHours: Double, isShown: Bool) async throws {
        let fixture = Fixture(Self.offline)
        defer { fixture.remove() }
        let generated = now.addingTimeInterval(-ageHours * hour)
        try await fixture.cache.saveForecast(forecast(generatedAt: generated), for: "alta", cachedAt: generated)

        let model = await fixture.loader.load(request(), now: now)
        #expect(model.source == (isShown ? .cached : .unavailable))
    }

    // MARK: Timeline

    @Test("Timeline entries keep the age right and end by expiring when refreshes stop")
    func timelineAges() async throws {
        let body = try JSONEncoder().encode(forecast(generatedAt: now.addingTimeInterval(-0.5 * hour)))
        let fixture = Fixture { _ in (200, body) }
        defer { fixture.remove() }
        let model = await fixture.loader.load(request(), now: now)

        let dates = model.timelineDates(from: now)
        #expect(dates.first == now)
        #expect(dates == dates.sorted())
        #expect(dates.count == 25)
        #expect(model.ageText(at: dates[2]) == nil)
        #expect(model.ageText(at: dates[3]) == "3h ago")
        #expect(model.resolved(at: dates[23]).source == .live)
        #expect(model.resolved(at: dates[24]).source == .unavailable)
    }

    @Test("Unavailable content needs only one entry")
    func unavailableTimeline() {
        #expect(SnowWidgetModel.unavailable(request()).timelineDates(from: now) == [now])
    }

    @Test("Refresh is every 30 minutes, sooner when the last fetch failed")
    func refreshPolicy() {
        func minutes(_ source: SnowWidgetModel.Source) -> Double {
            SnowWidgetRefreshPolicy.nextRefresh(after: now, source: source).timeIntervalSince(now) / 60
        }
        #expect(minutes(.live) == 30)
        #expect(minutes(.cached) == 15)
        #expect(minutes(.unavailable) == 15)
    }

    // MARK: Content

    @Test("Each band shows its own numbers", arguments: ElevationBandKey.allCases)
    func bandSelection(band: ElevationBandKey) async throws {
        let live = try forecast(generatedAt: now)
        let body = try JSONEncoder().encode(live)
        let fixture = Fixture { _ in (200, body) }
        defer { fixture.remove() }

        let model = await fixture.loader.load(request(band: band), now: now)

        #expect(model.band == band)
        #expect(model.report?.snow24h == live.bands[band].snow24h)
        #expect(model.report?.snow48h == live.bands[band].snow48h)
        #expect(model.report?.powderScore == live.bands[band].powderScore)
        // The API headline describes mid mountain only.
        #expect((model.report?.headline == live.briefing.headline) == (band == .mid))
    }

    @Test("Headline amounts follow the configured units", arguments: [
        ("18 cm of dry powder targeting Collins Mid.", "7.1\" of dry powder targeting Collins Mid."),
        ("10–20 cm by Friday", "4–8\" by Friday"),
        ("Dry at 2,600 m with no snow", "Dry at 8,530 ft with no snow"),
        ("Leads with 51 cm 7d above 2000–2500 m.", "Leads with 20.1\" 7d above 6,562 ft–8,202 ft."),
        ("Drying by 5 mm at 9 am", "Drying by 5 mm at 9 am")
    ])
    func headlineUnits(metric: String, imperial: String) async throws {
        let body = try JSONEncoder().encode(forecast(generatedAt: now, headline: metric))
        let fixture = Fixture { _ in (200, body) }
        defer { fixture.remove() }

        let inMetric = await fixture.loader.load(request(unitSystem: .metric), now: now)
        let inImperial = await fixture.loader.load(request(unitSystem: .imperial), now: now)
        #expect(inMetric.report?.headline == metric)
        #expect(inImperial.report?.headline == imperial)
    }

    @Test("Automatic units follow the locale and explicit units override it")
    func units() {
        #expect(SnowWidgetUnits.automatic.resolved(for: Locale(identifier: "en_US")) == .imperial)
        #expect(SnowWidgetUnits.automatic.resolved(for: Locale(identifier: "fr_FR")) == .metric)
        #expect(SnowWidgetUnits.automatic.resolved(for: Locale(identifier: "en_GB")) == .metric)
        #expect(SnowWidgetUnits.imperial.resolved(for: Locale(identifier: "fr_FR")) == .imperial)
        #expect(SnowWidgetUnits.metric.resolved(for: Locale(identifier: "en_US")) == .metric)
    }

    @Test("Gallery sample is labelled as sample data and carries extended 7d and conditions fields")
    func sample() {
        let metric = SnowWidgetModel.sample(band: .mid, unitSystem: .metric)
        #expect(metric.source == .sample)
        #expect(metric.resort.slug == "alta")
        #expect(metric.accessibilityLabel(at: now).contains("Sample data"))
        #expect(metric.report != nil)
        #expect(metric.snow7dText(decimals: 0).hasSuffix(" cm"))
        // The macro reads an inline `?.` argument as chaining on the String result.
        let snow24h = metric.report?.snow24h
        #expect(metric.snowRangeText(snow24h).hasSuffix(" cm"))
        #expect(metric.tempText().hasSuffix("°C"))
        #expect(metric.windText().hasSuffix(" km/h"))
        #expect(metric.bestWindowText != nil)

        let imperial = SnowWidgetModel.sample(band: .summit, unitSystem: .imperial)
        #expect(imperial.snow7dText(decimals: 0).hasSuffix("\""))
        #expect(imperial.tempText().hasSuffix("°F"))
        #expect(imperial.windText().hasSuffix(" mph"))

        let unavailable = SnowWidgetModel.unavailable(request())
        #expect(unavailable.snow7dText() == "–")
        #expect(unavailable.tempText() == "–")
        #expect(unavailable.windText() == "–")
        #expect(unavailable.windHoldWarning == nil)
        #expect(unavailable.bestWindowText == nil)
    }

    // MARK: Catalog

    @Test("The picker uses the live catalog and falls back to the bundled one")
    func catalog() async throws {
        let one = try JSONEncoder().encode(Array(CirqueFixtures.loadResorts().prefix(1)))
        let online = Fixture { _ in (200, one) }
        let offline = Fixture(Self.offline)
        defer {
            online.remove()
            offline.remove()
        }

        #expect(await SnowWidgetCatalog(client: online.client).resorts().count == 1)
        let bundled = await SnowWidgetCatalog(client: offline.client).resorts()
        #expect(bundled == SnowWidgetCatalog.bundled())
        #expect(bundled.contains(.fallback))
    }

    @Test("Search ignores case and accents and also matches regions")
    func catalogSearch() async throws {
        let offline = Fixture(Self.offline)
        defer { offline.remove() }
        let catalog = SnowWidgetCatalog(client: offline.client)

        #expect(await catalog.resorts(matching: " NISEKO ").map(\.slug) == ["niseko"])
        #expect(await catalog.resorts(matching: "áre").map(\.slug).contains("are-sweden"))
        #expect(await catalog.resorts(matching: "utah").map(\.slug).contains("alta"))
        #expect(await catalog.resorts(matching: "zzzz").isEmpty)
    }

    @Test("A configured resort missing from every catalog keeps its identity")
    func unlistedSlug() async {
        let offline = Fixture(Self.offline)
        defer { offline.remove() }

        let resolved = await SnowWidgetCatalog(client: offline.client).resorts(for: ["new-peak", "alta"])
        #expect(resolved.map(\.slug) == ["new-peak", "alta"])
        #expect(resolved.first?.name == "New Peak")
    }
}

private final class WidgetStubURLProtocol: URLProtocol, @unchecked Sendable {
    typealias Handler = @Sendable (URLRequest) throws -> (status: Int, body: Data)

    private static let lock = NSLock()
    nonisolated(unsafe) private static var handlers: [String: Handler] = [:]

    static func register(host: String, handler: @escaping Handler) {
        lock.withLock { handlers[host] = handler }
    }

    static func unregister(host: String) {
        lock.withLock { handlers[host] = nil }
    }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        do {
            guard let url = request.url, let host = url.host(),
                  let handler = Self.lock.withLock({ Self.handlers[host] }) else {
                throw URLError(.cannotFindHost)
            }
            let (status, body) = try handler(request)
            let response = HTTPURLResponse(url: url, statusCode: status, httpVersion: nil, headerFields: nil)!
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: body)
            client?.urlProtocolDidFinishLoading(self)
        } catch {
            client?.urlProtocol(self, didFailWithError: error)
        }
    }

    override func stopLoading() {}
}
