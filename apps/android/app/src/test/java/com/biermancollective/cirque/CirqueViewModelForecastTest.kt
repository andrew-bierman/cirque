package com.biermancollective.cirque

import com.biermancollective.cirque.data.CirqueApiClient
import com.biermancollective.cirque.model.ForecastResponse
import com.biermancollective.cirque.ui.ForecastUiState
import com.biermancollective.cirque.ui.activeAlerts
import com.biermancollective.cirque.ui.alertsMessage
import com.biermancollective.cirque.ui.forecastStatus
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestCoroutineScheduler
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import kotlinx.serialization.encodeToString
import okhttp3.OkHttpClient
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import java.io.File
import java.time.Instant
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicBoolean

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
                "/v1/resorts/alta/track-record" -> 200 to loadFixture("track-record-alta.json")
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
                "/v1/resorts/alta/track-record",
                "/v1/travel/corridors/little-cottonwood-canyon",
            ),
            requestedPaths.toSet(),
        )
        assertEquals(5, requestedPaths.size)

        val travel = state.travelCorridor
        assertNotNull(travel)
        assertEquals("little-cottonwood-canyon", travel!!.corridor.id)
        assertEquals("SR-210 Up Canyon", travel.road.observations.single().segment)

        assertEquals("766", state.observations?.stations?.single()?.stationId)
        assertEquals("Winter Storm Warning", state.alerts?.alerts?.single()?.event)
        assertEquals("3 of 4 snow days landed in the forecast range.", state.trackRecord?.headline)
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
                "/v1/resorts/jackson-hole/track-record",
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
        assertTrue(state.hasTravelFailed)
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

    /** Alta's forecast answers with [forecast]; every other path waits for the gate, then fails. */
    private fun stalledExtrasClient(gate: RequestGate, forecast: () -> Pair<Int, String>): OkHttpClient =
        OkHttpClient.Builder()
            .addInterceptor { chain ->
                val req = chain.request()
                if (req.url.encodedPath == "/v1/resorts/alta/forecast") {
                    val (code, body) = forecast()
                    jsonResponse(req, code, body)
                } else {
                    gate.hold(chain) { jsonResponse(req, 500, "{}") }
                }
            }
            .build()

    @Test
    fun slowExtrasDoNotDelayTheForecastAndSayNothingAboutAlertsUntilTheyAnswer() = runTest {
        Dispatchers.setMain(UnconfinedTestDispatcher(testScheduler))
        val gate = RequestGate()
        val okHttp = stalledExtrasClient(gate) { 200 to loadFixture("forecast-alta.json") }
        val viewModel = makeViewModel(okHttp = okHttp)
        val now = System.currentTimeMillis()

        try {
            viewModel.openResortForecast("alta")
            val shown = viewModel.forecastState.first { it.forecast != null }
            assertFalse(shown.isShowingCachedData)
            assertNull(shown.alertsMessage(now))
            assertFalse(shown.haveAlertsFailed)

            gate.release.countDown()
            val settled = viewModel.forecastState.first { !it.isLoading }
            assertNotNull(settled.forecast)
            assertEquals("Weather alerts could not be checked.", settled.alertsMessage(now))
            assertTrue(settled.haveObservationsFailed)
            assertTrue(settled.hasTrackRecordFailed)
        } finally {
            gate.release.countDown()
        }
    }

    @Test
    fun savedForecastShowsWithItsAgeWhileLoadingThenGivesWayToTheFreshOne() = runTest {
        Dispatchers.setMain(UnconfinedTestDispatcher(testScheduler))
        val gate = RequestGate()
        val diskCache = makeDiskCache()
        val saved = CirqueApiClient.json.decodeFromString<ForecastResponse>(loadFixture("forecast-alta.json"))
        diskCache.saveForecast("alta", saved)
        val viewModel = makeViewModel(okHttp = gatedAltaClient(gate, altaCode = 200), diskCache = diskCache)

        try {
            viewModel.openResortForecast("alta")
            val early = viewModel.forecastState.first { it.forecast != null }
            assertEquals(saved, early.forecast)
            // Made 2026-12-10T03:00Z, seven hours before.
            val now = Instant.parse("2026-12-10T10:00:00Z").toEpochMilli()
            val status = early.forecastStatus(now)
            assertEquals("Saved forecast, updating now.", status?.warning)
            assertEquals("Made 8:00 PM MST (7 h ago)", status?.madeLabel)

            gate.release.countDown()
            val fresh = viewModel.forecastState.first { !it.isLoading }
            assertFalse(fresh.isShowingCachedData)
            assertTrue("Expected the live forecast", fresh.forecast != saved)
            assertEquals(fresh.forecast, diskCache.loadForecast("alta")?.data)
        } finally {
            gate.release.countDown()
        }
    }

    @Test
    fun anInventedForecastIsNeverShownSavedOrReadBack() = runTest {
        Dispatchers.setMain(UnconfinedTestDispatcher(testScheduler))
        val diskCache = makeDiskCache()
        val real = CirqueApiClient.json.decodeFromString<ForecastResponse>(loadFixture("forecast-alta.json"))
        val invented = real.copy(provenance = real.provenance.copy(cacheStatus = "fallback"))
        // Saved by an earlier version of the app.
        diskCache.saveForecast("alta", invented)
        assertNull(diskCache.loadForecast("alta"))
        val viewModel = makeViewModel(
            okHttp = okHttpFromHandler { req ->
                if (req.url.encodedPath == "/v1/resorts/alta/forecast") {
                    200 to CirqueApiClient.json.encodeToString(invented)
                } else {
                    404 to "{}"
                }
            },
            diskCache = diskCache,
        )

        viewModel.openResortForecast("alta")
        val state = viewModel.forecastState.first { !it.isLoading }

        assertNull(state.forecast)
        assertTrue(state.areModelsDown)
        assertEquals("Weather models could not be reached.", state.errorMessage)
    }

    @Test
    fun anAnswerWithoutAForecastIsNotCalledOffline() = runTest {
        Dispatchers.setMain(UnconfinedTestDispatcher(testScheduler))
        val diskCache = makeDiskCache()
        diskCache.saveForecast(
            "alta",
            CirqueApiClient.json.decodeFromString<ForecastResponse>(loadFixture("forecast-alta.json")),
        )
        val viewModel = makeViewModel(
            okHttp = okHttpFromHandler { req ->
                if (req.url.encodedPath == "/v1/resorts/alta/forecast") {
                    503 to """{"error":"forecast_unavailable","message":"No current forecast."}"""
                } else {
                    404 to "{}"
                }
            },
            diskCache = diskCache,
        )

        viewModel.openResortForecast("alta")
        val state = viewModel.forecastState.first { !it.isLoading }

        assertFalse(state.isOffline)
        assertEquals("Weather models could not be reached.", state.forecastStatus(0)?.warning)
    }

    @Test
    fun retryLoadsOnlyTheTrackRecord() = runTest {
        Dispatchers.setMain(UnconfinedTestDispatcher(testScheduler))
        val requestedPaths = CopyOnWriteArrayList<String>()
        val shouldFail = AtomicBoolean(true)
        val okHttp = okHttpFromHandler { req ->
            requestedPaths.add(req.url.encodedPath)
            when (req.url.encodedPath) {
                "/v1/resorts/alta/forecast" -> 200 to loadFixture("forecast-alta.json")
                "/v1/resorts/alta/track-record" ->
                    if (shouldFail.get()) 500 to "{}" else 200 to loadFixture("track-record-alta.json")
                else -> 404 to "{}"
            }
        }
        val viewModel = makeViewModel(okHttp = okHttp)
        viewModel.openResortForecast("alta")
        assertTrue(viewModel.forecastState.first { !it.isLoading }.hasTrackRecordFailed)

        requestedPaths.clear()
        shouldFail.set(false)
        viewModel.retryTrackRecord()
        val state = viewModel.forecastState.first { it.trackRecord != null }

        assertFalse(state.hasTrackRecordFailed)
        assertEquals(listOf("/v1/resorts/alta/track-record"), requestedPaths.toList())
    }

    @Test
    fun aFailedRefreshKeepsKnownAlertsAndSaysWhatCouldNotBeChecked() = runTest {
        Dispatchers.setMain(UnconfinedTestDispatcher(testScheduler))
        val isDown = AtomicBoolean(false)
        val okHttp = okHttpFromHandler { req ->
            when {
                isDown.get() -> 500 to "{}"
                req.url.encodedPath == "/v1/resorts/alta/forecast" -> 200 to loadFixture("forecast-alta.json")
                req.url.encodedPath == "/v1/resorts/alta/alerts" -> 200 to alertsJson
                req.url.encodedPath == "/v1/resorts/alta/observations" -> 200 to observationsJson
                req.url.encodedPath == "/v1/resorts/alta/track-record" -> 200 to loadFixture("track-record-alta.json")
                req.url.encodedPath == "/v1/travel/corridors/little-cottonwood-canyon" ->
                    200 to loadFixture("travel-corridor-lcc.json")
                else -> 404 to "{}"
            }
        }
        val viewModel = makeViewModel(okHttp = okHttp)
        viewModel.openResortForecast("alta")
        val loaded = viewModel.forecastState.first { !it.isLoading }
        assertNotNull(loaded.travelCorridor)
        assertFalse(loaded.hasTravelFailed)

        isDown.set(true)
        viewModel.refreshForecast()
        val state = viewModel.forecastState.first { !it.isRefreshing && it.hasTravelFailed && it.haveAlertsFailed }

        val beforeItExpires = Instant.parse("2026-12-20T11:00:00Z").toEpochMilli()
        assertEquals(listOf("alert-1"), state.activeAlerts(beforeItExpires).map { it.id })
        assertTrue(state.alertsMessage(beforeItExpires).orEmpty().startsWith("Weather alerts could not be checked."))
        assertEquals(loaded.forecast, state.forecast)
        assertTrue(state.isShowingCachedData)
        // An old road status has no age on screen, so it goes.
        assertNull(state.travelCorridor)
    }

    @Test
    fun aSlowDiskReadNeverReplacesTheFreshForecast() = runTest {
        Dispatchers.setMain(UnconfinedTestDispatcher(testScheduler))
        val cacheDir = File(tempDir, "slow_cache")
        val fresh = CirqueApiClient.json.decodeFromString<ForecastResponse>(loadFixture("forecast-alta.json"))
        makeDiskCache(cacheDir).saveForecast("alta", fresh.copy(resortName = "Saved copy"))
        // Nothing is read until this scheduler is told to run.
        val disk = TestCoroutineScheduler()
        val viewModel = makeViewModel(
            okHttp = okHttpFromHandler { req ->
                if (req.url.encodedPath == "/v1/resorts/alta/forecast") {
                    200 to loadFixture("forecast-alta.json")
                } else {
                    404 to "{}"
                }
            },
            diskCache = makeDiskCache(cacheDir, ioDispatcher = StandardTestDispatcher(disk)),
        )

        viewModel.openResortForecast("alta")
        assertEquals(fresh, viewModel.forecastState.first { it.forecast != null }.forecast)
        // Each pass reads and writes what is waiting for the disk.
        val hasSettled = awaitCondition {
            disk.advanceUntilIdle()
            !viewModel.forecastState.value.isLoading
        }
        assertTrue("The load should finish", hasSettled)

        val settled = viewModel.forecastState.value
        assertEquals(fresh, settled.forecast)
        assertFalse(settled.isShowingCachedData)
    }
}
