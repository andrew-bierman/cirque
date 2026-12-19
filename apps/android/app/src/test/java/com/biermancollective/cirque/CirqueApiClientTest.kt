package com.biermancollective.cirque

import com.biermancollective.cirque.data.CirqueApiClient
import com.biermancollective.cirque.data.CirqueApiException
import com.biermancollective.cirque.model.SearchLocationResult
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.test.runTest
import okhttp3.Call
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.io.IOException
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

class CirqueApiClientTest {
    private fun loadFixture(name: String): String {
        val candidates = listOf(
            File("../../packages/contracts/fixtures/$name"),
            File("../../../packages/contracts/fixtures/$name"),
            File("packages/contracts/fixtures/$name"),
        )
        return candidates.first { it.exists() }.readText()
    }

    private fun clientWithRoutes(routes: Map<String, Pair<Int, String>>): CirqueApiClient {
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
        return CirqueApiClient(baseUrl = "https://api.cirque.test/v1", client = okHttp)
    }

    @Test
    fun fetchesResortsDashboardForecastAlertsAndCompare() = runTest {
        val client = clientWithRoutes(
            mapOf(
                "/v1/resorts" to (200 to loadFixture("resorts.json")),
                "/v1/dashboard" to (200 to loadFixture("dashboard.json")),
                "/v1/resorts/alta/forecast" to (200 to loadFixture("forecast-alta-enriched.json")),
                "/v1/resorts/alta/alerts" to (
                    200 to """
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
                ),
                "/v1/compare" to (
                    200 to """
                        [
                          {
                            "slug": "alta",
                            "name": "Alta",
                            "region": "Utah",
                            "country": "US",
                            "midElevationM": 2895.0,
                            "snow24h": { "p10Cm": 15.0, "p50Cm": 22.0, "p90Cm": 30.0 },
                            "snow48h": { "p10Cm": 25.0, "p50Cm": 36.0, "p90Cm": 48.0 },
                            "snow7d": { "p10Cm": 40.0, "p50Cm": 55.0, "p90Cm": 75.0 },
                            "avgSlr24h": 14.0,
                            "snowQuality": "blower",
                            "powderScore": 9.2,
                            "confidencePct": 86.0,
                            "currentTempC": -8.0,
                            "windHoldRisk": "low"
                          }
                        ]
                    """.trimIndent()
                ),
            ),
        )

        val resorts = client.fetchResorts()
        assertTrue(resorts.any { it.slug == "alta" })

        val dashboard = client.fetchDashboard()
        assertTrue(dashboard.totalResortsTracked > 0)

        val forecast = client.fetchForecast("alta")
        assertEquals("alta", forecast.resortSlug)

        val alerts = client.fetchAlerts("alta")
        assertEquals(1, alerts.alerts.size)
        assertEquals("Winter Storm Warning", alerts.alerts[0].event)

        val compare = client.fetchCompare(listOf("alta"))
        assertEquals(1, compare.size)
        assertEquals("alta", compare[0].slug)
    }

    @Test
    fun throwsCirqueApiExceptionOnHttpError() = runTest {
        val client = clientWithRoutes(
            mapOf("/v1/resorts/missing/alerts" to (404 to """{"error":"Not found"}""")),
        )
        var caught: CirqueApiException? = null
        try {
            client.fetchAlerts("missing")
        } catch (e: CirqueApiException) {
            caught = e
        }
        assertEquals(404, caught?.statusCode)
    }

    @Test
    fun encodesPathSegmentsAndSupportsSearchEnvelopes() = runTest {
        val searchJson = """
            [
              {
                "name": "Mount Hood",
                "region": "Oregon",
                "country": "US",
                "latitude": 45.373,
                "longitude": -121.696,
                "elevationM": 3429.0,
                "timezone": "America/Los_Angeles",
                "isCurated": false
              }
            ]
        """.trimIndent()
        val client = clientWithRoutes(
            mapOf(
                "/v1/resorts/alta%2Futah/forecast" to (200 to loadFixture("forecast-alta.json")),
                "/v1/resorts/search" to (200 to """{"results":$searchJson}"""),
                "/v1/travel/corridors/donner-pass-i80" to (200 to loadFixture("travel-corridor-donner.json")),
                "/v1/accuracy" to (200 to loadFixture("accuracy-scorecard.json")),
                "/v1/accuracy/live-summary" to (200 to loadFixture("live-verification-summary.json")),
                "/v1/forecast/point" to (200 to loadFixture("forecast-alta.json")),
            ),
        )

        assertEquals("alta", client.fetchForecast("alta/utah").resortSlug)
        assertEquals("Mount Hood", client.searchLocations("  hood ").single().name)
        assertTrue(client.searchLocations("   ").isEmpty())
        assertEquals("donner-pass-i80", client.fetchTravelCorridor("donner-pass-i80").corridor.id)
        assertTrue(client.fetchAccuracy().models.isNotEmpty())
        assertTrue(client.fetchLiveVerificationSummary().sampleCount >= 0)

        val point = SearchLocationResult(
            name = "Mount Hood",
            region = "Oregon",
            country = "US",
            latitude = 45.373,
            longitude = -121.696,
            elevationM = 3429.0,
            timezone = "America/Los_Angeles",
        )
        assertEquals("alta", client.fetchPointForecast(point).resortSlug)
    }

    @Test
    fun wrapsSerializationErrorsInCirqueApiExceptionWithoutMaskingArrayErrors() = runTest {
        val client = clientWithRoutes(
            mapOf(
                "/v1/resorts" to (200 to """[{"slug":"alta"}]"""),
                "/v1/resorts/search" to (200 to """{"unexpected":[]}"""),
            ),
        )

        var resortsErr: CirqueApiException? = null
        try {
            client.fetchResorts()
        } catch (e: CirqueApiException) {
            resortsErr = e
        }
        assertNotNull(resortsErr)
        assertTrue(resortsErr!!.message!!.contains("resorts"))

        var searchErr: CirqueApiException? = null
        try {
            client.searchLocations("alta")
        } catch (e: CirqueApiException) {
            searchErr = e
        }
        assertNotNull(searchErr)
        assertTrue(searchErr!!.message!!.contains("missing results/items"))
    }

    @Test
    fun cancellingCoroutineCancelsInFlightOkHttpCall() = runTest {
        val startedLatch = CountDownLatch(1)
        val cancelledLatch = CountDownLatch(1)
        var capturedCall: Call? = null

        val okHttp = OkHttpClient.Builder()
            .addInterceptor { chain ->
                capturedCall = chain.call()
                startedLatch.countDown()
                try {
                    Thread.sleep(5_000)
                } catch (_: InterruptedException) {
                    // Expected on cancellation
                }
                if (chain.call().isCanceled()) {
                    cancelledLatch.countDown()
                }
                throw IOException("cancelled")
            }
            .build()

        val client = CirqueApiClient(baseUrl = "https://api.cirque.test/v1", client = okHttp)
        val job = async(Dispatchers.IO) {
            client.fetchAccuracy()
        }

        assertTrue(startedLatch.await(2, TimeUnit.SECONDS))
        job.cancel()
        assertTrue(cancelledLatch.await(2, TimeUnit.SECONDS) || capturedCall?.isCanceled() == true)
    }
}
