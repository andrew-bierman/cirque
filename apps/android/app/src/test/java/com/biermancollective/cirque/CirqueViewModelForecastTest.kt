package com.biermancollective.cirque

import com.biermancollective.cirque.data.CirqueApiClient
import com.biermancollective.cirque.model.ForecastResponse
import com.biermancollective.cirque.ui.ForecastUiState
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import okhttp3.OkHttpClient
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import java.util.concurrent.CopyOnWriteArrayList

@OptIn(ExperimentalCoroutinesApi::class)
@RunWith(RobolectricTestRunner::class)
class CirqueViewModelForecastTest : CirqueViewModelTestBase() {
    private val observationsJson = """
        {
          "resortSlug": "alta",
          "resortName": "Alta",
          "stations": [
            {
              "stationId": "766",
              "stationName": "Snowbird",
              "network": "SNOTEL",
              "elevationM": 2938.0,
              "observedAt": "2026-12-19T12:00:00Z",
              "snowDepthCm": 180.0,
              "sweMm": 390.0,
              "snow24hCm": 16.0,
              "snow72hCm": 34.0,
              "tempC": -7.0
            }
          ],
          "updatedAt": "2026-12-19T12:05:00Z"
        }
    """.trimIndent()

    private val alertsJson = """
        {
          "resortSlug": "alta",
          "resortName": "Alta",
          "alerts": [
            {
              "id": "alert-1",
              "event": "Winter Storm Warning",
              "severity": "severe",
              "headline": "Heavy snow",
              "description": "12-18 inches expected.",
              "startsAt": "2026-12-19T12:00:00Z",
              "expiresAt": "2026-12-20T12:00:00Z",
              "source": "NWS"
            }
          ],
          "updatedAt": "2026-12-19T12:00:00Z"
        }
    """.trimIndent()

    /**
     * Holds the Alta forecast request open until the gate is released, then answers it
     * with [altaCode]. Jackson Hole answers immediately; everything else is a 404.
     */
    private fun gatedAltaClient(gate: RequestGate, altaCode: Int): OkHttpClient =
        OkHttpClient.Builder()
            .addInterceptor { chain ->
                val req = chain.request()
                when (req.url.encodedPath) {
                    "/v1/resorts/alta/forecast" -> gate.hold(chain) {
                        if (altaCode == 200) {
                            jsonResponse(req, 200, loadFixture("forecast-alta-enriched.json"))
                        } else {
                            jsonResponse(req, altaCode, """{"error":"alta down"}""")
                        }
                    }
                    "/v1/resorts/jackson-hole/forecast" -> jsonResponse(req, 200, forecastJsonFor("jackson-hole"))
                    else -> jsonResponse(req, 404, "{}")
                }
            }
            .build()

    @Test
    fun lateResponseForPreviousResortNeverReplacesTheNewerSelection() = runTest {
        Dispatchers.setMain(UnconfinedTestDispatcher(testScheduler))
        val gate = RequestGate()
        val okHttp = gatedAltaClient(gate, altaCode = 200)
        val diskCache = makeDiskCache()
        val viewModel = makeViewModel(okHttp = okHttp, diskCache = diskCache)

        try {
            viewModel.openResortForecast("alta")
            assertTrue("Expected the Alta forecast request to start", awaitLatch(gate.started))

            viewModel.openResortForecast("jackson-hole")
            val loaded = viewModel.forecastState.first { !it.isLoading && it.forecast != null }
            assertEquals("jackson-hole", loaded.selectedResortSlug)
            assertEquals("jackson-hole", loaded.forecast?.resortSlug)

            gate.release.countDown()
            assertTrue("Expected the Alta request to finish", awaitLatch(gate.finished))
            assertTrue("Expected OkHttp to settle", awaitHttpIdle(okHttp))
            // OkHttp never delivers a cancelled call, so this is what keeps the late response out.
            assertTrue("Expected the stale Alta call to be cancelled", gate.canceledWhenReleased.get())

            val settled = viewModel.forecastState.value
            assertEquals("jackson-hole", settled.selectedResortSlug)
            assertEquals("jackson-hole", settled.forecast?.resortSlug)
            assertFalse(settled.isLoading)
            assertNull(settled.errorMessage)
            assertNotNull(diskCache.loadForecast("jackson-hole"))
            assertNull("A dropped response must not be cached either", diskCache.loadForecast("alta"))
        } finally {
            gate.release.countDown()
        }
    }

    @Test
    fun lateFailureForPreviousResortDoesNotLandOnTheNewerSelection() = runTest {
        Dispatchers.setMain(UnconfinedTestDispatcher(testScheduler))
        val gate = RequestGate()
        val okHttp = gatedAltaClient(gate, altaCode = 500)
        val viewModel = makeViewModel(okHttp = okHttp)

        try {
            viewModel.openResortForecast("alta")
            assertTrue("Expected the Alta forecast request to start", awaitLatch(gate.started))

            viewModel.openResortForecast("jackson-hole")
            viewModel.forecastState.first { !it.isLoading && it.forecast != null }

            gate.release.countDown()
            assertTrue("Expected the Alta request to finish", awaitLatch(gate.finished))
            assertTrue("Expected OkHttp to settle", awaitHttpIdle(okHttp))
            // OkHttp never delivers a cancelled call, so this is what keeps the late response out.
            assertTrue("Expected the stale Alta call to be cancelled", gate.canceledWhenReleased.get())

            val settled = viewModel.forecastState.value
            assertEquals("jackson-hole", settled.selectedResortSlug)
            assertEquals("jackson-hole", settled.forecast?.resortSlug)
            assertNull("Alta's failure must not surface on Jackson Hole", settled.errorMessage)
            assertFalse(settled.isShowingCachedData)
            assertFalse(settled.isLoading)
        } finally {
            gate.release.countDown()
        }
    }

    @Test
    fun cancelForecastLoadDropsTheInFlightResponse() = runTest {
        Dispatchers.setMain(UnconfinedTestDispatcher(testScheduler))
        val gate = RequestGate()
        val okHttp = gatedAltaClient(gate, altaCode = 200)
        val diskCache = makeDiskCache()
        val viewModel = makeViewModel(okHttp = okHttp, diskCache = diskCache)

        try {
            viewModel.openResortForecast("alta")
            assertTrue("Expected the Alta forecast request to start", awaitLatch(gate.started))

            viewModel.cancelForecastLoad()
            gate.release.countDown()
            assertTrue("Expected the Alta request to finish", awaitLatch(gate.finished))
            assertTrue("Expected OkHttp to settle", awaitHttpIdle(okHttp))
            // OkHttp never delivers a cancelled call, so this is what keeps the late response out.
            assertTrue("Expected the stale Alta call to be cancelled", gate.canceledWhenReleased.get())

            val settled = viewModel.forecastState.value
            assertEquals("alta", settled.selectedResortSlug)
            assertNull(settled.forecast)
            assertNull(settled.errorMessage)
            assertNull(diskCache.loadForecast("alta"))
            // Questionable: cancelling leaves isLoading = true, so a screen that stays on this state spins forever.
            assertTrue(settled.isLoading)
        } finally {
            gate.release.countDown()
        }
    }

    @Test
    fun cancelledFailureNeverSurfacesAnError() = runTest {
        Dispatchers.setMain(UnconfinedTestDispatcher(testScheduler))
        val gate = RequestGate()
        val okHttp = gatedAltaClient(gate, altaCode = 500)
        val viewModel = makeViewModel(okHttp = okHttp)

        try {
            viewModel.openResortForecast("alta")
            assertTrue("Expected the Alta forecast request to start", awaitLatch(gate.started))

            viewModel.cancelForecastLoad()
            gate.release.countDown()
            assertTrue("Expected the Alta request to finish", awaitLatch(gate.finished))
            assertTrue("Expected OkHttp to settle", awaitHttpIdle(okHttp))
            // OkHttp never delivers a cancelled call, so this is what keeps the late response out.
            assertTrue("Expected the stale Alta call to be cancelled", gate.canceledWhenReleased.get())

            val settled = viewModel.forecastState.value
            assertNull(settled.errorMessage)
            assertNull(settled.forecast)
            assertFalse(settled.isShowingCachedData)
        } finally {
            gate.release.countDown()
        }
    }

    @Test
    fun altaLoadsItsTravelCorridorObservationsAndAlerts() = runTest {
        Dispatchers.setMain(UnconfinedTestDispatcher(testScheduler))
        val requestedPaths = CopyOnWriteArrayList<String>()
        val okHttp = okHttpFromHandler { req ->
            requestedPaths.add(req.url.encodedPath)
            when (req.url.encodedPath) {
                "/v1/resorts/alta/forecast" -> 200 to loadFixture("forecast-alta-enriched.json")
                "/v1/resorts/alta/observations" -> 200 to observationsJson
                "/v1/resorts/alta/alerts" -> 200 to alertsJson
                "/v1/travel/corridors/little-cottonwood-canyon" -> 200 to loadFixture("travel-corridor-lcc.json")
                else -> 404 to "{}"
            }
        }
        val viewModel = makeViewModel(okHttp = okHttp)

        viewModel.openResortForecast("alta")
        val state = viewModel.forecastState.first { !it.isLoading && it.forecast != null }

        assertEquals(
            setOf(
                "/v1/resorts/alta/forecast",
                "/v1/resorts/alta/observations",
                "/v1/resorts/alta/alerts",
                "/v1/travel/corridors/little-cottonwood-canyon",
            ),
            requestedPaths.toSet(),
        )
        assertEquals(4, requestedPaths.size)

        val travel = state.travelCorridor
        assertNotNull(travel)
        assertEquals("little-cottonwood-canyon", travel!!.corridor.id)
        assertEquals("SR-210 Up Canyon", travel.road.observations.single().segment)

        assertEquals("766", state.observations?.stations?.single()?.stationId)
        assertEquals("Winter Storm Warning", state.alerts?.alerts?.single()?.event)
        assertNull(state.errorMessage)
        assertFalse(state.isShowingCachedData)
    }

    @Test
    fun resortWithoutCorridorMappingMakesNoTravelRequest() = runTest {
        Dispatchers.setMain(UnconfinedTestDispatcher(testScheduler))
        val requestedPaths = CopyOnWriteArrayList<String>()
        val okHttp = okHttpFromHandler { req ->
            val path = req.url.encodedPath
            requestedPaths.add(path)
            when {
                path == "/v1/resorts/jackson-hole/forecast" -> 200 to forecastJsonFor("jackson-hole")
                // Any travel request would succeed, so a null corridor below proves none was made.
                path.startsWith("/v1/travel/") -> 200 to loadFixture("travel-corridor-lcc.json")
                else -> 404 to "{}"
            }
        }
        val viewModel = makeViewModel(okHttp = okHttp)

        viewModel.openResortForecast("jackson-hole")
        val state = viewModel.forecastState.first { !it.isLoading && it.forecast != null }

        assertEquals("jackson-hole", state.forecast?.resortSlug)
        assertNull(state.travelCorridor)
        assertEquals(
            setOf(
                "/v1/resorts/jackson-hole/forecast",
                "/v1/resorts/jackson-hole/observations",
                "/v1/resorts/jackson-hole/alerts",
            ),
            requestedPaths.toSet(),
        )
    }

    @Test
    fun travelFailureLeavesTheForecastLoadedWithoutACorridor() = runTest {
        Dispatchers.setMain(UnconfinedTestDispatcher(testScheduler))
        val requestedPaths = CopyOnWriteArrayList<String>()
        val okHttp = okHttpFromHandler { req ->
            requestedPaths.add(req.url.encodedPath)
            when (req.url.encodedPath) {
                "/v1/resorts/alta/forecast" -> 200 to loadFixture("forecast-alta-enriched.json")
                "/v1/resorts/alta/observations" -> 200 to observationsJson
                "/v1/travel/corridors/little-cottonwood-canyon" -> 500 to """{"error":"travel down"}"""
                else -> 404 to "{}"
            }
        }
        val viewModel = makeViewModel(okHttp = okHttp)

        viewModel.openResortForecast("alta")
        val state = viewModel.forecastState.first { !it.isLoading && it.forecast != null }

        assertTrue("/v1/travel/corridors/little-cottonwood-canyon" in requestedPaths)
        assertEquals("alta", state.forecast?.resortSlug)
        assertNull(state.travelCorridor)
        assertEquals(1, state.observations?.stations?.size)
        assertNull(state.errorMessage)
        assertFalse(state.isShowingCachedData)
        assertNull(state.cachedAtEpochMs)
    }

    @Test
    fun coldStartFailureServesTheForecastCachedOnDisk() = runTest {
        Dispatchers.setMain(UnconfinedTestDispatcher(testScheduler))
        val cachedAt = 1_765_000_000_000L
        val diskCache = makeDiskCache(clock = { cachedAt })
        val seeded = CirqueApiClient.json.decodeFromString<ForecastResponse>(loadFixture("forecast-alta.json"))
        diskCache.saveForecast("alta", seeded)

        val viewModel = makeViewModel(
            okHttp = okHttpFromHandler { req ->
                if (req.url.encodedPath == "/v1/resorts/alta/forecast") {
                    500 to """{"error":"offline"}"""
                } else {
                    404 to "{}"
                }
            },
            diskCache = diskCache,
        )

        viewModel.openResortForecast("alta")
        val state = viewModel.forecastState.first { !it.isLoading }

        val forecast = state.forecast
        assertNotNull("Expected the cached forecast on a cold-start failure", forecast)
        assertEquals("alta", forecast!!.resortSlug)
        assertEquals(18.2, forecast.bands.mid.snow24h.p50Cm, 0.001)
        assertTrue(state.isShowingCachedData)
        assertEquals(cachedAt, state.cachedAtEpochMs)
        assertNull(state.errorMessage)
        assertFalse(state.isRefreshing)
    }

    @Test
    fun coldStartFailureWithAnEmptyCacheSurfacesTheError() = runTest {
        Dispatchers.setMain(UnconfinedTestDispatcher(testScheduler))
        val diskCache = makeDiskCache()
        // Another resort's cache entry must not be served for Alta.
        diskCache.saveForecast(
            "snowbird",
            CirqueApiClient.json.decodeFromString<ForecastResponse>(loadFixture("forecast-alta.json")),
        )
        val viewModel = makeViewModel(
            okHttp = okHttpFromHandler { req ->
                if (req.url.encodedPath == "/v1/resorts/alta/forecast") {
                    500 to """{"error":"offline"}"""
                } else {
                    404 to "{}"
                }
            },
            diskCache = diskCache,
        )

        viewModel.openResortForecast("alta")
        val state = viewModel.forecastState.first { !it.isLoading }

        assertNull(state.forecast)
        assertEquals("Cirque weather service is temporarily unavailable (HTTP 500)", state.errorMessage)
        assertFalse(state.isShowingCachedData)
        assertNull(state.cachedAtEpochMs)
        assertEquals("alta", state.selectedResortSlug)
    }

    @Test
    fun refreshForecastWithoutATargetIsANoOp() = runTest {
        Dispatchers.setMain(UnconfinedTestDispatcher(testScheduler))
        val requestedPaths = CopyOnWriteArrayList<String>()
        val okHttp = okHttpFromHandler { req ->
            requestedPaths.add(req.url.encodedPath)
            200 to loadFixture("forecast-alta-enriched.json")
        }
        val viewModel = makeViewModel(okHttp = okHttp)

        viewModel.refreshForecast()

        // A started load flips isLoading synchronously, so the untouched default state proves nothing ran.
        assertEquals(ForecastUiState(), viewModel.forecastState.value)
        assertTrue(awaitHttpIdle(okHttp))
        assertTrue("Expected no requests, saw $requestedPaths", requestedPaths.isEmpty())
        assertEquals(ForecastUiState(), viewModel.forecastState.value)
    }
}
