package com.biermancollective.cirque

import com.biermancollective.cirque.data.CirqueApiClient
import com.biermancollective.cirque.data.CirqueApiException
import kotlinx.coroutines.test.runTest
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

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
}
