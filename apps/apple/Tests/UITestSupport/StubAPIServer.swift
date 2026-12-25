import Foundation
import Network

/// A loopback HTTP server that answers the app's API requests from the JSON fixtures in the
/// UI-test bundle, so tests can cover the live path without the network.
final class StubAPIServer: Sendable {
    enum StubError: Error, CustomStringConvertible {
        case missingFixture(String)
        case malformedFixture(String)
        case listenerFailed(String)

        var description: String {
            switch self {
            case .missingFixture(let name): "\(name).json is not in the UI-test bundle"
            case .malformedFixture(let name): "\(name).json does not have the expected shape"
            case .listenerFailed(let reason): "Stub API server could not listen on loopback: \(reason)"
            }
        }
    }

    let baseURL: URL
    private let listener: StubListener

    /// Listens on a free port on 127.0.0.1 and is ready to accept requests on return.
    init() throws {
        listener = try StubListener(routes: StubRoutes(bundle: Bundle(for: StubAPIServer.self)))
        let port = try listener.start()
        guard let url = URL(string: "http://127.0.0.1:\(port)") else {
            throw StubError.listenerFailed("invalid port \(port)")
        }
        baseURL = url
    }

    deinit {
        listener.stop()
    }

    /// "METHOD target" for every request so far, for failure messages.
    var receivedRequests: [String] {
        listener.receivedRequests
    }

    func stop() {
        listener.stop()
    }
}

// MARK: - Routes

private struct StubResponse: Sendable {
    let status: String
    let body: Data

    static func ok(_ body: Data) -> StubResponse {
        StubResponse(status: "200 OK", body: body)
    }

    static func error(_ status: String) -> StubResponse {
        StubResponse(status: status, body: Data(#"{"error":"\#(status)"}"#.utf8))
    }

    var serialized: Data {
        let head = [
            "HTTP/1.1 \(status)",
            "Content-Type: application/json; charset=utf-8",
            "Content-Length: \(body.count)",
            "Cache-Control: no-store",
            "Connection: close"
        ].joined(separator: "\r\n") + "\r\n\r\n"
        return Data(head.utf8) + body
    }
}

private struct StubRoutes: Sendable {
    private static let altaForecastPath = "/v1/resorts/alta/forecast"

    private let bodies: [String: Data]

    init(bundle: Bundle) throws {
        func fixture(_ name: String) throws -> Data {
            guard let url = bundle.url(forResource: name, withExtension: "json") else {
                throw StubAPIServer.StubError.missingFixture(name)
            }
            return try Data(contentsOf: url)
        }

        let dashboard = try fixture("dashboard")
        guard let object = try JSONSerialization.jsonObject(with: dashboard) as? [String: Any],
              let leaders = object["leaders"] as? [[String: Any]] else {
            throw StubAPIServer.StubError.malformedFixture("dashboard")
        }

        let forecast = try fixture("forecast-alta")
        guard Self.stampingGeneratedAt(forecast, with: Date()) != nil else {
            throw StubAPIServer.StubError.malformedFixture("forecast-alta")
        }

        bodies = [
            "/v1/resorts": try fixture("resorts"),
            Self.altaForecastPath: forecast,
            "/v1/dashboard": dashboard,
            // Dashboard leaders and compare rows are the same contract type.
            "/v1/compare": try JSONSerialization.data(withJSONObject: leaders),
            "/v1/accuracy": try fixture("accuracy-scorecard"),
            "/v1/accuracy/live-summary": try fixture("live-verification-summary"),
            "/v1/travel/corridors/little-cottonwood-canyon": try fixture("travel-corridor-lcc"),
            "/v1/travel/corridors/donner-pass-i80": try fixture("travel-corridor-donner")
        ]
    }

    func response(method: String, target: String) -> StubResponse {
        guard method == "GET" else { return .error("405 Method Not Allowed") }
        guard let path = URLComponents(string: target)?.path, let body = bodies[path] else {
            return .error("404 Not Found")
        }
        guard path == Self.altaForecastPath else { return .ok(body) }
        guard let fresh = Self.stampingGeneratedAt(body, with: Date()) else {
            return .error("500 Internal Server Error")
        }
        return .ok(fresh)
    }

    private static func stampingGeneratedAt(_ forecast: Data, with date: Date) -> Data? {
        guard var object = try? JSONSerialization.jsonObject(with: forecast) as? [String: Any],
              var provenance = object["provenance"] as? [String: Any] else {
            return nil
        }
        provenance["generatedAt"] = date.formatted(.iso8601)
        object["provenance"] = provenance
        return try? JSONSerialization.data(withJSONObject: object)
    }
}

// MARK: - Transport

/// Unchecked because every mutable property is only touched on `queue`.
private final class StubListener: @unchecked Sendable {
    private let queue = DispatchQueue(label: "cirque.stub-api-server")
    private let listener: NWListener
    private let routes: StubRoutes
    private var exchanges: [ObjectIdentifier: StubExchange] = [:]
    private var requests: [String] = []
    private var isStopped = false

    init(routes: StubRoutes) throws {
        self.routes = routes
        let parameters = NWParameters.tcp
        parameters.requiredLocalEndpoint = .hostPort(host: .ipv4(.loopback), port: .any)
        listener = try NWListener(using: parameters)
    }

    var receivedRequests: [String] {
        queue.sync { requests }
    }

    func start() throws -> UInt16 {
        let settled = DispatchSemaphore(value: 0)
        listener.stateUpdateHandler = { state in
            switch state {
            case .ready, .failed, .cancelled: settled.signal()
            default: break
            }
        }
        listener.newConnectionHandler = { [weak self] connection in
            guard let self else {
                connection.cancel()
                return
            }
            self.accept(connection)
        }
        listener.start(queue: queue)

        let outcome = settled.wait(timeout: .now() + 10)
        guard outcome == .success, case .ready = listener.state,
              let port = listener.port?.rawValue, port != 0 else {
            let state = listener.state
            stop()
            throw StubAPIServer.StubError.listenerFailed("listener state \(state)")
        }
        return port
    }

    func stop() {
        queue.sync {
            guard !isStopped else { return }
            isStopped = true
            listener.newConnectionHandler = nil
            listener.cancel()
            let open = exchanges.values
            exchanges = [:]
            open.forEach { $0.cancel() }
        }
    }

    private func accept(_ connection: NWConnection) {
        guard !isStopped else {
            connection.cancel()
            return
        }
        let exchange = StubExchange(
            connection: connection,
            respond: { [weak self] method, target in
                guard let self else { return .error("503 Service Unavailable") }
                self.requests.append("\(method) \(target)")
                return self.routes.response(method: method, target: target)
            },
            onFinish: { [weak self] id in
                self?.exchanges[id] = nil
            }
        )
        exchanges[ObjectIdentifier(exchange)] = exchange
        exchange.start(on: queue)
    }
}

/// One connection: reads one request, writes one response, closes.
/// Unchecked because everything after `init` runs on the listener's queue.
private final class StubExchange: @unchecked Sendable {
    private static let maximumHeaderBytes = 64 * 1024
    private static let headerTerminator = Data("\r\n\r\n".utf8)

    private let connection: NWConnection
    private let respond: @Sendable (_ method: String, _ target: String) -> StubResponse
    private let onFinish: @Sendable (ObjectIdentifier) -> Void
    private var received = Data()

    init(
        connection: NWConnection,
        respond: @escaping @Sendable (_ method: String, _ target: String) -> StubResponse,
        onFinish: @escaping @Sendable (ObjectIdentifier) -> Void
    ) {
        self.connection = connection
        self.respond = respond
        self.onFinish = onFinish
    }

    func start(on queue: DispatchQueue) {
        connection.stateUpdateHandler = { [weak self] state in
            if case .failed = state { self?.finish() }
        }
        connection.start(queue: queue)
        receiveMore()
    }

    func cancel() {
        connection.stateUpdateHandler = nil
        connection.cancel()
    }

    private func receiveMore() {
        connection.receive(minimumIncompleteLength: 1, maximumLength: 16 * 1024) { [weak self] data, _, isComplete, error in
            guard let self else { return }
            if let data { self.received.append(data) }

            if let end = self.received.range(of: Self.headerTerminator) {
                self.send(self.response(toHeader: self.received[..<end.lowerBound]))
            } else if self.received.count > Self.maximumHeaderBytes {
                self.send(.error("431 Request Header Fields Too Large"))
            } else if isComplete || error != nil {
                self.finish()
            } else {
                self.receiveMore()
            }
        }
    }

    private func response(toHeader header: Data) -> StubResponse {
        let requestLine = String(decoding: header, as: UTF8.self)
            .components(separatedBy: "\r\n")[0]
            .split(separator: " ")
        guard requestLine.count == 3 else { return .error("400 Bad Request") }
        return respond(String(requestLine[0]), String(requestLine[1]))
    }

    private func send(_ response: StubResponse) {
        connection.send(
            content: response.serialized,
            contentContext: .finalMessage,
            isComplete: true,
            completion: .contentProcessed { [weak self] _ in self?.finish() }
        )
    }

    private func finish() {
        cancel()
        onFinish(ObjectIdentifier(self))
    }
}
