package com.biermancollective.cirque

import android.app.Application
import androidx.test.core.app.ApplicationProvider
import com.biermancollective.cirque.data.CirqueApiClient
import com.biermancollective.cirque.data.CirquePreferences
import com.biermancollective.cirque.data.ForecastDiskCache
import com.biermancollective.cirque.model.ElevationBandKey
import com.biermancollective.cirque.model.SeasonMode
import com.biermancollective.cirque.ui.CirqueViewModel
import com.biermancollective.cirque.ui.CompareSort
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.test.setMain
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import java.io.File

@OptIn(ExperimentalCoroutinesApi::class)
@RunWith(RobolectricTestRunner::class)
class CirqueViewModelTest {
    private val testDispatcher = kotlinx.coroutines.test.UnconfinedTestDispatcher()

    private fun loadFixture(name: String): String {
        val candidates = listOf(
            File("../../packages/contracts/fixtures/$name"),
            File("../../../packages/contracts/fixtures/$name"),
            File("packages/contracts/fixtures/$name"),
        )
        return candidates.first { it.exists() }.readText()
    }

    private fun makeViewModel(routes: Map<String, Pair<Int, String>>): CirqueViewModel {
        val okHttp = OkHttpClient.Builder()
            .addInterceptor { chain ->
                val req = chain.request()
                val path = req.url.encodedPath
                val (code, body) = routes[path] ?: (404 to """{"error":"Not found"}""")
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
        return CirqueViewModel(
            application = app,
            apiClient = CirqueApiClient(baseUrl = "https://api.cirque.test/v1", client = okHttp),
            preferences = CirquePreferences(app),
            diskCache = ForecastDiskCache(app),
            autoLoad = false,
        )
    }

    @Before
    fun setUp() {
        Dispatchers.setMain(testDispatcher)
    }

    @After
    fun tearDown() {
        Dispatchers.resetMain()
    }

    @Test
    fun loadsForecastAndIsolatesAlertsFailure() = runBlocking {
        val viewModel = makeViewModel(
            mapOf(
                "/v1/resorts/alta/forecast" to (200 to loadFixture("forecast-alta-enriched.json")),
                "/v1/resorts/alta/observations" to (500 to """{"error":"obs down"}"""),
                "/v1/resorts/alta/alerts" to (500 to """{"error":"alerts down"}"""),
            ),
        )

        viewModel.openResortForecast("alta")
        withTimeout(5_000) {
            while (viewModel.forecastState.value.isLoading || viewModel.forecastState.value.forecast == null) {
                delay(20)
            }
        }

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
    fun loadsCompareAndUpdatesSortAndSeasonMode() = runBlocking {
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
        withTimeout(5_000) {
            while (viewModel.compareState.value.isLoading || viewModel.compareState.value.items.isEmpty()) {
                delay(20)
            }
        }

        assertEquals(1, viewModel.compareState.value.items.size)
        viewModel.setCompareSort(CompareSort.POWDER_SCORE)
        assertEquals(CompareSort.POWDER_SCORE, viewModel.compareState.value.sortBy)

        viewModel.setSeasonMode(SeasonMode.SUMMER)
        withTimeout(5_000) {
            while (viewModel.seasonMode.value != SeasonMode.SUMMER) {
                delay(20)
            }
        }
        assertEquals(SeasonMode.SUMMER, viewModel.seasonMode.value)
        assertTrue(viewModel.compareState.value.errorMessage == null)
    }
}
