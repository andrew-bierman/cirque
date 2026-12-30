import Foundation

public enum CirqueAPIError: Error, Sendable, LocalizedError {
    case invalidURL(String)
    case httpStatus(Int, String)
    case invalidResponse
    /// The API answered, but it has no real data to give. The text says why.
    case unavailable(String)

    public var errorDescription: String? {
        switch self {
        case .invalidURL(let path):
            "Invalid Cirque API URL for path: \(path)"
        case .httpStatus(let code, let body):
            "Cirque API returned HTTP \(code)\(body.isEmpty ? "" : ": \(body)")"
        case .invalidResponse:
            "Unexpected non-HTTP response from Cirque API"
        case .unavailable(let message):
            message
        }
    }
}

/// Ranked rows, and the resorts missing from them because they have no current forecast.
public struct CompareAnswer: Codable, Sendable, Equatable {
    public let items: [CompareResortItem]
    public let unavailableSlugs: [String]
}

public actor CirqueAPIClient {
    public static var defaultBaseURL: URL {
        if let env = ProcessInfo.processInfo.environment["CIRQUE_API_URL"],
           let url = URL(string: env) {
            return url
        }
        return URL(string: "https://api.cirque.ski")!
    }

    public let baseURL: URL
    private let session: URLSession
    private let decoder: JSONDecoder
    private static let maxETagCacheEntries = 128

    private struct CachedConditionalResponse {
        let etag: String
        let data: Data
        let response: HTTPURLResponse
        var lastUsedOrder: UInt64
    }

    private struct InFlightRequest {
        let id: UUID
        let task: Task<Void, Never>
        var waiters: [UUID: AsyncThrowingStream<(Data, HTTPURLResponse), Error>.Continuation]
    }

    private var etagCache: [URL: CachedConditionalResponse] = [:]
    private var etagCacheOrder: UInt64 = 0
    private var inFlightRequests: [URL: InFlightRequest] = [:]

    public init(baseURL: URL = CirqueAPIClient.defaultBaseURL, session: URLSession = .shared) {
        self.baseURL = baseURL
        self.session = session
        self.decoder = JSONDecoder()
    }

    public func fetchResorts() async throws -> [Resort] {
        let data = try await getData(path: "v1/resorts")
        if let direct = try? decoder.decode([Resort].self, from: data) {
            return direct
        }
        struct Envelope: Decodable {
            let resorts: [Resort]
        }
        return try decoder.decode(Envelope.self, from: data).resorts
    }

    public func fetchForecast(slug: String, coalesce: Bool = true) async throws -> ForecastResponse {
        let safeSlug = try Self.pathSegment(slug)
        return try realForecast(from: try await getData(path: "v1/resorts/\(safeSlug)/forecast", coalesce: coalesce))
    }

    public func fetchObservations(slug: String, coalesce: Bool = true) async throws -> ObservationsResponse {
        let safeSlug = try Self.pathSegment(slug)
        let data = try await getData(path: "v1/resorts/\(safeSlug)/observations", coalesce: coalesce)
        return try decoder.decode(ObservationsResponse.self, from: data)
    }

    public func fetchCompare() async throws -> [CompareResortItem] {
        try await fetchCompareAnswer().items
    }

    public func fetchCompareAnswer() async throws -> CompareAnswer {
        let (data, response) = try await getAnswer(path: "v1/compare")
        let slugs = response.value(forHTTPHeaderField: "X-Cirque-Unavailable-Slugs") ?? ""
        return CompareAnswer(
            items: try decodeCompareItems(from: data),
            unavailableSlugs: slugs.split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces) }
        )
    }

    private func decodeCompareItems(from data: Data) throws -> [CompareResortItem] {
        if let direct = try? decoder.decode([CompareResortItem].self, from: data) {
            return direct
        }
        struct ResortsEnvelope: Decodable {
            let resorts: [CompareResortItem]
        }
        if let wrapped = try? decoder.decode(ResortsEnvelope.self, from: data) {
            return wrapped.resorts
        }
        struct ItemsEnvelope: Decodable {
            let items: [CompareResortItem]
        }
        return try decoder.decode(ItemsEnvelope.self, from: data).items
    }

    public func fetchAccuracy() async throws -> AccuracyScorecard {
        let data = try await getData(path: "v1/accuracy")
        return try decoder.decode(AccuracyScorecard.self, from: data)
    }

    public func fetchLiveVerificationSummary() async throws -> LiveVerificationSummary {
        let data = try await getData(path: "v1/accuracy/live-summary")
        return try decoder.decode(LiveVerificationSummary.self, from: data)
    }

    public func fetchDashboard(
        slugs: [String]? = nil,
        limit: Int? = nil,
        coalesce: Bool = true
    ) async throws -> DashboardResponse {
        var queryItems: [URLQueryItem] = []
        if let slugs, !slugs.isEmpty {
            queryItems.append(URLQueryItem(name: "slugs", value: slugs.joined(separator: ",")))
        }
        if let limit {
            queryItems.append(URLQueryItem(name: "limit", value: String(limit)))
        }
        let data = try await getData(path: "v1/dashboard", queryItems: queryItems, coalesce: coalesce)
        return try decoder.decode(DashboardResponse.self, from: data)
    }

    public func searchLocations(query: String) async throws -> [SearchLocationResult] {
        let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return [] }
        let data = try await getData(
            path: "v1/resorts/search",
            queryItems: [URLQueryItem(name: "q", value: trimmed)]
        )
        if let direct = try? decoder.decode([SearchLocationResult].self, from: data) {
            return direct
        }
        struct ResultsEnvelope: Decodable {
            let results: [SearchLocationResult]
        }
        if let wrapped = try? decoder.decode(ResultsEnvelope.self, from: data) {
            return wrapped.results
        }
        struct ItemsEnvelope: Decodable {
            let items: [SearchLocationResult]
        }
        return try decoder.decode(ItemsEnvelope.self, from: data).items
    }

    public func fetchPointForecast(
        location: SearchLocationResult,
        coalesce: Bool = true
    ) async throws -> ForecastResponse {
        // A finite but absurd elevation would trap in a plain `Int(_:)`.
        guard let elevationM = Int(exactly: location.elevationM.rounded()) else {
            throw CirqueAPIError.invalidURL("v1/forecast/point")
        }
        let queryItems = [
            URLQueryItem(name: "lat", value: String(location.latitude)),
            URLQueryItem(name: "lon", value: String(location.longitude)),
            URLQueryItem(name: "elevationM", value: String(elevationM)),
            URLQueryItem(name: "name", value: location.name),
            URLQueryItem(name: "region", value: location.region),
            URLQueryItem(name: "country", value: location.country),
            URLQueryItem(name: "timezone", value: location.timezone)
        ]
        return try realForecast(
            from: try await getData(path: "v1/forecast/point", queryItems: queryItems, coalesce: coalesce)
        )
    }

    /// Older API versions filled an outage with invented weather marked `fallback`. That is no forecast.
    private func realForecast(from data: Data) throws -> ForecastResponse {
        let forecast = try decoder.decode(ForecastResponse.self, from: data)
        guard forecast.provenance.cacheStatus != .fallback else {
            throw CirqueAPIError.unavailable("Weather models could not be reached.")
        }
        return forecast
    }

    public func fetchTrackRecord(slug: String, coalesce: Bool = true) async throws -> TrackRecordResponse {
        let safeSlug = try Self.pathSegment(slug)
        let data = try await getData(path: "v1/resorts/\(safeSlug)/track-record", coalesce: coalesce)
        return try decoder.decode(TrackRecordResponse.self, from: data)
    }

    public func fetchAlerts(slug: String, coalesce: Bool = true) async throws -> AlertsResponse {
        let safeSlug = try Self.pathSegment(slug)
        let data = try await getData(path: "v1/resorts/\(safeSlug)/alerts", coalesce: coalesce)
        return try decoder.decode(AlertsResponse.self, from: data)
    }

    public func fetchTravelCorridor(id: String, coalesce: Bool = true) async throws -> TravelCorridorResponse {
        let safeId = try Self.pathSegment(id)
        let data = try await getData(path: "v1/travel/corridors/\(safeId)", coalesce: coalesce)
        return try decoder.decode(TravelCorridorResponse.self, from: data)
    }

    private static let pathSegmentAllowed: CharacterSet = {
        var allowed = CharacterSet.urlPathAllowed
        allowed.remove("/")
        return allowed
    }()

    /// Encodes `raw` as exactly one path segment. `.urlPathAllowed` keeps "/", and an empty or dot segment
    /// would resolve to a different endpoint.
    private static func pathSegment(_ raw: String) throws -> String {
        guard !["", ".", ".."].contains(raw),
              let encoded = raw.addingPercentEncoding(withAllowedCharacters: pathSegmentAllowed) else {
            throw CirqueAPIError.invalidURL(raw)
        }
        return encoded
    }

    private func getData(
        path: String,
        queryItems: [URLQueryItem] = [],
        coalesce: Bool = true
    ) async throws -> Data {
        try await getAnswer(path: path, queryItems: queryItems, coalesce: coalesce).0
    }

    private func getAnswer(
        path: String,
        queryItems: [URLQueryItem] = [],
        coalesce: Bool = true
    ) async throws -> (Data, HTTPURLResponse) {
        guard let base = URL(string: path, relativeTo: baseURL)?.absoluteURL else {
            throw CirqueAPIError.invalidURL(path)
        }
        let url: URL
        if queryItems.isEmpty {
            url = base
        } else {
            guard var components = URLComponents(url: base, resolvingAgainstBaseURL: true) else {
                throw CirqueAPIError.invalidURL(path)
            }
            components.queryItems = queryItems
            guard let composed = components.url else {
                throw CirqueAPIError.invalidURL(path)
            }
            url = composed
        }
        try Task.checkCancellation()
        guard coalesce else {
            return try await performNetworkRequest(url: url)
        }
        let waiterID = UUID()
        return try await withTaskCancellationHandler {
            try Task.checkCancellation()
            let (stream, continuation) = AsyncThrowingStream<(Data, HTTPURLResponse), Error>.makeStream()
            enqueueWaiter(url: url, waiterID: waiterID, continuation: continuation)
            for try await value in stream {
                return value
            }
            throw CancellationError()
        } onCancel: {
            Task { [weak self] in
                await self?.cancelWaiter(url: url, waiterID: waiterID)
            }
        }
    }

    private func enqueueWaiter(
        url: URL,
        waiterID: UUID,
        continuation: AsyncThrowingStream<(Data, HTTPURLResponse), Error>.Continuation
    ) {
        if var existing = inFlightRequests[url] {
            existing.waiters[waiterID] = continuation
            inFlightRequests[url] = existing
            return
        }
        let requestID = UUID()
        let task = Task {
            await self.runInFlightRequest(url: url, requestID: requestID)
        }
        inFlightRequests[url] = InFlightRequest(
            id: requestID,
            task: task,
            waiters: [waiterID: continuation]
        )
    }

    private func runInFlightRequest(url: URL, requestID: UUID) async {
        let result: Result<(Data, HTTPURLResponse), Error>
        do {
            result = .success(try await performNetworkRequest(url: url))
        } catch {
            result = .failure(error)
        }
        completeInFlightRequest(url: url, requestID: requestID, result: result)
    }

    private func completeInFlightRequest(
        url: URL,
        requestID: UUID,
        result: Result<(Data, HTTPURLResponse), Error>
    ) {
        guard inFlightRequests[url]?.id == requestID,
              let entry = inFlightRequests.removeValue(forKey: url) else {
            return
        }
        for continuation in entry.waiters.values {
            switch result {
            case .success(let value):
                continuation.yield(value)
                continuation.finish()
            case .failure(let error):
                continuation.finish(throwing: error)
            }
        }
    }

    private func cancelWaiter(url: URL, waiterID: UUID) {
        guard var entry = inFlightRequests[url],
              let continuation = entry.waiters.removeValue(forKey: waiterID) else {
            return
        }
        continuation.finish(throwing: CancellationError())
        if entry.waiters.isEmpty {
            inFlightRequests.removeValue(forKey: url)
            entry.task.cancel()
        } else {
            inFlightRequests[url] = entry
        }
    }

    private func performNetworkRequest(url: URL) async throws -> (Data, HTTPURLResponse) {
        var request = URLRequest(url: url)
        request.httpMethod = "GET"
        request.cachePolicy = .reloadIgnoringLocalCacheData
        request.timeoutInterval = 25
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        if let cached = etagCache[url] {
            request.setValue(cached.etag, forHTTPHeaderField: "If-None-Match")
        }

        let (data, response) = try await session.data(for: request)
        guard let http = response as? HTTPURLResponse else {
            throw CirqueAPIError.invalidResponse
        }
        if http.statusCode == 304, let cached = etagCache[url] {
            etagCacheOrder += 1
            let nextETag = http.value(forHTTPHeaderField: "ETag")?
                .trimmingCharacters(in: .whitespacesAndNewlines)
            let resolvedETag = (nextETag?.isEmpty == false ? nextETag : nil) ?? cached.etag
            let resolvedResponse = http.value(forHTTPHeaderField: "X-Cirque-Unavailable-Slugs") != nil
                ? http
                : cached.response
            etagCache[url] = CachedConditionalResponse(
                etag: resolvedETag,
                data: cached.data,
                response: resolvedResponse,
                lastUsedOrder: etagCacheOrder
            )
            return (cached.data, resolvedResponse)
        }
        guard (200 ..< 300).contains(http.statusCode) else {
            if http.statusCode == 503, let reason = try? decoder.decode(UnavailableBody.self, from: data) {
                throw CirqueAPIError.unavailable(reason.message)
            }
            let snippet = String(data: data.prefix(256), encoding: .utf8) ?? ""
            throw CirqueAPIError.httpStatus(http.statusCode, snippet)
        }
        if let rawETag = http.value(forHTTPHeaderField: "ETag")?
            .trimmingCharacters(in: .whitespacesAndNewlines),
           !rawETag.isEmpty,
           !data.isEmpty {
            storeConditionalResponse(url: url, etag: rawETag, data: data, response: http)
        } else {
            etagCache.removeValue(forKey: url)
        }
        return (data, http)
    }

    private func storeConditionalResponse(
        url: URL,
        etag: String,
        data: Data,
        response: HTTPURLResponse
    ) {
        etagCacheOrder += 1
        etagCache[url] = CachedConditionalResponse(
            etag: etag,
            data: data,
            response: response,
            lastUsedOrder: etagCacheOrder
        )
        if etagCache.count > Self.maxETagCacheEntries,
           let lruKey = etagCache.min(by: { $0.value.lastUsedOrder < $1.value.lastUsedOrder })?.key {
            etagCache.removeValue(forKey: lruKey)
        }
    }

    /// The 503 body the API sends when it is up but a source it needs is not.
    private struct UnavailableBody: Decodable {
        let error: String
        let message: String
    }
}
