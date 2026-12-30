package com.biermancollective.cirque

import com.biermancollective.cirque.data.CirqueApiClient
import com.biermancollective.cirque.model.CompareResortItem
import com.biermancollective.cirque.model.ElevationBand
import com.biermancollective.cirque.model.ElevationBandKey
import com.biermancollective.cirque.model.Resort
import com.biermancollective.cirque.model.ResortBands
import com.biermancollective.cirque.model.SnowQuality
import com.biermancollective.cirque.model.SnowRange
import com.biermancollective.cirque.ui.countActiveMapStorms
import com.biermancollective.cirque.ui.filterMapResorts
import com.biermancollective.cirque.ui.mergeMapLeaders
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.IOException
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger

class CirqueApiClientCoalescingTest {
    private val alertsJson =
        """{"resortSlug":"alta","resortName":"Alta","updatedAt":"2026-12-29T12:00:00Z","status":"current","alerts":[]}"""

    @Test
    fun coalescesConcurrentIdenticalRequestsIntoOneNetworkCall() = runTest {
        val networkCalls = AtomicInteger(0)
        val startedLatch = CountDownLatch(1)
        val releaseLatch = CountDownLatch(1)

        val okHttp = OkHttpClient.Builder()
            .addInterceptor { chain ->
                networkCalls.incrementAndGet()
                startedLatch.countDown()
                releaseLatch.await(3, TimeUnit.SECONDS)
                Response.Builder()
                    .request(chain.request())
                    .protocol(Protocol.HTTP_1_1)
                    .code(200)
                    .message("OK")
                    .body(alertsJson.toResponseBody("application/json".toMediaType()))
                    .build()
            }
            .build()

        val client = CirqueApiClient(baseUrl = "https://api.cirque.test/v1", client = okHttp)
        val first = async(Dispatchers.Default) { client.fetchAlerts("alta") }
        assertTrue(withContext(Dispatchers.IO) { startedLatch.await(3, TimeUnit.SECONDS) })

        val second = async(Dispatchers.Default) { client.fetchAlerts("alta") }
        val third = async(Dispatchers.Default) { client.fetchAlerts("alta") }
        withContext(Dispatchers.IO) { Thread.sleep(40) }
        releaseLatch.countDown()

        val results = awaitAll(first, second, third)
        assertEquals(1, networkCalls.get())
        assertTrue(results.all { it.resortSlug == "alta" })

        // Subsequent sequential request after settlement starts a fresh call.
        client.fetchAlerts("alta")
        assertEquals(2, networkCalls.get())
    }

    @Test
    fun cancelingOneCoalescedCallerLeavesSharedOkHttpCallAliveForPeers() = runTest {
        val networkCalls = AtomicInteger(0)
        val startedLatch = CountDownLatch(1)
        val releaseLatch = CountDownLatch(1)
        val observedCanceled = AtomicBoolean(false)

        val okHttp = OkHttpClient.Builder()
            .addInterceptor { chain ->
                networkCalls.incrementAndGet()
                startedLatch.countDown()
                releaseLatch.await(3, TimeUnit.SECONDS)
                if (chain.call().isCanceled()) {
                    observedCanceled.set(true)
                    throw IOException("Canceled")
                }
                Response.Builder()
                    .request(chain.request())
                    .protocol(Protocol.HTTP_1_1)
                    .code(200)
                    .message("OK")
                    .body(alertsJson.toResponseBody("application/json".toMediaType()))
                    .build()
            }
            .build()

        val client = CirqueApiClient(baseUrl = "https://api.cirque.test/v1", client = okHttp)
        val leader = async(Dispatchers.Default) { client.fetchAlerts("alta") }
        assertTrue(withContext(Dispatchers.IO) { startedLatch.await(3, TimeUnit.SECONDS) })

        val peer = async(Dispatchers.Default) { client.fetchAlerts("alta") }
        withContext(Dispatchers.IO) { Thread.sleep(40) }

        leader.cancel()
        try {
            leader.await()
        } catch (_: CancellationException) {
            // expected
        }
        releaseLatch.countDown()

        val peerResult = peer.await()
        assertEquals("alta", peerResult.resortSlug)
        assertEquals(1, networkCalls.get())
        assertFalse("Shared OkHttp call must stay active while a peer still awaits", observedCanceled.get())
    }

    @Test
    fun cancelingFinalCoalescedCallerCancelsSharedOkHttpCallSynchronously() = runTest {
        val startedLatch = CountDownLatch(1)
        val releaseLatch = CountDownLatch(1)
        val finishedLatch = CountDownLatch(1)
        val observedCanceled = AtomicBoolean(false)

        val okHttp = OkHttpClient.Builder()
            .addInterceptor { chain ->
                try {
                    startedLatch.countDown()
                    releaseLatch.await(3, TimeUnit.SECONDS)
                    observedCanceled.set(chain.call().isCanceled())
                    if (chain.call().isCanceled()) {
                        throw IOException("Canceled")
                    }
                    Response.Builder()
                        .request(chain.request())
                        .protocol(Protocol.HTTP_1_1)
                        .code(200)
                        .message("OK")
                        .body(alertsJson.toResponseBody("application/json".toMediaType()))
                        .build()
                } finally {
                    finishedLatch.countDown()
                }
            }
            .build()

        val client = CirqueApiClient(baseUrl = "https://api.cirque.test/v1", client = okHttp)
        val leader = async(Dispatchers.Default) { client.fetchAlerts("alta") }
        assertTrue(withContext(Dispatchers.IO) { startedLatch.await(3, TimeUnit.SECONDS) })

        leader.cancel()
        releaseLatch.countDown()
        assertTrue(withContext(Dispatchers.IO) { finishedLatch.await(3, TimeUnit.SECONDS) })
        assertTrue("Canceling the sole waiter must synchronously cancel OkHttp call", observedCanceled.get())
    }

    @Test
    fun doesNotStoreEtagWhenResponseSpecifiesNoStore() = runTest {
        val seenIfNoneMatch = CopyOnWriteArrayList<String>()
        val okHttp = OkHttpClient.Builder()
            .addInterceptor { chain ->
                val req = chain.request()
                seenIfNoneMatch.add(req.header("If-None-Match") ?: "<none>")
                Response.Builder()
                    .request(req)
                    .protocol(Protocol.HTTP_1_1)
                    .code(200)
                    .message("OK")
                    .header("ETag", "\"transient\"")
                    .header("Cache-Control", "no-store")
                    .body(alertsJson.toResponseBody("application/json".toMediaType()))
                    .build()
            }
            .build()

        val client = CirqueApiClient(baseUrl = "https://api.cirque.test/v1", client = okHttp)
        client.fetchAlerts("alta")
        client.fetchAlerts("alta")

        assertEquals(listOf("<none>", "<none>"), seenIfNoneMatch)
    }

    @Test
    fun reusesDecodedInstanceAcross304NotModifiedAndInvalidatesOnNew200() = runTest {
        val calls = AtomicInteger(0)
        val okHttp = OkHttpClient.Builder()
            .addInterceptor { chain ->
                val attempt = calls.incrementAndGet()
                val req = chain.request()
                when (attempt) {
                    1 -> Response.Builder()
                        .request(req)
                        .protocol(Protocol.HTTP_1_1)
                        .code(200)
                        .message("OK")
                        .header("ETag", "\"alerts-v1\"")
                        .body(alertsJson.toResponseBody("application/json".toMediaType()))
                        .build()
                    2 -> {
                        assertEquals("\"alerts-v1\"", req.header("If-None-Match"))
                        Response.Builder()
                            .request(req)
                            .protocol(Protocol.HTTP_1_1)
                            .code(304)
                            .message("Not Modified")
                            .header("ETag", "\"alerts-v1\"")
                            .body("".toResponseBody(null))
                            .build()
                    }
                    else -> Response.Builder()
                        .request(req)
                        .protocol(Protocol.HTTP_1_1)
                        .code(200)
                        .message("OK")
                        .header("ETag", "\"alerts-v2\"")
                        .body(
                            alertsJson.replace("2026-12-29T12:00:00Z", "2026-12-29T13:00:00Z")
                                .toResponseBody("application/json".toMediaType()),
                        )
                        .build()
                }
            }
            .build()

        val client = CirqueApiClient(baseUrl = "https://api.cirque.test/v1", client = okHttp)
        val first = client.fetchAlerts("alta")
        val second = client.fetchAlerts("alta")
        val third = client.fetchAlerts("alta")

        assertTrue("Expected 304 Not Modified to reuse pre-decoded AlertsResponse instance", first === second)
        assertEquals("2026-12-29T12:00:00Z", second.updatedAt)
        assertFalse("Expected fresh 200 OK to decode a new AlertsResponse instance", second === third)
        assertEquals("2026-12-29T13:00:00Z", third.updatedAt)
    }

    @Test
    fun mapStormHelpersFilterRegionsAndCountActiveStormsAndMergeNewestLeaders() {
        val alta = sampleResort("alta", "Alta Ski Area", "Utah Wasatch")
        val snowbird = sampleResort("snowbird", "Snowbird", "Utah Wasatch")
        val jackson = sampleResort("jackson-hole", "Jackson Hole", "Northern Rockies")

        val altaStorm = sampleLeader("alta", "Alta Ski Area", snow24hP50Cm = 22.0, generatedAt = "2026-12-29T10:00:00Z")
        val altaNewer = sampleLeader("alta", "Alta Ski Area", snow24hP50Cm = 26.0, generatedAt = "2026-12-29T12:00:00Z")
        val snowbirdLight = sampleLeader("snowbird", "Snowbird", snow24hP50Cm = 8.0, generatedAt = "2026-12-29T10:00:00Z")
        val jacksonStorm = sampleLeader("jackson-hole", "Jackson Hole", snow24hP50Cm = 15.0, generatedAt = "2026-12-29T11:00:00Z")

        val merged = mergeMapLeaders(
            dashboardLeaders = listOf(altaStorm, snowbirdLight),
            compareItems = listOf(altaNewer, jacksonStorm),
        )
        val leaderBySlug = merged.associateBy { it.slug }
        assertEquals(3, merged.size)
        assertEquals(26.0, leaderBySlug.getValue("alta").snow24h.p50Cm, 0.001)

        val resorts = listOf(alta, snowbird, jackson)
        assertEquals(2, countActiveMapStorms(resorts, leaderBySlug))
        assertEquals(
            listOf("alta", "jackson-hole"),
            filterMapResorts(resorts, "All", stormsOnly = true, leaderBySlug = leaderBySlug).map { it.slug },
        )
        assertEquals(
            listOf("alta"),
            filterMapResorts(resorts, "Utah Wasatch", stormsOnly = true, leaderBySlug = leaderBySlug).map { it.slug },
        )
        assertEquals(
            listOf("alta", "snowbird"),
            filterMapResorts(resorts, "Utah Wasatch", stormsOnly = false, leaderBySlug = leaderBySlug).map { it.slug },
        )
    }

    private fun sampleResort(slug: String, name: String, region: String): Resort = Resort(
        slug = slug,
        name = name,
        region = region,
        country = "US",
        latitude = 40.588,
        longitude = -111.638,
        timezone = "America/Denver",
        primaryAspect = "N",
        bands = ResortBands(
            base = ElevationBand(
                key = ElevationBandKey.BASE,
                label = "Base",
                elevationM = 2600.0,
                elevationFt = 8530.0,
            ),
            mid = ElevationBand(
                key = ElevationBandKey.MID,
                label = "Mid",
                elevationM = 2900.0,
                elevationFt = 9514.0,
            ),
            summit = ElevationBand(
                key = ElevationBandKey.SUMMIT,
                label = "Summit",
                elevationM = 3350.0,
                elevationFt = 10991.0,
            ),
        ),
        featured = true,
    )

    private fun sampleLeader(
        slug: String,
        name: String,
        snow24hP50Cm: Double,
        generatedAt: String,
    ): CompareResortItem = CompareResortItem(
        slug = slug,
        name = name,
        region = "Utah Wasatch",
        country = "US",
        midElevationM = 2900.0,
        snow24h = SnowRange(p10Cm = snow24hP50Cm * 0.7, p50Cm = snow24hP50Cm, p90Cm = snow24hP50Cm * 1.3),
        snow48h = SnowRange(p10Cm = snow24hP50Cm, p50Cm = snow24hP50Cm * 1.5, p90Cm = snow24hP50Cm * 2.0),
        snow7d = SnowRange(p10Cm = snow24hP50Cm * 1.5, p50Cm = snow24hP50Cm * 2.5, p90Cm = snow24hP50Cm * 3.5),
        avgSlr24h = 13.5,
        snowQuality = SnowQuality.DRY_POWDER,
        powderScore = 8.8,
        confidencePct = 85.0,
        currentTempC = -6.0,
        windHoldRisk = "low",
        generatedAt = generatedAt,
    )
}
