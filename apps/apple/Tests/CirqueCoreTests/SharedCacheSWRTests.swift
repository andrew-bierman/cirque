@testable import CirqueCore
import Dependencies
import Foundation
import Sharing
import Testing

@Suite("SharedCache SWR hydration")
@MainActor
struct SharedCacheSWRTests {
    private static func makeForecast(
        _ base: ForecastResponse,
        slug: String,
        name: String,
        cacheStatus: CacheStatus = .live
    ) -> ForecastResponse {
        ForecastResponse(
            resortSlug: slug,
            resortName: name,
            region: base.region,
            timezone: base.timezone,
            briefing: base.briefing,
            bands: base.bands,
            models: base.models,
            provenance: Provenance(
                generatedAt: base.provenance.generatedAt,
                engineVersion: base.provenance.engineVersion,
                mlModelVersion: base.provenance.mlModelVersion,
                modelsUsed: base.provenance.modelsUsed,
                dataSources: base.provenance.dataSources,
                cacheStatus: cacheStatus
            )
        )
    }

    @Test("Cold launch hydrates resorts, compare, dashboard, and forecasts synchronously via swift-sharing")
    func coldLaunchHydratesSynchronously() async throws {
        try await withDependencies {
            $0.defaultFileStorage = .inMemory
        } operation: {
            let rig = try PipelineRig()
            defer { rig.cleanup() }

            await rig.store.loadInitialData()
            #expect(rig.store.forecastSource(for: "alta") == .live)
            #expect(!rig.store.isDashboardSample)
            #expect(!rig.store.isCompareSample)

            // Simulate a fresh cold launch sharing the same in-memory fileStorage directory.
            let suiteName = "cirque-swr-relaunch-\(UUID().uuidString)"
            let defaults = try #require(UserDefaults(suiteName: suiteName))
            defer { defaults.removePersistentDomain(forName: suiteName) }

            let relaunched = ResortStore(
                apiClient: rig.store.apiClient,
                defaults: defaults,
                diskCache: rig.store.diskCache
            )

            // Synchronous hydration on init: no loading flash, no bundled sample flash.
            #expect(relaunched.forecasts["alta"] == rig.live.forecast)
            #expect(relaunched.hasLiveForecast(for: "alta"))
            #expect(relaunched.dashboard == rig.live.dashboard)
            #expect(!relaunched.isDashboardSample)
            #expect(relaunched.compareItems == rig.live.compare)
            #expect(!relaunched.isCompareSample)
            #expect(relaunched.resorts == rig.live.resorts)
            if case .cached = relaunched.forecastSource(for: "alta") {
                // Expected: hydrated from local SWR cache prior to network revalidation.
            } else {
                Issue.record("Expected .cached source on cold-launch SWR hydration, got \(String(describing: relaunched.forecastSource(for: "alta")))")
            }
        }
    }

    @Test("Location switching hydrates cached resort instantaneously while background revalidation runs")
    func locationSwitchHydratesImmediatelyBeforeRevalidation() async throws {
        try await withDependencies {
            $0.defaultFileStorage = .inMemory
        } operation: {
            let rig = try PipelineRig()
            defer { rig.cleanup() }

            let cachedSnowbird = Self.makeForecast(rig.live.forecast, slug: "snowbird", name: "Snowbird Cached")
            let liveSnowbird = Self.makeForecast(rig.live.forecast, slug: "snowbird", name: "Snowbird Live")

            rig.store.localCache.saveForecast(
                cachedSnowbird,
                for: "snowbird",
                cachedAt: Date(timeIntervalSinceNow: -120)
            )
            rig.stub.set("/v1/resorts/snowbird/forecast", .hang)

            let selectTask = Task {
                await rig.store.selectResort("snowbird")
            }

            // Wait briefly for selectResort to enter and hang on network.
            for _ in 0 ..< 200 where rig.store.selectedResortSlug != "snowbird" {
                try await Task.sleep(for: .milliseconds(5))
            }

            // Instantaneous hydration from swift-sharing cache while network is still in flight.
            #expect(rig.store.selectedResortSlug == "snowbird")
            #expect(rig.store.currentForecast?.resortName == "Snowbird Cached")
            #expect(rig.store.hasLiveForecast(for: "snowbird"))

            selectTask.cancel()
            await selectTask.value

            // Now allow network to succeed and verify SWR updates to live.
            rig.stub.set("/v1/resorts/snowbird/forecast", .body(try JSONEncoder().encode(liveSnowbird)))
            await rig.store.selectResort("snowbird")
            #expect(rig.store.currentForecast?.resortName == "Snowbird Live")
            #expect(rig.store.forecastSource(for: "snowbird") == .live)
            #expect(rig.store.localCache.snapshot.forecasts["snowbird"]?.forecast.resortName == "Snowbird Live")
        }
    }

    @Test("Failed background revalidation keeps SWR cached data and never persists fallback forecasts")
    func failedRevalidationPreservesCacheAndSkipsFallback() async throws {
        try await withDependencies {
            $0.defaultFileStorage = .inMemory
        } operation: {
            let rig = try PipelineRig()
            defer { rig.cleanup() }

            await rig.store.loadInitialData()
            #expect(rig.store.forecastSource(for: "alta") == .live)

            // Relaunch offline: SWR hydrates immediately, failed revalidation keeps cached forecast.
            rig.stub.set("/v1/resorts/alta/forecast", .status(503))
            rig.stub.set("/v1/dashboard", .status(503))
            rig.stub.set("/v1/compare", .status(503))
            rig.stub.set("/v1/resorts", .status(503))

            let suiteName = "cirque-swr-offline-\(UUID().uuidString)"
            let defaults = try #require(UserDefaults(suiteName: suiteName))
            defer { defaults.removePersistentDomain(forName: suiteName) }

            let offlineStore = ResortStore(
                apiClient: rig.store.apiClient,
                defaults: defaults,
                diskCache: rig.store.diskCache
            )
            await offlineStore.loadInitialData()

            #expect(offlineStore.forecasts["alta"] == rig.live.forecast)
            #expect(!offlineStore.isDashboardSample)
            #expect(!offlineStore.isCompareSample)

            // Synthetic fallback forecasts must never overwrite the shared SWR cache.
            let fallback = Self.makeForecast(rig.live.forecast, slug: "vail", name: "Vail Fallback", cacheStatus: .fallback)
            offlineStore.localCache.saveForecast(fallback, for: "vail", cachedAt: Date())
            #expect(offlineStore.localCache.snapshot.forecasts["vail"] == nil)
        }
    }
}
