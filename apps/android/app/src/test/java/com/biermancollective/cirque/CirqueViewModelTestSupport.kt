package com.biermancollective.cirque

import android.app.Application
import androidx.datastore.preferences.core.PreferenceDataStoreFactory
import androidx.test.core.app.ApplicationProvider
import com.biermancollective.cirque.data.CirqueApiClient
import com.biermancollective.cirque.data.CirquePreferences
import com.biermancollective.cirque.data.ForecastDiskCache
import com.biermancollective.cirque.model.ForecastResponse
import com.biermancollective.cirque.ui.CirqueViewModel
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.withContext
import kotlinx.serialization.encodeToString
import okhttp3.Interceptor
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.After
import org.junit.Before
import java.io.File
import java.nio.file.Files
import java.util.UUID
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Shared harness for the ViewModel scenario tests: the same real DataStore, real disk
 * cache and interceptor-backed OkHttp client that [CirqueViewModelTest] uses.
 *
 * Every test must call `Dispatchers.setMain(UnconfinedTestDispatcher(testScheduler))`
 * before building a ViewModel, because `viewModelScope` binds to Main at construction.
 */
@OptIn(ExperimentalCoroutinesApi::class)
abstract class CirqueViewModelTestBase {
    protected lateinit var tempDir: File
    protected lateinit var storeScope: CoroutineScope

    @Before
    fun setUpHarness() {
        tempDir = Files.createTempDirectory("cirque-vm-scenario-test").toFile()
        storeScope = CoroutineScope(Dispatchers.IO + SupervisorJob())
    }

    @After
    fun tearDownHarness() {
        Dispatchers.resetMain()
        storeScope.cancel()
        tempDir.deleteRecursively()
    }

    protected fun loadFixture(name: String): String {
        val candidates = listOf(
            File("../../packages/contracts/fixtures/$name"),
            File("../../../packages/contracts/fixtures/$name"),
            File("packages/contracts/fixtures/$name"),
        )
        return candidates.first { it.exists() }.readText()
    }

    /** The shared Alta forecast fixture re-labelled as another resort. */
    protected fun forecastJsonFor(slug: String, fixture: String = "forecast-alta-enriched.json"): String {
        val alta = CirqueApiClient.json.decodeFromString<ForecastResponse>(loadFixture(fixture))
        return CirqueApiClient.json.encodeToString(alta.copy(resortSlug = slug, resortName = slug))
    }

    protected fun makePreferences(): CirquePreferences {
        val dataStore = PreferenceDataStoreFactory.create(
            scope = storeScope,
            produceFile = { File(tempDir, "prefs_${UUID.randomUUID()}.preferences_pb") },
        )
        return CirquePreferences(dataStore)
    }

    protected fun makeDiskCache(
        cacheDir: File = File(tempDir, "cache_${UUID.randomUUID()}"),
        clock: () -> Long = System::currentTimeMillis,
        ioDispatcher: CoroutineDispatcher = Dispatchers.IO,
    ): ForecastDiskCache = ForecastDiskCache(cacheDir = cacheDir, clock = clock, ioDispatcher = ioDispatcher)

    protected fun makeViewModel(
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

    protected fun jsonResponse(req: Request, code: Int, body: String): Response =
        Response.Builder()
            .request(req)
            .protocol(Protocol.HTTP_1_1)
            .code(code)
            .message(if (code in 200..299) "OK" else "Error")
            .body(body.toResponseBody("application/json".toMediaType()))
            .build()

    /** Handler may throw an [java.io.IOException] to simulate a connectivity failure. */
    protected fun okHttpFromHandler(handler: (Request) -> Pair<Int, String>): OkHttpClient =
        OkHttpClient.Builder()
            .addInterceptor { chain ->
                val req = chain.request()
                val (code, body) = handler(req)
                jsonResponse(req, code, body)
            }
            .build()

    /**
     * Holds one request open on its OkHttp thread until [release] is counted down, and
     * records whether the call had been cancelled by then (OkHttp never delivers the
     * response of a cancelled call).
     */
    protected class RequestGate {
        val started = CountDownLatch(1)
        val release = CountDownLatch(1)
        val finished = CountDownLatch(1)
        val canceledWhenReleased = AtomicBoolean(false)

        fun hold(chain: Interceptor.Chain, respond: () -> Response): Response {
            started.countDown()
            return try {
                release.await(10, TimeUnit.SECONDS)
                canceledWhenReleased.set(chain.call().isCanceled())
                respond()
            } finally {
                finished.countDown()
            }
        }
    }

    protected suspend fun awaitLatch(latch: CountDownLatch, timeoutSeconds: Long = 10): Boolean =
        withContext(Dispatchers.IO) { latch.await(timeoutSeconds, TimeUnit.SECONDS) }

    /** Polls [condition] off the test thread until it holds or the timeout passes. */
    protected suspend fun awaitCondition(timeoutSeconds: Long = 10, condition: () -> Boolean): Boolean =
        withContext(Dispatchers.IO) {
            val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(timeoutSeconds)
            while (!condition() && System.nanoTime() < deadline) {
                Thread.sleep(10)
            }
            condition()
        }

    /** Waits until OkHttp has delivered (or discarded) every response it was holding. */
    protected suspend fun awaitHttpIdle(okHttp: OkHttpClient): Boolean = awaitCondition {
        okHttp.dispatcher.runningCallsCount() == 0 && okHttp.dispatcher.queuedCallsCount() == 0
    }

    protected fun compareItemJson(slug: String, name: String, snow24hP50: Double = 15.0): String = """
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
}
