package com.biermancollective.cirque

import android.app.Application
import androidx.datastore.preferences.core.PreferenceDataStoreFactory
import androidx.test.core.app.ApplicationProvider
import com.biermancollective.cirque.data.CirqueApiClient
import com.biermancollective.cirque.data.CirquePreferences
import com.biermancollective.cirque.data.ForecastDiskCache
import com.biermancollective.cirque.model.ElevationBandKey
import com.biermancollective.cirque.model.SearchLocationResult
import com.biermancollective.cirque.model.SeasonMode
import com.biermancollective.cirque.ui.CirqueViewModel
import com.biermancollective.cirque.ui.CompareSort
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import java.io.File
import java.io.IOException
import java.nio.file.Files
import java.util.UUID
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger

@OptIn(ExperimentalCoroutinesApi::class)
@RunWith(RobolectricTestRunner::class)
class CirqueViewModelTest {
    private lateinit var tempDir: File
    private lateinit var storeScope: CoroutineScope

    @Before
    fun setUp() {
        tempDir = Files.createTempDirectory("cirque-vm-test").toFile()
        storeScope = CoroutineScope(Dispatchers.IO + SupervisorJob())
    }

    @After
    fun tearDown() {
        Dispatchers.resetMain()
        storeScope.cancel()
        tempDir.deleteRecursively()
    }

    private fun loadFixture(name: String): String {
        val candidates = listOf(
            File("../../packages/contracts/fixtures/$name"),
            File("../../../packages/contracts/fixtures/$name"),
            File("packages/contracts/fixtures/$name"),
        )
        return candidates.first { it.exists() }.readText()
    }

    private fun makePreferences(): CirquePreferences {
        val dataStore = PreferenceDataStoreFactory.create(
            scope = storeScope,
            produceFile = { File(tempDir, "prefs_${UUID.randomUUID()}.preferences_pb") },
        )
        return CirquePreferences(dataStore)
    }

    private fun makeDiskCache(cacheDir: File = File(tempDir, "cache_${UUID.randomUUID()}")): ForecastDiskCache =
        ForecastDiskCache(cacheDir = cacheDir)

    private fun makeViewModel(
        okHttp: OkHttpClient,
        preferences: CirquePreferences = makePreferences(),
        diskCache: ForecastDiskCache = makeDiskCache(),
    ): CirqueViewModel {
        val app = ApplicationProvider.getApplicationContext<Application>()
        return CirqueViewModel(
            application = app,
            apiClient = CirqueApiClient(baseUrl = "https://api.cirque.test/v1", client = okHttp),
            preferences = preferences,
            diskCache = diskCache,
            autoLoad = false,
        )
    }

    private fun makeViewModel(
        routes: Map<String, Pair<Int, String>>,
        preferences: CirquePreferences = makePreferences(),
        diskCache: ForecastDiskCache = makeDiskCache(),
    ): CirqueViewModel = makeViewModel(
        okHttp = okHttpFromHandler { req ->
            routes[req.url.encodedPath] ?: (404 to """{"error":"Not found"}""")
        },
        preferences = preferences,
        diskCache = diskCache,
    )

    private fun okHttpFromHandler(handler: (Request) -> Pair<Int, String>): OkHttpClient =
        OkHttpClient.Builder()
            .addInterceptor { chain ->
                val req = chain.request()
                val (code, body) = handler(req)
                Response.Builder()
                    .request(req)
                    .protocol(Protocol.HTTP_1_1)
                    .code(code)
                    .message(if (code in 200..299) "OK" else "Error")
                    .body(body.toResponseBody("application/json".toMediaType()))
                    .build()
            }
            .build()

    private fun compareItemJson(slug: String, name: String, snow24hP50: Double = 15.0): String = """
        {
          "slug": "$slug",
          "name": "$name",
          "region": "Utah",
          "country": "US",
          "midElevationM": 2895.0,
          "snow24h": { "p10Cm": 10.0, "p50Cm": $snow24hP50, "p90Cm": 22.0 },
          "snow48h": { "p10Cm": 18.0, "p50Cm": 24.0, "p90Cm": 32.0 },
          "snow7d": { "p10Cm": 30.0, "p50Cm": 40.0, "p90Cm": 55.0 },
          "avgSlr24h": 14.0,
          "snowQuality": "blower",
          "powderScore": 8.9,
          "confidencePct": 85.0,
          "currentTempC": -7.0,
          "windHoldRisk": "low"
        }
    """.trimIndent()

    @Test
    fun loadsForecastAndIsolatesAlertsFailure() = runTest {
        Dispatchers.setMain(UnconfinedTestDispatcher(testScheduler))
        val viewModel = makeViewModel(
            mapOf(
                "/v1/resorts/alta/forecast" to (200 to loadFixture("forecast-alta-enriched.json")),
                "/v1/resorts/alta/observations" to (500 to """{"error":"obs down"}"""),
                "/v1/resorts/alta/alerts" to (500 to """{"error":"alerts down"}"""),
            ),
        )

        viewModel.openResortForecast("alta")
        val state = viewModel.forecastState.first { !it.isLoading && it.forecast != null }

        assertEquals("alta", state.selectedResortSlug)
        assertNotNull(state.forecast)
        assertNull(state.observations)
        assertNull(state.alerts)
        assertNull(state.errorMessage)

        viewModel.selectElevationBand(ElevationBandKey.SUMMIT)
        assertEquals(ElevationBandKey.SUMMIT, viewModel.forecastState.value.selectedBand)
    }

    @Test
    fun loadsCompareAndUpdatesSortAndSeasonMode() = runTest {
        Dispatchers.setMain(UnconfinedTestDispatcher(testScheduler))
        val viewModel = makeViewModel(
            mapOf("/v1/compare" to (200 to "[${compareItemJson("alta", "Alta")}]")),
        )

        viewModel.loadCompare(isRefresh = false)
        val compare = viewModel.compareState.first { !it.isLoading && it.items.isNotEmpty() }

        assertEquals(1, compare.items.size)
        assertNull(compare.errorMessage)

        viewModel.setCompareSort(CompareSort.POWDER_SCORE)
        assertEquals(CompareSort.POWDER_SCORE, viewModel.compareState.value.sortBy)

        viewModel.setSeasonMode(SeasonMode.SUMMER)
        val season = viewModel.seasonMode.first { it == SeasonMode.SUMMER }
        assertEquals(SeasonMode.SUMMER, season)
    }

    @Test
    fun concurrentLoadCompareCancelsStaleRequestAndClearsItemsOnSavedOnlyToggle() = runTest {
        Dispatchers.setMain(UnconfinedTestDispatcher(testScheduler))
        val firstRequestStarted = CountDownLatch(1)
        val releaseFirstRequest = CountDownLatch(1)
        val firstRequestCanceledLatch = CountDownLatch(1)
        val firstRequestCanceled = AtomicBoolean(false)
        val preferences = makePreferences()
        preferences.toggleSavedResort("alta")

        val okHttp = OkHttpClient.Builder()
            .addInterceptor { chain ->
                val req = chain.request()
                val slugsParam = req.url.queryParameter("slugs")
                if (slugsParam == null) {
                    firstRequestStarted.countDown()
                    val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(5)
                    while (!chain.call().isCanceled() && System.nanoTime() < deadline) {
                        if (releaseFirstRequest.await(10, TimeUnit.MILLISECONDS)) {
                            break
                        }
                    }
                    if (chain.call().isCanceled()) {
                        firstRequestCanceled.set(true)
                        firstRequestCanceledLatch.countDown()
                        throw IOException("Canceled")
                    }
                    Response.Builder()
                        .request(req)
                        .protocol(Protocol.HTTP_1_1)
                        .code(200)
                        .message("OK")
                        .body("[${compareItemJson("vail", "Vail")}]".toResponseBody("application/json".toMediaType()))
                        .build()
                } else {
                    Response.Builder()
                        .request(req)
                        .protocol(Protocol.HTTP_1_1)
                        .code(200)
                        .message("OK")
                        .body("[${compareItemJson("alta", "Alta")}]".toResponseBody("application/json".toMediaType()))
                        .build()
                }
            }
            .build()

        val viewModel = makeViewModel(okHttp = okHttp, preferences = preferences)
        viewModel.savedResortSlugs.first { "alta" in it }

        viewModel.loadCompare(isRefresh = false)
        val started = withContext(Dispatchers.IO) { firstRequestStarted.await(3, TimeUnit.SECONDS) }
        assertTrue("Expected initial all-featured compare request to start", started)

        // Switching to savedOnly should cancel the stale all-featured request and clear mismatched items.
        viewModel.setCompareSavedOnly(true)
        val savedState = viewModel.compareState.first { !it.isLoading && !it.isRefreshing && it.items.isNotEmpty() }
        val canceledObserved = withContext(Dispatchers.IO) { firstRequestCanceledLatch.await(3, TimeUnit.SECONDS) }
        releaseFirstRequest.countDown()

        assertTrue(savedState.savedOnly)
        assertEquals(listOf("alta"), savedState.items.map { it.slug })
        assertTrue("Expected stale compare request cancellation latch to trip", canceledObserved)
        assertTrue("Expected stale compare request to be cancelled", firstRequestCanceled.get())
    }

    @Test
    fun loadCompareOfflineSavedOnlyFiltersDashboardLeadersAndReactsToSavedChanges() = runTest {
        Dispatchers.setMain(UnconfinedTestDispatcher(testScheduler))
        val compareShouldFail = AtomicBoolean(true)
        val preferences = makePreferences()

        val dashboardJson = """
            {
              "generatedAt": "2026-12-19T12:00:00Z",
              "engineVersion": "1.5.4",
              "mlModelVersion": "cirque-3.2",
              "leaders": [
                ${compareItemJson("alta", "Alta")},
                ${compareItemJson("snowbird", "Snowbird")}
              ],
              "totalResortsTracked": 2,
              "activeStormCount": 1,
              "maxSnow7dCm": 40.0,
              "topResortSlug": "alta",
              "summaryHeadline": "Wasatch storm"
            }
        """.trimIndent()

        val okHttp = okHttpFromHandler { req ->
            when (req.url.encodedPath) {
                "/v1/resorts" -> 200 to loadFixture("resorts.json")
                "/v1/dashboard" -> 200 to dashboardJson
                "/v1/compare" -> {
                    if (compareShouldFail.get()) {
                        500 to """{"error":"offline"}"""
                    } else {
                        val slugs = req.url.queryParameter("slugs")?.split(",").orEmpty()
                        val items = slugs.joinToString(",") { slug ->
                            compareItemJson(slug, slug.replaceFirstChar { it.uppercase() })
                        }
                        200 to "[$items]"
                    }
                }
                else -> 404 to "{}"
            }
        }

        val viewModel = makeViewModel(okHttp = okHttp, preferences = preferences)

        // Seed dashboard leaders via loadMountains
        viewModel.loadMountains(isRefresh = false)
        viewModel.mountainsState.first { !it.isLoading && it.dashboard != null }

        // Save alta, toggle savedOnly while compare endpoint is offline -> filters leaders to alta only
        preferences.toggleSavedResort("alta")
        viewModel.savedResortSlugs.first { it == setOf("alta") }

        viewModel.setCompareSavedOnly(true)
        val offlineMatched = viewModel.compareState.first { !it.isLoading && !it.isRefreshing }
        assertEquals(listOf("alta"), offlineMatched.items.map { it.slug })
        assertNull(offlineMatched.errorMessage)

        // Replace saved resort with one NOT in dashboard leaders while savedOnly == true -> reacts & surfaces error
        preferences.toggleSavedResort("jackson-hole")
        preferences.toggleSavedResort("alta")
        viewModel.savedResortSlugs.first { it == setOf("jackson-hole") }

        val offlineUnmatched = viewModel.compareState.first {
            !it.isLoading && !it.isRefreshing && it.items.isEmpty() && it.errorMessage != null
        }
        assertTrue(offlineUnmatched.items.isEmpty())
        assertNotNull(offlineUnmatched.errorMessage)

        // When network recovers and user adds another saved resort while savedOnly == true, compare reloads automatically
        compareShouldFail.set(false)
        preferences.toggleSavedResort("alta")
        val reloaded = viewModel.compareState.first {
            !it.isLoading && !it.isRefreshing && it.items.map { item -> item.slug }.toSet() == setOf("alta", "jackson-hole")
        }
        assertNull(reloaded.errorMessage)
    }

    @Test
    fun loadMountainsPartialFailureRetainsCachedDashboard() = runTest {
        Dispatchers.setMain(UnconfinedTestDispatcher(testScheduler))
        val dashboardFails = AtomicBoolean(false)
        val diskCache = makeDiskCache()

        val okHttp = okHttpFromHandler { req ->
            when (req.url.encodedPath) {
                "/v1/resorts" -> 200 to loadFixture("resorts.json")
                "/v1/dashboard" -> if (dashboardFails.get()) {
                    500 to """{"error":"dashboard down"}"""
                } else {
                    200 to loadFixture("dashboard.json")
                }
                else -> 404 to "{}"
            }
        }

        val viewModel = makeViewModel(okHttp = okHttp, diskCache = diskCache)
        viewModel.loadMountains(isRefresh = false)
        val initial = viewModel.mountainsState.first { !it.isLoading && it.resorts.isNotEmpty() && it.dashboard != null }
        assertNotNull(initial.dashboard)

        // Partial failure on refresh: resorts succeeds, dashboard returns 500 -> dashboard preserved and marked cached
        dashboardFails.set(true)
        viewModel.loadMountains(isRefresh = true)
        val afterPartialFailure = viewModel.mountainsState.first { !it.isRefreshing }
        assertTrue(afterPartialFailure.resorts.isNotEmpty())
        assertNotNull("Expected dashboard to be preserved from cache/state", afterPartialFailure.dashboard)
        assertTrue("Expected offline cache banner flag when dashboard is served from cache", afterPartialFailure.isShowingCachedData)
        assertNotNull(afterPartialFailure.cachedAtEpochMs)
        assertNull(afterPartialFailure.errorMessage)

        // Fresh ViewModel sharing the same diskCache also restores cached dashboard on partial failure
        val coldViewModel = makeViewModel(okHttp = okHttp, diskCache = diskCache)
        coldViewModel.loadMountains(isRefresh = false)
        val coldLoaded = coldViewModel.mountainsState.first { !it.isLoading && it.resorts.isNotEmpty() }
        assertNotNull("Expected cached dashboard fallback on cold start", coldLoaded.dashboard)
        assertTrue(coldLoaded.isShowingCachedData)
        assertNotNull(coldLoaded.cachedAtEpochMs)

        // Cold start where /v1/resorts fails and /v1/dashboard succeeds with empty cache surfaces errorMessage for Retry card
        val resortsFailOnly = makeViewModel(
            routes = mapOf(
                "/v1/resorts" to (500 to """{"error":"resorts down"}"""),
                "/v1/dashboard" to (200 to loadFixture("dashboard.json")),
            ),
        )
        resortsFailOnly.loadMountains(isRefresh = false)
        val coldResortsFailed = resortsFailOnly.mountainsState.first { !it.isLoading }
        assertTrue(coldResortsFailed.resorts.isEmpty())
        assertNotNull(coldResortsFailed.dashboard)
        assertNotNull("Expected errorMessage when cold-start resorts load fails", coldResortsFailed.errorMessage)
        assertFalse(coldResortsFailed.isShowingCachedData)
    }

    @Test
    fun loadAccuracyPartialFailureRetainsCachedLiveSummaryAndScorecard() = runTest {
        Dispatchers.setMain(UnconfinedTestDispatcher(testScheduler))
        val liveFails = AtomicBoolean(false)
        val scorecardFails = AtomicBoolean(false)
        val diskCache = makeDiskCache()

        val okHttp = okHttpFromHandler { req ->
            when (req.url.encodedPath) {
                "/v1/accuracy/live-summary" -> if (liveFails.get()) {
                    500 to """{"error":"live down"}"""
                } else {
                    200 to loadFixture("live-verification-summary.json")
                }
                "/v1/accuracy" -> if (scorecardFails.get()) {
                    500 to """{"error":"scorecard down"}"""
                } else {
                    200 to loadFixture("accuracy-scorecard.json")
                }
                else -> 404 to "{}"
            }
        }

        val viewModel = makeViewModel(okHttp = okHttp, diskCache = diskCache)
        viewModel.loadAccuracy(isRefresh = false)
        val initial = viewModel.accuracyState.first { !it.isLoading && it.liveSummary != null && it.scorecard != null }
        assertNotNull(initial.liveSummary)
        assertNotNull(initial.scorecard)

        // liveSummary fails while scorecard succeeds -> liveSummary retained from cache/state and marked cached
        liveFails.set(true)
        viewModel.loadAccuracy(isRefresh = true)
        val afterLiveFail = viewModel.accuracyState.first { !it.isRefreshing }
        assertNotNull(afterLiveFail.liveSummary)
        assertNotNull(afterLiveFail.scorecard)
        assertTrue("Expected offline cache banner when liveSummary falls back to cache", afterLiveFail.isShowingCachedData)
        assertNotNull(afterLiveFail.cachedAtEpochMs)
        assertNull(afterLiveFail.errorMessage)

        // scorecard fails while liveSummary succeeds -> scorecard retained from prior state and marked cached
        liveFails.set(false)
        scorecardFails.set(true)
        viewModel.loadAccuracy(isRefresh = true)
        val afterScorecardFail = viewModel.accuracyState.first { !it.isRefreshing }
        assertNotNull(afterScorecardFail.liveSummary)
        assertNotNull(afterScorecardFail.scorecard)
        assertTrue("Expected offline cache banner when scorecard falls back to prior state", afterScorecardFail.isShowingCachedData)
        assertNull(afterScorecardFail.errorMessage)
    }

    @Test
    fun searchDebounceSetsIsSearchingImmediatelyCancelsStaleAndSurfacesErrors() = runTest {
        Dispatchers.setMain(UnconfinedTestDispatcher(testScheduler))
        val searchQueries = CopyOnWriteArrayList<String>()
        val searchShouldFail = AtomicBoolean(false)

        val searchResultJson = """
            [
              {
                "slug": "alta",
                "name": "Alta",
                "region": "Wasatch",
                "country": "US",
                "latitude": 40.588,
                "longitude": -111.638,
                "elevationM": 3370.0,
                "timezone": "America/Denver",
                "isCurated": true
              }
            ]
        """.trimIndent()

        val okHttp = okHttpFromHandler { req ->
            if (req.url.encodedPath == "/v1/resorts/search") {
                searchQueries.add(req.url.queryParameter("q").orEmpty())
                if (searchShouldFail.get()) {
                    500 to """{"error":"search down"}"""
                } else {
                    200 to searchResultJson
                }
            } else {
                404 to "{}"
            }
        }

        val viewModel = makeViewModel(okHttp = okHttp)

        // Typing sets isSearching = true immediately (before 250ms debounce) so empty state does not flash
        viewModel.onSearchQueryChange("al")
        assertTrue(viewModel.mountainsState.value.isSearching)
        assertEquals(0, searchQueries.size)

        // Updating query before 250ms cancels prior search debounce
        advanceTimeBy(100)
        runCurrent()
        viewModel.onSearchQueryChange("alta")
        assertTrue(viewModel.mountainsState.value.isSearching)
        assertEquals(0, searchQueries.size)

        advanceTimeBy(250)
        runCurrent()
        val found = viewModel.mountainsState.first { !it.isSearching && it.searchResults.isNotEmpty() }
        assertEquals(listOf("alta"), searchQueries)
        assertEquals(1, found.searchResults.size)
        assertNull(found.searchError)

        // Network failure surfaces searchError instead of silently swallowing
        searchShouldFail.set(true)
        viewModel.onSearchQueryChange("nonexistent-peak")
        assertTrue(viewModel.mountainsState.value.isSearching)
        advanceTimeBy(250)
        runCurrent()
        val failed = viewModel.mountainsState.first { !it.isSearching && it.searchError != null }
        assertTrue(failed.searchResults.isEmpty())
        assertNotNull(failed.searchError)

        // clearSearch resets query, error, results, and searching flag
        viewModel.clearSearch()
        val cleared = viewModel.mountainsState.value
        assertEquals("", cleared.searchQuery)
        assertFalse(cleared.isSearching)
        assertTrue(cleared.searchResults.isEmpty())
        assertNull(cleared.searchError)
    }

    @Test
    fun openPointForecastRoutesCuratedToResortAndNonCuratedToPointEndpoint() = runTest {
        Dispatchers.setMain(UnconfinedTestDispatcher(testScheduler))
        val requestedPaths = CopyOnWriteArrayList<String>()
        val okHttp = okHttpFromHandler { req ->
            requestedPaths.add(req.url.encodedPath)
            when (req.url.encodedPath) {
                "/v1/resorts/alta/forecast" -> 200 to loadFixture("forecast-alta-enriched.json")
                "/v1/forecast/point" -> 200 to loadFixture("forecast-alta.json")
                else -> 404 to "{}"
            }
        }
        val viewModel = makeViewModel(okHttp = okHttp)

        val curatedLocation = SearchLocationResult(
            slug = "alta",
            name = "Alta",
            region = "Wasatch",
            country = "US",
            latitude = 40.588,
            longitude = -111.638,
            elevationM = 3370.0,
            timezone = "America/Denver",
            isCurated = true,
        )
        viewModel.openPointForecast(curatedLocation)
        val curatedState = viewModel.forecastState.first { !it.isLoading && it.forecast != null }
        assertEquals("alta", curatedState.selectedResortSlug)
        assertNull(curatedState.selectedPointLocation)
        assertTrue("/v1/resorts/alta/forecast" in requestedPaths)

        val peakLocation = SearchLocationResult(
            slug = null,
            name = "Mount Hood",
            region = "Oregon",
            country = "US",
            latitude = 45.373,
            longitude = -121.696,
            elevationM = 3429.0,
            timezone = "America/Los_Angeles",
            isCurated = false,
        )
        viewModel.openPointForecast(peakLocation)
        val pointState = viewModel.forecastState.first {
            !it.isLoading && it.selectedPointLocation == peakLocation && it.forecast != null
        }
        assertNull(pointState.selectedResortSlug)
        assertEquals(peakLocation, pointState.selectedPointLocation)
        assertTrue("/v1/forecast/point" in requestedPaths)
    }

    @Test
    fun refreshForecastReloadsActiveTargetAndFallsBackToCacheWhenOffline() = runTest {
        Dispatchers.setMain(UnconfinedTestDispatcher(testScheduler))
        val forecastCalls = AtomicInteger(0)
        val forecastShouldFail = AtomicBoolean(false)

        val okHttp = okHttpFromHandler { req ->
            if (req.url.encodedPath == "/v1/resorts/alta/forecast") {
                forecastCalls.incrementAndGet()
                if (forecastShouldFail.get()) {
                    500 to """{"error":"offline"}"""
                } else {
                    200 to loadFixture("forecast-alta-enriched.json")
                }
            } else {
                404 to "{}"
            }
        }

        val viewModel = makeViewModel(okHttp = okHttp)
        viewModel.openResortForecast("alta")
        val loaded = viewModel.forecastState.first { !it.isLoading && it.forecast != null }
        assertFalse(loaded.isShowingCachedData)
        assertEquals(1, forecastCalls.get())

        // Refresh while online reloads forecast
        viewModel.refreshForecast()
        val refreshedOnline = viewModel.forecastState.first { !it.isRefreshing && forecastCalls.get() == 2 }
        assertNotNull(refreshedOnline.forecast)
        assertFalse(refreshedOnline.isShowingCachedData)

        // Refresh while offline falls back to cached forecast with offline banner flag
        forecastShouldFail.set(true)
        viewModel.refreshForecast()
        val refreshedOffline = viewModel.forecastState.first { !it.isRefreshing && it.isShowingCachedData }
        assertNotNull(refreshedOffline.forecast)
        assertTrue(refreshedOffline.isShowingCachedData)
        assertNull(refreshedOffline.errorMessage)
        assertEquals(3, forecastCalls.get())
    }

    @Test
    fun refreshForecastAfterInitialFailureEntersLoadingState() = runTest {
        Dispatchers.setMain(UnconfinedTestDispatcher(testScheduler))
        val gate = CountDownLatch(1)
        val shouldFail = AtomicBoolean(true)

        val okHttp = OkHttpClient.Builder()
            .addInterceptor { chain ->
                val req = chain.request()
                if (req.url.encodedPath == "/v1/resorts/alta/forecast") {
                    if (shouldFail.get()) {
                        Response.Builder()
                            .request(req)
                            .protocol(Protocol.HTTP_1_1)
                            .code(503)
                            .message("Error")
                            .body("{}".toResponseBody("application/json".toMediaType()))
                            .build()
                    } else {
                        gate.await(3, TimeUnit.SECONDS)
                        Response.Builder()
                            .request(req)
                            .protocol(Protocol.HTTP_1_1)
                            .code(200)
                            .message("OK")
                            .body(loadFixture("forecast-alta-enriched.json").toResponseBody("application/json".toMediaType()))
                            .build()
                    }
                } else {
                    Response.Builder()
                        .request(req)
                        .protocol(Protocol.HTTP_1_1)
                        .code(404)
                        .message("Not Found")
                        .body("{}".toResponseBody("application/json".toMediaType()))
                        .build()
                }
            }
            .build()

        val viewModel = makeViewModel(okHttp = okHttp)
        viewModel.openResortForecast("alta")
        val failed = viewModel.forecastState.first { !it.isLoading && it.errorMessage != null }
        assertNull(failed.forecast)

        shouldFail.set(false)
        viewModel.refreshForecast()
        val retrying = viewModel.forecastState.value
        assertTrue("Retry with null forecast should set isLoading = true", retrying.isLoading)
        assertFalse("Retry with null forecast should not set isRefreshing = true", retrying.isRefreshing)

        gate.countDown()
        val recovered = viewModel.forecastState.first { !it.isLoading && it.forecast != null }
        assertEquals("alta", recovered.forecast?.resortSlug)
        assertNull(recovered.errorMessage)
    }
}
