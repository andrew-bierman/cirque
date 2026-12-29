import CirqueCore
import Foundation
import Testing

@Suite("CirqueAPIClient conditional ETag caching")
struct CirqueAPIClientETagTests {
    @Test("Reuses cached payload and headers on 304 Not Modified and refreshes on new ETag")
    func reusesPayloadOn304AndUpdatesOnNewETag() async throws {
        let host = "etag-\(UUID().uuidString.lowercased()).cirque.test"
        let alertsV1 = Data(
            """
            {"resortSlug":"alta","resortName":"Alta","updatedAt":"2026-12-29T12:00:00Z","status":"current","alerts":[]}
            """.utf8
        )
        let alertsV2 = Data(
            """
            {"resortSlug":"alta","resortName":"Alta","updatedAt":"2026-12-29T13:00:00Z","status":"current","alerts":[]}
            """.utf8
        )

        let state = ETagTestState()
        ETagStubURLProtocol.register(host: host) { request in
            let callCount = state.record(ifNoneMatch: request.value(forHTTPHeaderField: "If-None-Match"))
            let url = request.url!
            switch callCount {
            case 1:
                let resp = HTTPURLResponse(
                    url: url,
                    statusCode: 200,
                    httpVersion: "HTTP/1.1",
                    headerFields: ["Content-Type": "application/json", "ETag": "\"v1\""]
                )!
                return (resp, alertsV1)
            case 2:
                let resp = HTTPURLResponse(
                    url: url,
                    statusCode: 304,
                    httpVersion: "HTTP/1.1",
                    headerFields: ["ETag": "\"v1\""]
                )!
                return (resp, Data())
            case 3:
                let resp = HTTPURLResponse(
                    url: url,
                    statusCode: 200,
                    httpVersion: "HTTP/1.1",
                    headerFields: ["Content-Type": "application/json", "ETag": "\"v2\""]
                )!
                return (resp, alertsV2)
            default:
                let resp = HTTPURLResponse(
                    url: url,
                    statusCode: 200,
                    httpVersion: "HTTP/1.1",
                    headerFields: ["Content-Type": "application/json"]
                )!
                return (resp, alertsV2)
            }
        }
        defer { ETagStubURLProtocol.unregister(host: host) }

        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [ETagStubURLProtocol.self]
        let client = CirqueAPIClient(
            baseURL: URL(string: "https://\(host)")!,
            session: URLSession(configuration: config)
        )

        let first = try await client.fetchAlerts(slug: "alta")
        #expect(first.updatedAt == "2026-12-29T12:00:00Z")

        let second = try await client.fetchAlerts(slug: "alta")
        #expect(second.updatedAt == "2026-12-29T12:00:00Z")

        let third = try await client.fetchAlerts(slug: "alta")
        #expect(third.updatedAt == "2026-12-29T13:00:00Z")

        let fourth = try await client.fetchAlerts(slug: "alta")
        #expect(fourth.updatedAt == "2026-12-29T13:00:00Z")

        // Fifth call should NOT send If-None-Match because call 4 omitted ETag.
        _ = try await client.fetchAlerts(slug: "alta")

        #expect(state.snapshotIfNoneMatch() == [nil, "\"v1\"", "\"v1\"", "\"v2\"", nil])
    }

    @Test("Preserves X-Cirque-Unavailable-Slugs header across 304 Not Modified on /v1/compare")
    func preservesCompareUnavailableSlugsOn304() async throws {
        let host = "etag-compare-\(UUID().uuidString.lowercased()).cirque.test"
        let emptyCompare = Data("{\"items\":[]}".utf8)
        let state = ETagTestState()

        ETagStubURLProtocol.register(host: host) { request in
            let callCount = state.record(ifNoneMatch: request.value(forHTTPHeaderField: "If-None-Match"))
            let url = request.url!
            if callCount == 1 {
                let resp = HTTPURLResponse(
                    url: url,
                    statusCode: 200,
                    httpVersion: "HTTP/1.1",
                    headerFields: [
                        "Content-Type": "application/json",
                        "ETag": "\"cmp-1\"",
                        "X-Cirque-Unavailable-Slugs": "chamonix,niseko"
                    ]
                )!
                return (resp, emptyCompare)
            }
            let resp = HTTPURLResponse(
                url: url,
                statusCode: 304,
                httpVersion: "HTTP/1.1",
                headerFields: ["ETag": "\"cmp-1\""]
            )!
            return (resp, Data())
        }
        defer { ETagStubURLProtocol.unregister(host: host) }

        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [ETagStubURLProtocol.self]
        let client = CirqueAPIClient(
            baseURL: URL(string: "https://\(host)")!,
            session: URLSession(configuration: config)
        )

        let first = try await client.fetchCompareAnswer()
        let second = try await client.fetchCompareAnswer()
        #expect(first.unavailableSlugs == ["chamonix", "niseko"])
        #expect(second.unavailableSlugs == ["chamonix", "niseko"])
    }
}

private final class ETagTestState: @unchecked Sendable {
    private let lock = NSLock()
    private var seenIfNoneMatch: [String?] = []

    func record(ifNoneMatch: String?) -> Int {
        lock.withLock {
            seenIfNoneMatch.append(ifNoneMatch)
            return seenIfNoneMatch.count
        }
    }

    func snapshotIfNoneMatch() -> [String?] {
        lock.withLock { seenIfNoneMatch }
    }
}

private final class ETagStubURLProtocol: URLProtocol, @unchecked Sendable {
    typealias Handler = @Sendable (URLRequest) -> (HTTPURLResponse, Data)

    private static let lock = NSLock()
    nonisolated(unsafe) private static var handlers: [String: Handler] = [:]

    static func register(host: String, handler: @escaping Handler) {
        lock.withLock { handlers[host] = handler }
    }

    static func unregister(host: String) {
        lock.withLock { handlers[host] = nil }
    }

    override class func canInit(with request: URLRequest) -> Bool {
        guard let host = request.url?.host() else { return false }
        return lock.withLock { handlers[host] != nil }
    }

    override class func canonicalRequest(for request: URLRequest) -> URLRequest {
        request
    }

    override func startLoading() {
        guard let host = request.url?.host(),
              let handler = Self.lock.withLock({ Self.handlers[host] }) else {
            client?.urlProtocol(self, didFailWithError: URLError(.cannotFindHost))
            return
        }
        let (response, data) = handler(request)
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        if !data.isEmpty {
            client?.urlProtocol(self, didLoad: data)
        }
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}
}
