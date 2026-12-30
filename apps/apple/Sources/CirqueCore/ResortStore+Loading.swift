import Foundation

/// Fetching, and what to show when an answer is late, old or missing.
extension ResortStore {
    public func loadInitialData() async {
        activeLoads += 1
        lastError = nil
        defer { activeLoads -= 1 }

        let client = apiClient
        let slug = selectedResortSlug
        let forecastRevision = liveForecastRevisions[slug, default: 0]
        let dashboardRevision = liveDashboardRevision
        beginForecastLoad(for: slug)
        await showSavedForecast(for: slug)
        await showSavedDashboard()

        // Kept to the end, so the error shown does not depend on which request failed first.
        var resortsError: Error?
        var compareError: Error?
        var forecastError: Error?
        var anyCoreSucceeded = false

        // Independent fetches run in a task group (not `async let`, whose stack-allocated
        // children abort on Swift 6.1: "freed pointer was not the last allocation").
        // Each answer is applied when it arrives, so one failed or slow request never holds up the others.
        await withTaskGroup(of: FetchOutcome.self) { group in
            group.addTask { .resorts(await Self.settle { try await client.fetchResorts() }) }
            group.addTask { .compare(await Self.settle { try await client.fetchCompareAnswer() }) }
            group.addTask { .accuracy(await Self.settle { try await client.fetchAccuracy() }) }
            group.addTask {
                .liveVerification(await Self.settle { try await client.fetchLiveVerificationSummary() })
            }
            group.addTask { .forecast(await Self.settle { try await client.fetchForecast(slug: slug) }) }
            group.addTask { .observations(await Self.settle { try await client.fetchObservations(slug: slug) }) }
            group.addTask { .alerts(await Self.settle { try await client.fetchAlerts(slug: slug) }) }
            group.addTask { .travel(await Self.fetchTravelCorridor(client: client, forResort: slug)) }
            group.addTask { .trackRecord(await Self.settle { try await client.fetchTrackRecord(slug: slug) }) }
            group.addTask {
                .dashboard(await Self.settle {
                    try await client.fetchDashboard(limit: DashboardRequest.leaderLimit)
                })
            }

            for await outcome in group {
                switch outcome {
                case .resorts(.success(let live)):
                    resorts = live
                    localCache.save(live, for: .resorts)
                    anyCoreSucceeded = true
                case .resorts(.failure(let error)):
                    resortsError = error
                    if resorts.isEmpty { seedBundledFixtures() }
                case .compare(.success(let live)):
                    compareItems = live.items
                    compareUnavailableSlugs = live.unavailableSlugs
                    compareItemsAreSample = false
                    localCache.save(live, for: .compare)
                    anyCoreSucceeded = true
                case .compare(.failure(let error)):
                    compareError = error
                case .accuracy(let result):
                    if case .success(let live) = result {
                        accuracyScorecard = live
                        accuracyIsSample = false
                        localCache.save(live, for: .accuracy)
                    }
                case .liveVerification(let result):
                    if case .success(let live) = result {
                        liveVerificationSummary = live
                        liveVerificationIsSample = false
                        localCache.save(live, for: .liveVerification)
                    }
                // Stored under the slug that was fetched: the selection can change while the load is in flight.
                case .forecast(let result):
                    switch result {
                    case .success: anyCoreSucceeded = true
                    case .failure(let error): forecastError = error
                    }
                    await applyResortAnswer(outcome, for: slug, since: forecastRevision)
                case .observations, .alerts, .travel, .trackRecord:
                    await applyResortAnswer(outcome, for: slug, since: forecastRevision)
                case .dashboard(.success(let live)):
                    anyCoreSucceeded = true
                    await applyLiveDashboard(live)
                case .dashboard(.failure):
                    break
                }
                if anyCoreSucceeded { usingOfflineFallback = false }
            }
        }

        guard !Task.isCancelled else { return }
        // After every answer is in, because without a saved copy it is built from the compare rows.
        await applyDashboardFallback(since: dashboardRevision)
        if !anyCoreSucceeded {
            usingOfflineFallback = true
            lastError = (resortsError ?? compareError ?? forecastError)?.localizedDescription
        }
    }

    public func selectResort(_ slug: String) async {
        activeLoads += 1
        defer { activeLoads -= 1 }
        activePointLocation = nil
        activePointForecast = nil
        // Clears the last mountain's alerts, and keeps them when the same mountain is opened again.
        selectedResortSlug = slug
        await showSavedForecast(for: slug)
        // Another mountain can be chosen while the disk is read.
        guard selectedResortSlug == slug, activePointLocation == nil else { return }
        await refreshCurrentResort()
    }

    public func refreshCurrentResort() async {
        activeLoads += 1
        lastError = nil
        defer { activeLoads -= 1 }

        if let pointLocation = activePointLocation {
            alerts = []
            do {
                let forecast = try await apiClient.fetchPointForecast(location: pointLocation, coalesce: false)
                guard activePointLocation == pointLocation else { return }
                activePointForecast = forecast
                usingOfflineFallback = false
            } catch {
                guard activePointLocation == pointLocation else { return }
                if Task.isCancelled || Self.isCancellation(error) { return }
                usingOfflineFallback = !Self.isUnavailable(error)
                lastError = error.localizedDescription
            }
            return
        }

        let slug = selectedResortSlug
        let forecastRevision = liveForecastRevisions[slug, default: 0]
        let client = apiClient
        beginForecastLoad(for: slug)

        await withTaskGroup(of: FetchOutcome.self) { group in
            // Explicit refreshes bypass in-flight coalescing so a retry never hangs behind or inherits an older failing request.
            group.addTask { .forecast(await Self.settle { try await client.fetchForecast(slug: slug, coalesce: false) }) }
            group.addTask { .observations(await Self.settle { try await client.fetchObservations(slug: slug, coalesce: false) }) }
            group.addTask { .alerts(await Self.settle { try await client.fetchAlerts(slug: slug, coalesce: false) }) }
            group.addTask { .travel(await Self.fetchTravelCorridor(client: client, forResort: slug, coalesce: false)) }
            group.addTask { .trackRecord(await Self.settle { try await client.fetchTrackRecord(slug: slug, coalesce: false) }) }

            for await outcome in group {
                if case .forecast(let result) = outcome {
                    noteForecastResult(result, for: slug, since: forecastRevision)
                }
                await applyResortAnswer(outcome, for: slug, since: forecastRevision)
            }
        }
    }

    /// `usingOfflineFallback` and `lastError` are global, so a late answer for a resort that is no
    /// longer shown leaves them alone.
    private func noteForecastResult(
        _ result: Result<ForecastResponse, Error>, for slug: String, since revision: Int
    ) {
        guard isShowing(slug) else { return }
        switch result {
        case .success:
            usingOfflineFallback = false
        case .failure(let error):
            // A cancelled refresh is not an outage: keep the current state.
            if Task.isCancelled || Self.isCancellation(error) { return }
            // A newer overlapping refresh already delivered live data for this resort.
            guard liveForecastRevisions[slug, default: 0] == revision else { return }
            usingOfflineFallback = !Self.isUnavailable(error)
            lastError = error.localizedDescription
        }
    }

    /// Refetches one resort's forecast in the background. Selection, loading, error and offline
    /// state stay as they are, and a failure or synthetic fallback keeps the forecast already held.
    public func refreshForecast(for slug: String) async {
        guard let forecast = try? await apiClient.fetchForecast(slug: slug),
              forecast.provenance.cacheStatus != .fallback else { return }
        let fetchedAt = Date()
        forecasts[slug] = forecast
        forecastFetchedAt[slug] = fetchedAt
        forecastCachedAt[slug] = nil
        bundledForecastSlugs.remove(slug)
        localCache.save(forecast, for: .forecast(slug: slug), savedAt: fetchedAt)
        try? await diskCache.saveForecast(forecast, for: slug, cachedAt: fetchedAt)
        await deliverPendingAlertNotifications(now: fetchedAt)
    }

    public func refreshDashboard() async {
        activeLoads += 1
        lastError = nil
        defer { activeLoads -= 1 }

        let dashboardRevision = liveDashboardRevision
        do {
            let liveDashboard = try await apiClient.fetchDashboard(
                limit: DashboardRequest.leaderLimit,
                coalesce: false
            )
            self.usingOfflineFallback = false
            await applyLiveDashboard(liveDashboard)
        } catch {
            if Task.isCancelled || Self.isCancellation(error) { return }
            guard liveDashboardRevision == dashboardRevision else { return }
            self.usingOfflineFallback = !Self.isUnavailable(error)
            self.lastError = error.localizedDescription
            await applyDashboardFallback(since: dashboardRevision)
        }
    }

    // MARK: - Applying live and cached results

    private func beginForecastLoad(for slug: String) {
        forecastLoads[slug, default: 0] += 1
    }

    /// Applies one answer about one resort. Each is applied when it arrives, whatever happened to the others.
    private func applyResortAnswer(_ outcome: FetchOutcome, for slug: String, since revision: Int) async {
        switch outcome {
        case .forecast(let result):
            switch result {
            case .success(let live):
                await applyLiveForecast(live, for: slug)
            case .failure(let error):
                // A cancelled load is not an outage: live results still apply, failures change nothing.
                if !Task.isCancelled, !Self.isCancellation(error) {
                    await applyForecastFallback(for: slug, since: revision, error: error)
                }
            }
            forecastLoads[slug, default: 1] -= 1
        case .observations(let result):
            // A failed fetch keeps earlier station data.
            if case .success(let live) = result { applyLiveObservations(live, for: slug) }
        case .alerts(let result):
            applyAlerts(result, for: slug)
        case .travel(let travel):
            // An old road status is not shown as the current one.
            if !Task.isCancelled, let corridorId = TravelVisibility.corridorId(forResort: slug) {
                travelCorridors[corridorId] = travel?.response
                if let travel {
                    failedTravelCorridors.remove(corridorId)
                    localCache.save(travel.response, for: .travelCorridor(id: corridorId))
                } else {
                    failedTravelCorridors.insert(corridorId)
                }
            }
        case .trackRecord(let result):
            applyTrackRecord(result, for: slug)
        case .resorts, .compare, .accuracy, .liveVerification, .dashboard:
            break
        }
    }

    private func isShowing(_ slug: String) -> Bool {
        slug == selectedResortSlug && activePointLocation == nil
    }

    func clearAlerts() {
        alerts = []
        alertsState = .loading
    }

    /// `alerts` is global, so it only takes this resort's alerts while this resort is still shown.
    private func applyAlerts(_ result: Result<AlertsResponse, Error>, for slug: String) {
        guard isShowing(slug), !Task.isCancelled else { return }
        switch result {
        case .success(let answer):
            let checkedAt = Date()
            alerts = answer.alerts
            alertsState = answer.state(receivedAt: checkedAt)
            localCache.save(
                CachedAlerts(alerts: answer.alerts, status: answer.status, checkedAt: checkedAt),
                for: .alerts(slug: slug),
                savedAt: checkedAt
            )
        case .failure(let error):
            if Self.isCancellation(error) { return }
            // Alerts already known stay up while the service cannot be checked.
            switch alertsState {
            case .current(let checkedAt): alertsState = .unavailable(lastCheckedAt: checkedAt)
            case .unavailable: break
            default: alertsState = .unavailable(lastCheckedAt: nil)
            }
        }
    }

    private func applyTrackRecord(_ result: Result<TrackRecordResponse, Error>, for slug: String) {
        switch result {
        case .success(let record):
            trackRecords[slug] = .loaded(record)
            localCache.save(record, for: .trackRecord(slug: slug))
        case .failure(let error):
            if Task.isCancelled || Self.isCancellation(error) { return }
            if case .loaded = trackRecords[slug] { return }
            trackRecords[slug] = .unavailable
        }
    }

    /// Refetches only the track record, for its own Retry button.
    public func refreshTrackRecord(for slug: String) async {
        let previous = trackRecords[slug]
        trackRecords[slug] = .loading
        let client = apiClient
        applyTrackRecord(
            await Self.settle { try await client.fetchTrackRecord(slug: slug, coalesce: false) },
            for: slug
        )
        if trackRecords[slug] == .loading {
            trackRecords[slug] = previous ?? .unavailable
        }
    }

    /// Shows the forecast saved on this device, with its age, while a newer one loads.
    private func showSavedForecast(for slug: String) async {
        guard !hasLiveForecast(for: slug) else { return }
        if let entry = localCache.loadEntry(ForecastResponse.self, for: .forecast(slug: slug)) {
            guard !hasLiveForecast(for: slug) else { return }
            applySavedForecast(CachedForecastEntry(forecast: entry.value, cachedAt: entry.savedAt), for: slug)
            return
        }
        guard let saved = await diskCache.loadForecast(for: slug),
              // A live result can land while the disk is read.
              !hasLiveForecast(for: slug) else { return }
        applySavedForecast(saved, for: slug)
    }

    func applySavedForecast(_ saved: CachedForecastEntry, for slug: String) {
        forecasts[slug] = saved.forecast
        forecastFetchedAt[slug] = saved.cachedAt
        forecastCachedAt[slug] = saved.cachedAt
        markForecastReal(slug)
    }

    private func showSavedDashboard() async {
        guard dashboard == nil || dashboardIsSample else { return }
        if let entry = localCache.loadEntry(DashboardResponse.self, for: .dashboard) {
            guard dashboard == nil || dashboardIsSample else { return }
            applySavedDashboard(CachedDashboardEntry(dashboard: entry.value, cachedAt: entry.savedAt))
            return
        }
        guard let saved = await diskCache.loadDashboard(),
              dashboard == nil || dashboardIsSample else { return }
        applySavedDashboard(saved)
    }

    func applySavedDashboard(_ saved: CachedDashboardEntry) {
        dashboard = saved.dashboard
        dashboardFetchedAt = saved.cachedAt
        dashboardCachedAt = saved.cachedAt
        dashboardIsSample = false
    }

    private func applyLiveForecast(_ forecast: ForecastResponse, for slug: String) async {
        let fetchedAt = Date()
        forecasts[slug] = forecast
        forecastFetchedAt[slug] = fetchedAt
        forecastCachedAt[slug] = nil
        modelsDownSlugs.remove(slug)
        liveForecastRevisions[slug, default: 0] += 1
        markForecastReal(slug)
        localCache.save(forecast, for: .forecast(slug: slug), savedAt: fetchedAt)
        try? await diskCache.saveForecast(forecast, for: slug, cachedAt: fetchedAt)
        await deliverPendingAlertNotifications(now: fetchedAt)
    }

    /// Shows the newest real forecast after a failed fetch: the disk copy, or the one in memory if that is newer.
    private func applyForecastFallback(for slug: String, since revision: Int, error: Error) async {
        let cached: CachedForecastEntry?
        if let entry = localCache.loadEntry(ForecastResponse.self, for: .forecast(slug: slug)) {
            cached = CachedForecastEntry(forecast: entry.value, cachedAt: entry.savedAt)
        } else {
            cached = await diskCache.loadForecast(for: slug)
        }
        // A live result can land while the disk is read.
        guard liveForecastRevisions[slug, default: 0] == revision else { return }
        if Self.isUnavailable(error) {
            modelsDownSlugs.insert(slug)
        } else {
            modelsDownSlugs.remove(slug)
        }
        if forecasts[slug] != nil, let fetchedAt = forecastFetchedAt[slug],
           Self.isMemoryNewer(fetchedAt: fetchedAt, than: cached?.cachedAt) {
            forecastCachedAt[slug] = fetchedAt
        } else if let cached {
            applySavedForecast(cached, for: slug)
        }
    }

    /// Sample stations go away with the sample forecast, so they never sit beside real numbers.
    private func markForecastReal(_ slug: String) {
        bundledForecastSlugs.remove(slug)
        if sampleObservationSlugs.remove(slug) != nil {
            observations[slug] = nil
        }
    }

    private func applyLiveObservations(_ response: ObservationsResponse, for slug: String) {
        observations[slug] = response
        sampleObservationSlugs.remove(slug)
        localCache.save(response, for: .observations(slug: slug))
    }

    private func applyLiveDashboard(_ live: DashboardResponse) async {
        let fetchedAt = Date()
        dashboard = live
        dashboardFetchedAt = fetchedAt
        dashboardCachedAt = nil
        dashboardIsSample = false
        liveDashboardRevision += 1
        localCache.save(live, for: .dashboard, savedAt: fetchedAt)
        try? await diskCache.saveDashboard(live, cachedAt: fetchedAt)
    }

    private func applyDashboardFallback(since revision: Int) async {
        let cached: CachedDashboardEntry?
        if let entry = localCache.loadEntry(DashboardResponse.self, for: .dashboard) {
            cached = CachedDashboardEntry(dashboard: entry.value, cachedAt: entry.savedAt)
        } else {
            cached = await diskCache.loadDashboard()
        }
        guard liveDashboardRevision == revision else { return }
        if dashboard != nil, let fetchedAt = dashboardFetchedAt,
           Self.isMemoryNewer(fetchedAt: fetchedAt, than: cached?.cachedAt) {
            dashboardCachedAt = fetchedAt
        } else if let cached {
            applySavedDashboard(cached)
        } else if dashboard == nil || dashboardIsSample {
            showDashboardFromCompareItems()
        }
    }

    func showDashboardFromCompareItems() {
        guard !compareItems.isEmpty else { return }
        dashboard = CirqueFixtures.sampleDashboard(from: compareItems)
        dashboardFetchedAt = nil
        dashboardCachedAt = nil
        dashboardIsSample = compareItemsAreSample
    }

    /// Disk dates are whole seconds, so a sub-second lead is the same entry.
    /// A disk date in the future comes from a clock change and cannot be trusted over memory.
    private static func isMemoryNewer(fetchedAt: Date, than diskDate: Date?) -> Bool {
        guard let diskDate else { return true }
        return fetchedAt.timeIntervalSince(diskDate) >= 1 || diskDate > Date()
    }

    // MARK: - Requests

    private struct TravelOutcome: Sendable {
        let corridorId: String
        let response: TravelCorridorResponse
    }

    private enum FetchOutcome: Sendable {
        case resorts(Result<[Resort], Error>)
        case compare(Result<CompareAnswer, Error>)
        case accuracy(Result<AccuracyScorecard, Error>)
        case liveVerification(Result<LiveVerificationSummary, Error>)
        case forecast(Result<ForecastResponse, Error>)
        case observations(Result<ObservationsResponse, Error>)
        case alerts(Result<AlertsResponse, Error>)
        case travel(TravelOutcome?)
        case trackRecord(Result<TrackRecordResponse, Error>)
        case dashboard(Result<DashboardResponse, Error>)
    }

    private nonisolated static func settle<T: Sendable>(
        _ body: @Sendable () async throws -> T
    ) async -> Result<T, Error> {
        do { return .success(try await body()) } catch { return .failure(error) }
    }

    nonisolated static func isCancellation(_ error: Error) -> Bool {
        if error is CancellationError { return true }
        if let urlError = error as? URLError, urlError.code == .cancelled { return true }
        return false
    }

    /// True when the API answered but had no real data to give.
    nonisolated static func isUnavailable(_ error: Error) -> Bool {
        if case CirqueAPIError.unavailable = error { return true }
        return false
    }

    private nonisolated static func fetchTravelCorridor(
        client: CirqueAPIClient,
        forResort slug: String,
        coalesce: Bool = true
    ) async -> TravelOutcome? {
        guard let corridorId = TravelVisibility.corridorId(forResort: slug),
              let response = try? await client.fetchTravelCorridor(id: corridorId, coalesce: coalesce) else {
            return nil
        }
        return TravelOutcome(corridorId: corridorId, response: response)
    }
}
