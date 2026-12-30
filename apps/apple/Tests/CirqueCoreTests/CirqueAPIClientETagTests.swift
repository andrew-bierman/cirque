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

    @Test("Coalesces identical in-flight GET requests into a single network call")
    func coalescesConcurrentIdenticalRequests() async throws {
        let host = "coalesce-\(UUID().uuidString.lowercased()).cirque.test"
        let alertsBody = Data(
            """
            {"resortSlug":"alta","resortName":"Alta","updatedAt":"2026-12-29T14:00:00Z","status":"current","alerts":[]}
            """.utf8
        )
        let state = ETagTestState()

        ETagStubURLProtocol.register(host: host) { request in
            _ = state.record(ifNoneMatch: request.value(forHTTPHeaderField: "If-None-Match"))
            Thread.sleep(forTimeInterval: 0.12)
            let resp = HTTPURLResponse(
                url: request.url!,
                statusCode: 200,
                httpVersion: "HTTP/1.1",
                headerFields: ["Content-Type": "application/json", "ETag": "\"coal-1\""]
            )!
            return (resp, alertsBody)
        }
        defer { ETagStubURLProtocol.unregister(host: host) }

        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [ETagStubURLProtocol.self]
        let client = CirqueAPIClient(
            baseURL: URL(string: "https://\(host)")!,
            session: URLSession(configuration: config)
        )

        async let a = client.fetchAlerts(slug: "alta")
        async let b = client.fetchAlerts(slug: "alta")
        async let c = client.fetchAlerts(slug: "alta")
        let results = try await [a, b, c]

        #expect(results.count == 3)
        #expect(results.allSatisfy { $0.updatedAt == "2026-12-29T14:00:00Z" })
        #expect(state.snapshotIfNoneMatch().count == 1)
    }

    @Test("Cancelling one coalesced waiter keeps the shared request alive for remaining waiters")
    func cancellingOneWaiterDoesNotCancelPeer() async throws {
        let host = "coalesce-cancel-\(UUID().uuidString.lowercased()).cirque.test"
        let alertsBody = Data(
            """
            {"resortSlug":"alta","resortName":"Alta","updatedAt":"2026-12-29T15:00:00Z","status":"current","alerts":[]}
            """.utf8
        )
        let state = ETagTestState()

        ETagStubURLProtocol.register(host: host) { request in
            _ = state.record(ifNoneMatch: request.value(forHTTPHeaderField: "If-None-Match"))
            Thread.sleep(forTimeInterval: 0.30)
            let resp = HTTPURLResponse(
                url: request.url!,
                statusCode: 200,
                httpVersion: "HTTP/1.1",
                headerFields: ["Content-Type": "application/json"]
            )!
            return (resp, alertsBody)
        }
        defer { ETagStubURLProtocol.unregister(host: host) }

        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [ETagStubURLProtocol.self]
        let client = CirqueAPIClient(
            baseURL: URL(string: "https://\(host)")!,
            session: URLSession(configuration: config)
        )

        let survivingTask = Task { try await client.fetchAlerts(slug: "alta") }
        let cancelledTask = Task { try await client.fetchAlerts(slug: "alta") }

        for _ in 0..<50 where state.snapshotIfNoneMatch().isEmpty {
            try await Task.sleep(for: .milliseconds(10))
        }
        try await Task.sleep(for: .milliseconds(60))
        cancelledTask.cancel()

        do {
            _ = try await cancelledTask.value
            Issue.record("Expected cancelled waiter to throw CancellationError")
        } catch is CancellationError {
            // Expected
        }

        let survived = try await survivingTask.value
        #expect(survived.updatedAt == "2026-12-29T15:00:00Z")
        #expect(state.snapshotIfNoneMatch().count == 1)
    }

    @Test("Bypassing coalescing issues a fresh request instead of inheriting an in-flight failure")
    func bypassingCoalescingSkipsInFlightFailure() async throws {
        let host = "coalesce-bypass-\(UUID().uuidString.lowercased()).cirque.test"
        let alertsBody = Data(
            """
            {"resortSlug":"alta","resortName":"Alta","updatedAt":"2026-12-29T16:00:00Z","status":"current","alerts":[]}
            """.utf8
        )
        let state = ETagTestState()

        ETagStubURLProtocol.register(host: host) { request in
            let attempt = state.record(ifNoneMatch: request.value(forHTTPHeaderField: "If-None-Match"))
            if attempt == 1 {
                Thread.sleep(forTimeInterval: 0.25)
                let resp = HTTPURLResponse(
                    url: request.url!,
                    statusCode: 503,
                    httpVersion: "HTTP/1.1",
                    headerFields: ["Content-Type": "text/plain"]
                )!
                return (resp, Data())
            }
            let resp = HTTPURLResponse(
                url: request.url!,
                statusCode: 200,
                httpVersion: "HTTP/1.1",
                headerFields: ["Content-Type": "application/json"]
            )!
            return (resp, alertsBody)
        }
        defer { ETagStubURLProtocol.unregister(host: host) }

        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [ETagStubURLProtocol.self]
        let client = CirqueAPIClient(
            baseURL: URL(string: "https://\(host)")!,
            session: URLSession(configuration: config)
        )

        let slowFailure = Task { try await client.fetchAlerts(slug: "alta") }
        for _ in 0..<50 where state.snapshotIfNoneMatch().isEmpty {
            try await Task.sleep(for: .milliseconds(10))
        }

        let fresh = try await client.fetchAlerts(slug: "alta", coalesce: false)
        #expect(fresh.updatedAt == "2026-12-29T16:00:00Z")

        do {
            _ = try await slowFailure.value
            Issue.record("Expected slow in-flight request to fail with HTTP 503")
        } catch let error as CirqueAPIError {
            if case .httpStatus(let code, _) = error {
                #expect(code == 503)
            } else {
                Issue.record("Expected HTTP 503 error, got \(error)")
            }
        }

        #expect(state.snapshotIfNoneMatch().count == 2)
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
