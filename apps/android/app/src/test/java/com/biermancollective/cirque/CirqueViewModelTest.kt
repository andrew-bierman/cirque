package com.biermancollective.cirque

import android.app.Application
import androidx.datastore.preferences.core.PreferenceDataStoreFactory
import androidx.test.core.app.ApplicationProvider
import com.biermancollective.cirque.data.CirqueApiClient
import com.biermancollective.cirque.data.CirquePreferences
import com.biermancollective.cirque.data.ForecastDiskCache
import com.biermancollective.cirque.model.ElevationBandKey
import com.biermancollective.cirque.model.SeasonMode
import com.biermancollective.cirque.ui.CirqueViewModel
import com.biermancollective.cirque.ui.CompareSort
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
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
import java.nio.file.Files
import java.util.UUID
import java.util.concurrent.AbstractExecutorService
import java.util.concurrent.TimeUnit

@OptIn(ExperimentalCoroutinesApi::class)
@RunWith(RobolectricTestRunner::class)
class CirqueViewModelTest {
    private val testDispatcher = StandardTestDispatcher()
    private lateinit var tempDir: File
    private lateinit var dataStoreScope: CoroutineScope

    private fun loadFixture(name: String): String {
        val candidates = listOf(
            File("../../packages/contracts/fixtures/$name"),
            File("../../../packages/contracts/fixtures/$name"),
            File("packages/contracts/fixtures/$name"),
        )
        return candidates.first { it.exists() }.readText()
    }

    private class DirectExecutorService : AbstractExecutorService() {
        private var shutdown = false
        override fun shutdown() { shutdown = true }
        override fun shutdownNow(): MutableList<Runnable> {
            shutdown = true
            return mutableListOf()
        }
        override fun isShutdown(): Boolean = shutdown
        override fun isTerminated(): Boolean = shutdown
        override fun awaitTermination(timeout: Long, unit: TimeUnit): Boolean = true
        override fun execute(command: Runnable) { command.run() }
    }

    private fun makeViewModel(
        routes: Map<String, Pair<Int, String>>,
        routeHandler: ((String, String?) -> Pair<Int, String>)? = null,
    ): CirqueViewModel {
        val okHttp = OkHttpClient.Builder()
            .dispatcher(okhttp3.Dispatcher(DirectExecutorService()))
            .addInterceptor { chain ->
                val req = chain.request()
                val path = req.url.encodedPath
                val query = req.url.encodedQuery
                val (code, body) = routeHandler?.invoke(path, query)
                    ?: routes[path]
                    ?: (404 to """{"error":"Not found"}""")
                Response.Builder()
                    .request(req)
                    .protocol(Protocol.HTTP_1_1)
                    .code(code)
                    .message("OK")
                    .body(body.toResponseBody("application/json".toMediaType()))
                    .build()
            }
            .build()
        val app = ApplicationProvider.getApplicationContext<Application>()
        val dataStore = PreferenceDataStoreFactory.create(
            scope = dataStoreScope,
            produceFile = { File(tempDir, "prefs_${UUID.randomUUID()}.preferences_pb") },
        )
        val cacheDir = File(tempDir, "cache_${UUID.randomUUID()}")
        return CirqueViewModel(
            application = app,
            apiClient = CirqueApiClient(baseUrl = "https://api.cirque.test/v1", client = okHttp),
            preferences = CirquePreferences(dataStore),
            diskCache = ForecastDiskCache(cacheDir = cacheDir, ioDispatcher = testDispatcher),
            autoLoad = false,
        )
    }

    @Before
    fun setUp() {
        Dispatchers.setMain(testDispatcher)
        tempDir = Files.createTempDirectory("cirque-vm-test").toFile()
        dataStoreScope = CoroutineScope(testDispatcher + SupervisorJob())
    }

    @After
    fun tearDown() {
        dataStoreScope.cancel()
        tempDir.deleteRecursively()
        Dispatchers.resetMain()
    }

    @Test
    fun loadsForecastAndIsolatesAlertsFailure() = runTest(testDispatcher) {
        val viewModel = makeViewModel(
            mapOf(
                "/v1/resorts/alta/forecast" to (200 to loadFixture("forecast-alta-enriched.json")),
                "/v1/resorts/alta/observations" to (500 to """{"error":"obs down"}"""),
                "/v1/resorts/alta/alerts" to (500 to """{"error":"alerts down"}"""),
            ),
        )

        viewModel.openResortForecast("alta")
        advanceUntilIdle()

        val state = viewModel.forecastState.value
        assertEquals("alta", state.selectedResortSlug)
        assertNotNull(state.forecast)
        assertNull(state.observations)
        assertNull(state.alerts)
        assertNull(state.errorMessage)

        viewModel.selectElevationBand(ElevationBandKey.SUMMIT)
        assertEquals(ElevationBandKey.SUMMIT, viewModel.forecastState.value.selectedBand)
    }

    @Test
    fun loadsCompareAndUpdatesSortAndSeasonMode() = runTest(testDispatcher) {
        val viewModel = makeViewModel(
            mapOf(
                "/v1/compare" to (
                    200 to """
                        [
                          {
                            "slug": "alta",
                            "name": "Alta",
                            "region": "Utah",
                            "country": "US",
                            "midElevationM": 2895.0,
                            "snow24h": { "p10Cm": 10.0, "p50Cm": 15.0, "p90Cm": 22.0 },
                            "snow48h": { "p10Cm": 18.0, "p50Cm": 24.0, "p90Cm": 32.0 },
                            "snow7d": { "p10Cm": 30.0, "p50Cm": 40.0, "p90Cm": 55.0 },
                            "avgSlr24h": 14.0,
                            "snowQuality": "blower",
                            "powderScore": 8.9,
                            "confidencePct": 85.0,
                            "currentTempC": -7.0,
                            "windHoldRisk": "low"
                          }
                        ]
                    """.trimIndent()
                ),
            ),
        )

        viewModel.loadCompare(isRefresh = false)
        advanceUntilIdle()

        assertEquals(1, viewModel.compareState.value.items.size)
        viewModel.setCompareSort(CompareSort.POWDER_SCORE)
        assertEquals(CompareSort.POWDER_SCORE, viewModel.compareState.value.sortBy)

        viewModel.setSeasonMode(SeasonMode.SUMMER)
        advanceUntilIdle()

        assertEquals(SeasonMode.SUMMER, viewModel.seasonMode.value)
        assertNull(viewModel.compareState.value.errorMessage)
    }

    @Test
    fun searchSetsIsSearchingImmediatelyAndSurfacesOfflineFallback() = runTest(testDispatcher) {
        val viewModel = makeViewModel(
            mapOf(
                "/v1/resorts" to (200 to loadFixture("resorts.json")),
                "/v1/dashboard" to (200 to loadFixture("dashboard.json")),
                "/v1/resorts/search" to (500 to """{"error":"search down"}"""),
            ),
        )

        viewModel.loadMountains(isRefresh = false)
        advanceUntilIdle()

        viewModel.onSearchQueryChange("alta")
        assertTrue(viewModel.mountainsState.value.isSearching)
        assertNull(viewModel.mountainsState.value.searchError)

        advanceTimeBy(300)
        advanceUntilIdle()

        val state = viewModel.mountainsState.value
        assertFalse(state.isSearching)
        assertTrue(state.searchResults.any { it.slug == "alta" })
        assertNotNull(state.searchError)

        viewModel.clearSearch()
        assertEquals("", viewModel.mountainsState.value.searchQuery)
        assertTrue(viewModel.mountainsState.value.searchResults.isEmpty())
        assertNull(viewModel.mountainsState.value.searchError)
    }

    @Test
    fun loadMountainsPartialDashboardFailurePreservesExistingDashboard() = runTest(testDispatcher) {
        var dashboardFails = false
        val resortsJson = loadFixture("resorts.json")
        val dashboardJson = loadFixture("dashboard.json")

        val viewModel = makeViewModel(emptyMap()) { path, _ ->
            when (path) {
                "/v1/resorts" -> 200 to resortsJson
                "/v1/dashboard" -> if (dashboardFails) 500 to """{"error":"down"}""" else 200 to dashboardJson
                else -> 404 to """{"error":"not found"}"""
            }
        }

        viewModel.loadMountains(isRefresh = false)
        advanceUntilIdle()
        assertNotNull(viewModel.mountainsState.value.dashboard)

        dashboardFails = true
        viewModel.loadMountains(isRefresh = true)
        advanceUntilIdle()

        assertNotNull(viewModel.mountainsState.value.dashboard)
        assertFalse(viewModel.mountainsState.value.isRefreshing)
    }

    @Test
    fun loadAccuracyPartialFailurePreservesExistingLiveSummary() = runTest(testDispatcher) {
        var liveFails = false
        val liveJson = loadFixture("live-verification-summary.json")
        val scorecardJson = loadFixture("accuracy-scorecard.json")

        val viewModel = makeViewModel(emptyMap()) { path, _ ->
            when (path) {
                "/v1/accuracy/live-summary" -> if (liveFails) 500 to """{"error":"down"}""" else 200 to liveJson
                "/v1/accuracy" -> 200 to scorecardJson
                else -> 404 to """{"error":"not found"}"""
            }
        }

        viewModel.loadAccuracy(isRefresh = false)
        advanceUntilIdle()
        assertNotNull(viewModel.accuracyState.value.liveSummary)
        assertNotNull(viewModel.accuracyState.value.scorecard)

        liveFails = true
        viewModel.loadAccuracy(isRefresh = true)
        advanceUntilIdle()

        assertNotNull(viewModel.accuracyState.value.liveSummary)
        assertNotNull(viewModel.accuracyState.value.scorecard)
        assertFalse(viewModel.accuracyState.value.isRefreshing)
    }

    @Test
    fun compareSavedOnlyFiltersOfflineFallbackAndReactsToSavedResorts() = runTest(testDispatcher) {
        val viewModel = makeViewModel(
            mapOf(
                "/v1/resorts" to (200 to loadFixture("resorts.json")),
                "/v1/dashboard" to (200 to loadFixture("dashboard.json")),
                "/v1/compare" to (500 to """{"error":"compare down"}"""),
            ),
        )

        viewModel.loadMountains(isRefresh = false)
        advanceUntilIdle()

        val firstLeaderSlug = viewModel.mountainsState.value.dashboard!!.leaders.first().slug
        viewModel.toggleSavedResort(firstLeaderSlug)
        advanceUntilIdle()

        viewModel.setCompareSavedOnly(true)
        advanceUntilIdle()

        val filteredItems = viewModel.compareState.value.items
        assertTrue(filteredItems.all { it.slug == firstLeaderSlug })

        viewModel.toggleSavedResort(firstLeaderSlug)
        advanceUntilIdle()

        assertTrue(viewModel.compareState.value.items.isEmpty())
    }
}
