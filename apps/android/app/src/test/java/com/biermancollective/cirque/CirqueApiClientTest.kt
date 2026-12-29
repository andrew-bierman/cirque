package com.biermancollective.cirque

import com.biermancollective.cirque.data.CirqueApiClient
import com.biermancollective.cirque.data.CirqueApiException
import com.biermancollective.cirque.model.SearchLocationResult
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withContext
import kotlinx.serialization.SerializationException
import okhttp3.HttpUrl
import okhttp3.MediaType
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.ResponseBody
import okhttp3.ResponseBody.Companion.toResponseBody
import okio.Buffer
import okio.BufferedSource
import okio.Source
import okio.Timeout
import okio.buffer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import java.io.File
import java.io.IOException
import java.net.UnknownHostException
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

class CirqueApiClientTest {
    private fun loadFixture(name: String): String {
        val candidates = listOf(
            File("../../packages/contracts/fixtures/$name"),
            File("../../../packages/contracts/fixtures/$name"),
            File("packages/contracts/fixtures/$name"),
        )
        return candidates.first { it.exists() }.readText()
    }

    private fun clientWithHandler(
        recordedUrls: MutableList<HttpUrl> = CopyOnWriteArrayList(),
        handler: (Request) -> Pair<Int, String>,
    ): CirqueApiClient {
        val okHttp = OkHttpClient.Builder()
            .addInterceptor { chain ->
                val req = chain.request()
                recordedUrls.add(req.url)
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
        return CirqueApiClient(baseUrl = "https://api.cirque.test/v1", client = okHttp)
    }

    private fun clientWithRoutes(
        routes: Map<String, Pair<Int, String>>,
        recordedUrls: MutableList<HttpUrl> = CopyOnWriteArrayList(),
    ): CirqueApiClient = clientWithHandler(recordedUrls) { req ->
        routes[req.url.encodedPath] ?: (404 to """{"error":"Not found"}""")
    }

    @Test
    fun fetchesAllElevenEndpointsWithExpectedPathsAndQueryParams() = runTest {
        val recordedUrls = CopyOnWriteArrayList<HttpUrl>()
        val searchItemJson = """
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
        """.trimIndent()
        val compareItemJson = """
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
        """.trimIndent()
        val observationsJson = """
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
        val alertsJson = """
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

        val client = clientWithRoutes(
            routes = mapOf(
                "/v1/resorts" to (200 to loadFixture("resorts.json")),
                "/v1/resorts/search" to (200 to "[$searchItemJson]"),
                "/v1/dashboard" to (200 to loadFixture("dashboard.json")),
                "/v1/resorts/alta/forecast" to (200 to loadFixture("forecast-alta-enriched.json")),
                "/v1/forecast/point" to (200 to loadFixture("forecast-alta.json")),
                "/v1/resorts/alta/observations" to (200 to observationsJson),
                "/v1/travel/corridors/donner-pass-i80" to (200 to loadFixture("travel-corridor-donner.json")),
                "/v1/accuracy" to (200 to loadFixture("accuracy-scorecard.json")),
                "/v1/accuracy/live-summary" to (200 to loadFixture("live-verification-summary.json")),
                "/v1/resorts/alta/alerts" to (200 to alertsJson),
                "/v1/compare" to (200 to "[$compareItemJson]"),
            ),
            recordedUrls = recordedUrls,
        )

        val resorts = client.fetchResorts()
        assertTrue(resorts.any { it.slug == "alta" })

        assertTrue(client.searchLocations("   ").isEmpty())
        val search = client.searchLocations("  alta ")
        assertEquals(1, search.size)
        assertEquals("alta", search[0].slug)

        val dashboard = client.fetchDashboard(slugs = listOf("alta", "snowbird"), limit = 25)
        assertEquals(42, dashboard.totalResortsTracked)

        val forecast = client.fetchForecast("alta")
        assertEquals("alta", forecast.resortSlug)

        val pointLocation = SearchLocationResult(
            name = "Mount Hood",
            region = "Oregon",
            country = "US",
            latitude = 45.373,
            longitude = -121.696,
            elevationM = 3428.6,
            timezone = "America/Los_Angeles",
            isCurated = false,
        )
        val pointForecast = client.fetchPointForecast(pointLocation)
        assertEquals("alta", pointForecast.resortSlug)

        val observations = client.fetchObservations("alta")
        assertEquals(1, observations.stations.size)

        val travel = client.fetchTravelCorridor("donner-pass-i80")
        assertEquals("donner-pass-i80", travel.corridor.id)

        val accuracy = client.fetchAccuracy()
        assertTrue(accuracy.models.isNotEmpty())

        val liveSummary = client.fetchLiveVerificationSummary()
        assertEquals(148, liveSummary.sampleCount)

        val alerts = client.fetchAlerts("alta")
        assertEquals(1, alerts.alerts.size)
        assertEquals("Winter Storm Warning", alerts.alerts[0].event)

        val compare = client.fetchCompare(listOf("alta", "snowbird")).items
        assertEquals(1, compare.size)
        assertEquals("alta", compare[0].slug)

        val searchUrl = recordedUrls.first { it.encodedPath == "/v1/resorts/search" }
        assertEquals("alta", searchUrl.queryParameter("q"))

        val dashboardUrl = recordedUrls.first { it.encodedPath == "/v1/dashboard" }
        assertEquals("25", dashboardUrl.queryParameter("limit"))
        assertEquals("alta,snowbird", dashboardUrl.queryParameter("slugs"))

        val pointUrl = recordedUrls.first { it.encodedPath == "/v1/forecast/point" }
        assertEquals("45.373", pointUrl.queryParameter("lat"))
        assertEquals("-121.696", pointUrl.queryParameter("lon"))
        assertEquals("3429", pointUrl.queryParameter("elevationM"))
        assertEquals("Mount Hood", pointUrl.queryParameter("name"))
        assertEquals("Oregon", pointUrl.queryParameter("region"))
        assertEquals("US", pointUrl.queryParameter("country"))
        assertEquals("America/Los_Angeles", pointUrl.queryParameter("timezone"))

        val compareUrl = recordedUrls.first { it.encodedPath == "/v1/compare" }
        assertEquals("alta,snowbird", compareUrl.queryParameter("slugs"))
    }

    @Test
    fun supportsEnvelopePayloadsForResortsSearchAndCompare() = runTest {
        val resortsFixture = loadFixture("resorts.json")
        val searchItem = """
            {
              "name": "Mount Baker",
              "region": "Washington",
              "country": "US",
              "latitude": 48.776,
              "longitude": -121.814,
              "elevationM": 3286.0,
              "timezone": "America/Los_Angeles",
              "isCurated": false
            }
        """.trimIndent()
        val compareItem = """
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
        """.trimIndent()

        val clientResults = clientWithRoutes(
            mapOf(
                "/v1/resorts" to (200 to """{"resorts": $resortsFixture}"""),
                "/v1/resorts/search" to (200 to """{"results": [$searchItem]}"""),
                "/v1/compare" to (200 to """{"items": [$compareItem]}"""),
            ),
        )
        assertTrue(clientResults.fetchResorts().isNotEmpty())
        assertEquals("Mount Baker", clientResults.searchLocations("baker").first().name)
        assertEquals("alta", clientResults.fetchCompare().items.first().slug)

        val clientItems = clientWithRoutes(
            mapOf("/v1/resorts/search" to (200 to """{"items": [$searchItem]}""")),
        )
        assertEquals("Mount Baker", clientItems.searchLocations("baker").first().name)
    }

    @Test
    fun encodesSpecialCharactersInPathSegments() = runTest {
        val recordedUrls = CopyOnWriteArrayList<HttpUrl>()
        val client = clientWithHandler(recordedUrls) { req ->
            when {
                req.url.encodedPath.endsWith("/forecast") -> 200 to loadFixture("forecast-alta.json")
                req.url.encodedPath.startsWith("/v1/travel/corridors/") -> 200 to loadFixture("travel-corridor-donner.json")
                else -> 404 to "{}"
            }
        }

        client.fetchForecast("alta/basin?inject=1#frag")
        client.fetchTravelCorridor("corridor with spaces/1")

        val forecastUrl = recordedUrls[0]
        assertEquals("/v1/resorts/alta%2Fbasin%3Finject=1%23frag/forecast", forecastUrl.encodedPath)
        assertEquals(
            listOf("v1", "resorts", "alta/basin?inject=1#frag", "forecast"),
            forecastUrl.pathSegments,
        )
        assertNull(forecastUrl.query)
        assertNull(forecastUrl.fragment)

        val corridorUrl = recordedUrls[1]
        assertEquals("/v1/travel/corridors/corridor%20with%20spaces%2F1", corridorUrl.encodedPath)
        assertEquals(
            listOf("v1", "travel", "corridors", "corridor with spaces/1"),
            corridorUrl.pathSegments,
        )
    }

    @Test
    fun coroutineCancellationCancelsUnderlyingOkHttpCall() = runTest {
        val startedLatch = CountDownLatch(1)
        val releaseLatch = CountDownLatch(1)
        val observedCanceled = AtomicBoolean(false)

        val okHttp = OkHttpClient.Builder()
            .addInterceptor { chain ->
                startedLatch.countDown()
                val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(5)
                while (!chain.call().isCanceled() && System.nanoTime() < deadline) {
                    if (releaseLatch.await(10, TimeUnit.MILLISECONDS)) {
                        break
                    }
                }
                if (chain.call().isCanceled()) {
                    observedCanceled.set(true)
                    throw IOException("Canceled")
                }
                Response.Builder()
                    .request(chain.request())
                    .protocol(Protocol.HTTP_1_1)
                    .code(200)
                    .message("OK")
                    .body("[]".toResponseBody("application/json".toMediaType()))
                    .build()
            }
            .build()

        val client = CirqueApiClient(baseUrl = "https://api.cirque.test/v1", client = okHttp)
        val deferred = async(Dispatchers.Default) {
            client.fetchResorts()
        }

        val started = withContext(Dispatchers.IO) { startedLatch.await(3, TimeUnit.SECONDS) }
        assertTrue("Expected OkHttp request to start", started)

        deferred.cancel()
        try {
            deferred.await()
        } catch (_: kotlinx.coroutines.CancellationException) {
            // expected
        } finally {
            releaseLatch.countDown()
        }

        val waitDeadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(3)
        while (!observedCanceled.get() && System.nanoTime() < waitDeadline) {
            withContext(Dispatchers.IO) { Thread.sleep(10) }
        }
        assertTrue("Expected OkHttp Call.cancel() to be triggered", observedCanceled.get())
    }

    @Test
    fun throwsSafeCirqueApiExceptionOnHttpAndPayloadErrorsWithoutMaskingArraySchemaErrors() = runTest {
        val html500 = "<html><body><h1>502 Bad Gateway</h1><p>Internal stack trace secret</p></body></html>"
        val client = clientWithRoutes(
            mapOf(
                "/v1/resorts/missing/alerts" to (404 to """{"error":"Not found"}"""),
                "/v1/accuracy" to (500 to html500),
                "/v1/dashboard" to (200 to "   "),
                "/v1/resorts/alta/forecast" to (200 to "{not-valid-json"),
                "/v1/resorts" to (200 to """[{"slug":"alta"}]"""),
            ),
        )

        try {
            client.fetchAlerts("missing")
            fail("Expected CirqueApiException for 404")
        } catch (e: CirqueApiException) {
            assertEquals(404, e.statusCode)
        }

        try {
            client.fetchAccuracy()
            fail("Expected CirqueApiException for 500")
        } catch (e: CirqueApiException) {
            assertEquals(500, e.statusCode)
            assertFalse("Must not leak raw HTML payload", e.message.orEmpty().contains("<html>"))
            assertFalse("Must not leak internal body text", e.message.orEmpty().contains("stack trace"))
        }

        try {
            client.fetchDashboard()
            fail("Expected CirqueApiException for empty body")
        } catch (e: CirqueApiException) {
            assertTrue(e.message.orEmpty().contains("empty", ignoreCase = true))
        }

        try {
            client.fetchForecast("alta")
            fail("Expected CirqueApiException for malformed JSON")
        } catch (e: CirqueApiException) {
            assertTrue(e.cause is SerializationException)
            assertFalse("Must not leak raw malformed body", e.message.orEmpty().contains("not-valid-json"))
        }

        try {
            client.fetchResorts()
            fail("Expected CirqueApiException for array item schema error")
        } catch (e: CirqueApiException) {
            val cause = e.cause
            assertNotNull(cause)
            assertTrue("Cause should be SerializationException", cause is SerializationException)
            val causeMsg = cause?.message.orEmpty()
            assertFalse(
                "Array schema error must not be masked by ResortsEnvelope fallback: $causeMsg",
                causeMsg.contains("ResortsEnvelope"),
            )
            assertTrue(
                "Expected Resort schema failure detail, got: $causeMsg",
                causeMsg.contains("Resort") || causeMsg.contains("name"),
            )
        }
    }

    @Test
    fun nonSuccessfulResponseFailsFastWithoutReadingErrorBody() = runTest {
        val bodyBytesRead = AtomicBoolean(false)
        val bodyClosed = AtomicBoolean(false)
        val okHttp = OkHttpClient.Builder()
            .addInterceptor { chain ->
                val unreadSource = object : Source {
                    override fun read(sink: Buffer, byteCount: Long): Long {
                        bodyBytesRead.set(true)
                        throw AssertionError("Error body bytes should not be read on non-2xx response")
                    }

                    override fun timeout(): Timeout = Timeout.NONE

                    override fun close() {
                        // Widen the close window so a client that resumes the caller
                        // before closing the response fails deterministically.
                        Thread.sleep(200)
                        bodyClosed.set(true)
                    }
                }.buffer()
                val unreadErrorBody = object : ResponseBody() {
                    override fun contentType(): MediaType = "text/html".toMediaType()
                    override fun contentLength(): Long = 1024L
                    override fun source(): BufferedSource = unreadSource
                }
                Response.Builder()
                    .request(chain.request())
                    .protocol(Protocol.HTTP_1_1)
                    .code(503)
                    .message("Service Unavailable")
                    .body(unreadErrorBody)
                    .build()
            }
            .build()

        val client = CirqueApiClient(baseUrl = "https://api.cirque.test/v1", client = okHttp)
        try {
            client.fetchResorts()
            fail("Expected CirqueApiException for 503")
        } catch (e: CirqueApiException) {
            assertEquals(503, e.statusCode)
            assertFalse("Must not read error body bytes on non-2xx response", bodyBytesRead.get())
            assertTrue("Must still close non-2xx response body", bodyClosed.get())
        }
    }

    private suspend fun expectApiException(block: suspend () -> Unit): CirqueApiException {
        try {
            block()
        } catch (e: CirqueApiException) {
            return e
        }
        throw AssertionError("Expected CirqueApiException")
    }

    @Test
    fun mapsHttpStatusCodesToUserFacingMessages() = runTest {
        val client = clientWithHandler { req ->
            when (req.url.encodedPath) {
                "/v1/resorts" -> 429 to """{"error":"rate limited"}"""
                "/v1/dashboard" -> 400 to """{"error":"bad request"}"""
                "/v1/compare" -> 403 to """{"error":"forbidden"}"""
                "/v1/accuracy" -> 503 to """{"error":"unavailable"}"""
                else -> 404 to """{"error":"Not found"}"""
            }
        }

        val rateLimited = expectApiException { client.fetchResorts() }
        assertEquals(429, rateLimited.statusCode)
        assertEquals("Too many requests to Cirque API. Please try again shortly (HTTP 429)", rateLimited.message)

        val badRequest = expectApiException { client.fetchDashboard() }
        assertEquals(400, badRequest.statusCode)
        assertEquals("Cirque API request failed (HTTP 400)", badRequest.message)

        val forbidden = expectApiException { client.fetchCompare() }
        assertEquals(403, forbidden.statusCode)
        assertEquals("Cirque API request failed (HTTP 403)", forbidden.message)

        val unavailable = expectApiException { client.fetchAccuracy() }
        assertEquals(503, unavailable.statusCode)
        assertEquals("Cirque weather service is temporarily unavailable (HTTP 503)", unavailable.message)

        val notFound = expectApiException { client.fetchObservations("alta") }
        assertEquals(404, notFound.statusCode)
        assertEquals("Requested mountain data was not found (HTTP 404)", notFound.message)
    }

    @Test
    fun connectivityFailurePropagatesAsPlainIOExceptionNotCirqueApiException() = runTest {
        val okHttp = OkHttpClient.Builder()
            .addInterceptor { throw UnknownHostException("api.cirque.test") }
            .build()
        val client = CirqueApiClient(baseUrl = "https://api.cirque.test/v1", client = okHttp)

        try {
            client.fetchResorts()
            fail("Expected an IOException for a connectivity failure")
        } catch (e: IOException) {
            // The ViewModel tells "offline" from "API answered with an error" by this distinction.
            assertFalse("Connectivity failures must not be wrapped: $e", e is CirqueApiException)
            assertTrue("Expected the original exception type, got $e", e is UnknownHostException)
            assertEquals("api.cirque.test", e.message)
        }
    }

    @Test
    fun rejectsUnexpectedTopLevelPayloadShapes() = runTest {
        val searchBody = java.util.concurrent.atomic.AtomicReference("{}")
        val client = clientWithHandler { req ->
            when (req.url.encodedPath) {
                "/v1/resorts/search" -> 200 to searchBody.get()
                "/v1/resorts" -> 200 to "\"resorts\""
                "/v1/compare" -> 200 to "42"
                else -> 404 to "{}"
            }
        }

        // An object carrying neither `results` nor `items`, then bodies that are neither object nor array.
        for (body in listOf("{}", """{"data":[]}""", "\"alta\"", "42", "  true")) {
            searchBody.set(body)
            val error = expectApiException { client.searchLocations("alta") }
            assertEquals(
                "Body $body",
                "Unexpected search response format from Cirque API",
                error.message,
            )
            assertNull("A payload error is not an HTTP error", error.statusCode)
        }

        assertEquals(
            "Unexpected resorts response format from Cirque API",
            expectApiException { client.fetchResorts() }.message,
        )
        assertEquals(
            "Unexpected compare response format from Cirque API",
            expectApiException { client.fetchCompare() }.message,
        )
    }

    @Test
    fun omitsOptionalQueryParametersAndAppliesDashboardDefaultLimit() = runTest {
        val recordedUrls = CopyOnWriteArrayList<HttpUrl>()
        val client = clientWithRoutes(
            routes = mapOf(
                "/v1/dashboard" to (200 to loadFixture("dashboard.json")),
                "/v1/compare" to (200 to "[]"),
            ),
            recordedUrls = recordedUrls,
        )

        client.fetchDashboard()
        client.fetchDashboard(slugs = emptyList())
        client.fetchCompare(null)
        client.fetchCompare(emptyList())
        client.fetchCompare(listOf("alta"))

        assertEquals(5, recordedUrls.size)
        for (dashboardUrl in recordedUrls.take(2)) {
            assertEquals("/v1/dashboard", dashboardUrl.encodedPath)
            assertEquals(setOf("limit"), dashboardUrl.queryParameterNames)
            assertEquals("100", dashboardUrl.queryParameter("limit"))
        }
        for (compareUrl in recordedUrls.subList(2, 4)) {
            assertEquals("/v1/compare", compareUrl.encodedPath)
            assertNull("Expected no query string, got ${compareUrl.query}", compareUrl.query)
        }
        assertEquals("slugs=alta", recordedUrls[4].query)
    }

    @Test
    fun sendsJsonAcceptHeaderAndToleratesTrailingSlashesInBaseUrl() = runTest {
        val recordedRequests = CopyOnWriteArrayList<Request>()
        val okHttp = OkHttpClient.Builder()
            .addInterceptor { chain ->
                val req = chain.request()
                recordedRequests.add(req)
                Response.Builder()
                    .request(req)
                    .protocol(Protocol.HTTP_1_1)
                    .code(200)
                    .message("OK")
                    .body(loadFixture("forecast-alta.json").toResponseBody("application/json".toMediaType()))
                    .build()
            }
            .build()

        CirqueApiClient(baseUrl = "https://api.cirque.test/v1/", client = okHttp).fetchForecast("alta")
        CirqueApiClient(baseUrl = "https://api.cirque.test/v1///", client = okHttp).fetchForecast("snowbird")
        CirqueApiClient(baseUrl = "https://api.cirque.test/v1", client = okHttp).fetchForecast("brighton")

        assertEquals(
            listOf(
                "https://api.cirque.test/v1/resorts/alta/forecast",
                "https://api.cirque.test/v1/resorts/snowbird/forecast",
                "https://api.cirque.test/v1/resorts/brighton/forecast",
            ),
            recordedRequests.map { it.url.toString() },
        )
        for (request in recordedRequests) {
            assertEquals("GET", request.method)
            assertEquals(listOf("application/json"), request.headers("Accept"))
        }
    }

    @Test
    fun sendsIfNoneMatchAndReusesCachedBodyAndHeadersOn304NotModified() = runTest {
        val seenIfNoneMatch = CopyOnWriteArrayList<String>()
        var callCount = 0
        val alertsV1 = """{"resortSlug":"alta","resortName":"Alta","updatedAt":"2026-12-29T12:00:00Z","status":"current","alerts":[]}"""
        val alertsV2 = """{"resortSlug":"alta","resortName":"Alta","updatedAt":"2026-12-29T13:00:00Z","status":"current","alerts":[]}"""

        val okHttp = OkHttpClient.Builder()
            .addInterceptor { chain ->
                val req = chain.request()
                seenIfNoneMatch.add(req.header("If-None-Match") ?: "<none>")
                callCount++
                when (callCount) {
                    1 -> Response.Builder()
                        .request(req)
                        .protocol(Protocol.HTTP_1_1)
                        .code(200)
                        .message("OK")
                        .header("ETag", "\"v1\"")
                        .body(alertsV1.toResponseBody("application/json".toMediaType()))
                        .build()
                    2 -> Response.Builder()
                        .request(req)
                        .protocol(Protocol.HTTP_1_1)
                        .code(304)
                        .message("Not Modified")
                        .header("ETag", "\"v1\"")
                        .body("".toResponseBody(null))
                        .build()
                    3 -> Response.Builder()
                        .request(req)
                        .protocol(Protocol.HTTP_1_1)
                        .code(200)
                        .message("OK")
                        .header("ETag", "\"v2\"")
                        .body(alertsV2.toResponseBody("application/json".toMediaType()))
                        .build()
                    else -> Response.Builder()
                        .request(req)
                        .protocol(Protocol.HTTP_1_1)
                        .code(200)
                        .message("OK")
                        .body(alertsV2.toResponseBody("application/json".toMediaType()))
                        .build()
                }
            }
            .build()

        val client = CirqueApiClient(baseUrl = "https://api.cirque.test/v1", client = okHttp)
        assertEquals("2026-12-29T12:00:00Z", client.fetchAlerts("alta").updatedAt)
        assertEquals("2026-12-29T12:00:00Z", client.fetchAlerts("alta").updatedAt)
        assertEquals("2026-12-29T13:00:00Z", client.fetchAlerts("alta").updatedAt)
        assertEquals("2026-12-29T13:00:00Z", client.fetchAlerts("alta").updatedAt)
        assertEquals("2026-12-29T13:00:00Z", client.fetchAlerts("alta").updatedAt)

        assertEquals(
            listOf("<none>", "\"v1\"", "\"v1\"", "\"v2\"", "<none>"),
            seenIfNoneMatch,
        )
    }

    @Test
    fun preservesCompareUnavailableSlugsHeaderAcross304NotModified() = runTest {
        var callCount = 0
        val okHttp = OkHttpClient.Builder()
            .addInterceptor { chain ->
                val req = chain.request()
                callCount++
                if (callCount == 1) {
                    Response.Builder()
                        .request(req)
                        .protocol(Protocol.HTTP_1_1)
                        .code(200)
                        .message("OK")
                        .header("ETag", "\"cmp-1\"")
                        .header("X-Cirque-Unavailable-Slugs", "chamonix, niseko")
                        .body("""{"items":[]}""".toResponseBody("application/json".toMediaType()))
                        .build()
                } else {
                    Response.Builder()
                        .request(req)
                        .protocol(Protocol.HTTP_1_1)
                        .code(304)
                        .message("Not Modified")
                        .header("ETag", "\"cmp-1\"")
                        .body("".toResponseBody(null))
                        .build()
                }
            }
            .build()

        val client = CirqueApiClient(baseUrl = "https://api.cirque.test/v1", client = okHttp)
        assertEquals(listOf("chamonix", "niseko"), client.fetchCompare().unavailableSlugs)
        assertEquals(listOf("chamonix", "niseko"), client.fetchCompare().unavailableSlugs)
    }
}
