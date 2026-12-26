package com.biermancollective.cirque

import com.biermancollective.cirque.data.CirqueApiClient
import com.biermancollective.cirque.model.DashboardResponse
import com.biermancollective.cirque.model.LiveVerificationSummary
import com.biermancollective.cirque.model.PowderAlertRule
import com.biermancollective.cirque.model.Resort
import com.biermancollective.cirque.util.ThemePreference
import com.biermancollective.cirque.util.UnitSystem
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.first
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
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong

@OptIn(ExperimentalCoroutinesApi::class)
@RunWith(RobolectricTestRunner::class)
class CirqueViewModelLoadTest : CirqueViewModelTestBase() {
    private val json = CirqueApiClient.json
    private val serverError = "Cirque weather service is temporarily unavailable (HTTP 500)"

    private fun fixtureResorts(): List<Resort> = json.decodeFromString(loadFixture("resorts.json"))

    private fun fixtureDashboard(): DashboardResponse = json.decodeFromString(loadFixture("dashboard.json"))

    private fun fixtureLiveSummary(): LiveVerificationSummary =
        json.decodeFromString(loadFixture("live-verification-summary.json"))

    /** Bounded wait for a preference StateFlow, with a readable failure instead of a hung collector. */
    private suspend fun <T> awaitValue(flow: StateFlow<T>, expected: T) {
        awaitCondition { flow.value == expected }
        assertEquals(expected, flow.value)
    }

    // ---- loadMountains ----

    @Test
    fun loadMountainsWithBothEndpointsDownAndNoCacheSurfacesTheResortsError() = runTest {
        Dispatchers.setMain(UnconfinedTestDispatcher(testScheduler))
        val viewModel = makeViewModel(
            okHttp = okHttpFromHandler { req ->
                when (req.url.encodedPath) {
                    "/v1/resorts" -> 500 to """{"error":"resorts down"}"""
                    else -> 404 to """{"error":"Not found"}"""
                }
            },
        )

        viewModel.loadMountains(isRefresh = false)
        val state = viewModel.mountainsState.first { !it.isLoading }

        assertTrue(state.resorts.isEmpty())
        assertNull(state.dashboard)
        // The resorts failure wins over the dashboard's 404.
        assertEquals(serverError, state.errorMessage)
        assertFalse(state.isShowingCachedData)
        assertNull(state.cachedAtEpochMs)
        assertFalse(state.isRefreshing)
    }

    @Test
    fun loadMountainsWithBothEndpointsDownServesTheDiskCache() = runTest {
        Dispatchers.setMain(UnconfinedTestDispatcher(testScheduler))
        val resortsCachedAt = 1_765_000_000_000L
        val dashboardCachedAt = 1_765_000_060_000L
        val now = AtomicLong(resortsCachedAt)
        val diskCache = makeDiskCache(clock = { now.get() })
        diskCache.saveResorts(fixtureResorts())
        now.set(dashboardCachedAt)
        diskCache.saveDashboard(fixtureDashboard())
        now.set(1_765_000_999_000L)

        val viewModel = makeViewModel(
            okHttp = okHttpFromHandler { 500 to """{"error":"down"}""" },
            diskCache = diskCache,
        )

        viewModel.loadMountains(isRefresh = false)
        val state = viewModel.mountainsState.first { !it.isLoading }

        assertEquals(32, state.resorts.size)
        assertEquals("alta", state.resorts.first().slug)
        assertEquals(42, state.dashboard?.totalResortsTracked)
        assertTrue(state.isShowingCachedData)
        // When both come from disk the banner shows the dashboard's timestamp.
        assertEquals(dashboardCachedAt, state.cachedAtEpochMs)
        assertNull(state.errorMessage)
    }

    @Test
    fun loadMountainsWithResortsDownUsesCachedResortsBesideTheLiveDashboard() = runTest {
        Dispatchers.setMain(UnconfinedTestDispatcher(testScheduler))
        val resortsCachedAt = 1_765_000_000_000L
        val loadedAt = 1_765_000_500_000L
        val now = AtomicLong(resortsCachedAt)
        val diskCache = makeDiskCache(clock = { now.get() })
        diskCache.saveResorts(fixtureResorts())
        now.set(loadedAt)

        val viewModel = makeViewModel(
            okHttp = okHttpFromHandler { req ->
                when (req.url.encodedPath) {
                    "/v1/resorts" -> 500 to """{"error":"resorts down"}"""
                    "/v1/dashboard" -> 200 to loadFixture("dashboard.json")
                    else -> 404 to "{}"
                }
            },
            diskCache = diskCache,
        )

        viewModel.loadMountains(isRefresh = false)
        val state = viewModel.mountainsState.first { !it.isLoading }

        assertEquals(32, state.resorts.size)
        assertEquals("alta", state.dashboard?.topResortSlug)
        assertTrue(state.isShowingCachedData)
        assertEquals("Expected the cached resorts' timestamp", resortsCachedAt, state.cachedAtEpochMs)
        assertNull(state.errorMessage)
        // The live dashboard was written through to disk at load time.
        assertEquals(loadedAt, diskCache.loadDashboard()?.cachedAtEpochMs)
        assertEquals(resortsCachedAt, diskCache.loadResorts()?.cachedAtEpochMs)
    }

    @Test
    fun loadMountainsRetryClearsTheErrorWhileLoadingAndRecovers() = runTest {
        Dispatchers.setMain(UnconfinedTestDispatcher(testScheduler))
        val failing = AtomicBoolean(true)
        val retryGate = CountDownLatch(1)
        val viewModel = makeViewModel(
            okHttp = okHttpFromHandler { req ->
                if (failing.get()) {
                    500 to """{"error":"down"}"""
                } else {
                    retryGate.await(10, TimeUnit.SECONDS)
                    when (req.url.encodedPath) {
                        "/v1/resorts" -> 200 to loadFixture("resorts.json")
                        "/v1/dashboard" -> 200 to loadFixture("dashboard.json")
                        else -> 404 to "{}"
                    }
                }
            },
        )

        try {
            viewModel.loadMountains(isRefresh = false)
            val failed = viewModel.mountainsState.first { !it.isLoading }
            assertEquals(serverError, failed.errorMessage)

            failing.set(false)
            viewModel.loadMountains(isRefresh = false)
            val retrying = viewModel.mountainsState.value
            assertNull("Retry must clear the previous error", retrying.errorMessage)
            assertTrue("Retry with no resorts should show the loading state", retrying.isLoading)
            assertFalse(retrying.isRefreshing)

            retryGate.countDown()
            val recovered = viewModel.mountainsState.first { !it.isLoading && it.resorts.isNotEmpty() }
            assertEquals(32, recovered.resorts.size)
            assertNotNull(recovered.dashboard)
            assertNull(recovered.errorMessage)
            assertFalse(recovered.isShowingCachedData)
            assertNull(recovered.cachedAtEpochMs)
        } finally {
            retryGate.countDown()
        }
    }

    // ---- loadAccuracy ----

    @Test
    fun loadAccuracyWithNothingAvailableSurfacesAnErrorAndRetrySucceeds() = runTest {
        Dispatchers.setMain(UnconfinedTestDispatcher(testScheduler))
        val failing = AtomicBoolean(true)
        val viewModel = makeViewModel(
            okHttp = okHttpFromHandler { req ->
                when (req.url.encodedPath) {
                    "/v1/accuracy/live-summary" -> if (failing.get()) {
                        500 to """{"error":"live down"}"""
                    } else {
                        200 to loadFixture("live-verification-summary.json")
                    }
                    "/v1/accuracy" -> if (failing.get()) {
                        404 to """{"error":"Not found"}"""
                    } else {
                        200 to loadFixture("accuracy-scorecard.json")
                    }
                    else -> 404 to "{}"
                }
            },
        )

        viewModel.loadAccuracy(isRefresh = false)
        val failed = viewModel.accuracyState.first { !it.isLoading }
        assertNull(failed.liveSummary)
        assertNull(failed.scorecard)
        // The live-summary failure wins over the scorecard's 404.
        assertEquals(serverError, failed.errorMessage)
        assertFalse(failed.isShowingCachedData)
        assertNull(failed.cachedAtEpochMs)

        failing.set(false)
        viewModel.loadAccuracy(isRefresh = false)
        val recovered = viewModel.accuracyState.first { !it.isLoading && it.liveSummary != null }
        assertEquals(148, recovered.liveSummary?.sampleCount)
        assertEquals(5, recovered.scorecard?.models?.size)
        assertNull(recovered.errorMessage)
        assertFalse(recovered.isShowingCachedData)
        assertNull(recovered.cachedAtEpochMs)
    }

    @Test
    fun loadAccuracyWithBothEndpointsDownServesTheCachedLiveSummary() = runTest {
        Dispatchers.setMain(UnconfinedTestDispatcher(testScheduler))
        val cachedAt = 1_765_000_000_000L
        val diskCache = makeDiskCache(clock = { cachedAt })
        diskCache.saveLiveVerificationSummary(fixtureLiveSummary())

        val viewModel = makeViewModel(
            okHttp = okHttpFromHandler { 500 to """{"error":"down"}""" },
            diskCache = diskCache,
        )

        viewModel.loadAccuracy(isRefresh = false)
        val state = viewModel.accuracyState.first { !it.isLoading }

        assertEquals(148, state.liveSummary?.sampleCount)
        assertNull(state.scorecard)
        assertTrue(state.isShowingCachedData)
        assertEquals(cachedAt, state.cachedAtEpochMs)
        assertNull(state.errorMessage)
    }

    @Test
    fun loadAccuracyColdStartWithOnlyTheScorecardShowsItWithoutAnError() = runTest {
        Dispatchers.setMain(UnconfinedTestDispatcher(testScheduler))
        val viewModel = makeViewModel(
            okHttp = okHttpFromHandler { req ->
                when (req.url.encodedPath) {
                    "/v1/accuracy/live-summary" -> 500 to """{"error":"live down"}"""
                    "/v1/accuracy" -> 200 to loadFixture("accuracy-scorecard.json")
                    else -> 404 to "{}"
                }
            },
        )

        viewModel.loadAccuracy(isRefresh = false)
        val state = viewModel.accuracyState.first { !it.isLoading }

        assertEquals("Cirque Wasatch Historical Verification", state.scorecard?.benchmarkName)
        assertNull(state.liveSummary)
        assertFalse(state.isShowingCachedData)
        assertNull(state.cachedAtEpochMs)
        // Questionable: the live-summary failure is silent here, nothing tells the user that half the screen is missing.
        assertNull(state.errorMessage)
    }

    // ---- loadCompare ----

    @Test
    fun savedOnlyCompareWithNoSavedResortsClearsItemsWithoutARequest() = runTest {
        Dispatchers.setMain(UnconfinedTestDispatcher(testScheduler))
        val compareSlugParams = CopyOnWriteArrayList<String>()
        val okHttp = okHttpFromHandler { req ->
            if (req.url.encodedPath == "/v1/compare") {
                compareSlugParams.add(req.url.queryParameter("slugs") ?: "<none>")
                200 to "[${compareItemJson("alta", "Alta")}]"
            } else {
                404 to "{}"
            }
        }
        val viewModel = makeViewModel(okHttp = okHttp)

        viewModel.loadCompare(isRefresh = false)
        val all = viewModel.compareState.first { !it.isLoading && it.items.isNotEmpty() }
        assertEquals(listOf("alta"), all.items.map { it.slug })
        assertEquals(listOf("<none>"), compareSlugParams.toList())

        viewModel.setCompareSavedOnly(true)
        val savedOnly = viewModel.compareState.value
        assertTrue(savedOnly.savedOnly)
        assertTrue("Unfiltered items must not linger under the saved-only filter", savedOnly.items.isEmpty())
        assertFalse(savedOnly.isLoading)
        assertFalse(savedOnly.isRefreshing)
        assertNull(savedOnly.errorMessage)

        assertTrue(awaitHttpIdle(okHttp))
        assertEquals("Expected no saved-only request", listOf("<none>"), compareSlugParams.toList())
        assertTrue(viewModel.compareState.value.items.isEmpty())
    }

    @Test
    fun savedOnlyCompareRequestsSavedSlugsInSortedOrder() = runTest {
        Dispatchers.setMain(UnconfinedTestDispatcher(testScheduler))
        val compareSlugParams = CopyOnWriteArrayList<String>()
        val preferences = makePreferences()
        preferences.toggleSavedResort("snowbird")
        preferences.toggleSavedResort("jackson-hole")
        preferences.toggleSavedResort("alta")

        val okHttp = okHttpFromHandler { req ->
            if (req.url.encodedPath == "/v1/compare") {
                val slugs = req.url.queryParameter("slugs")
                compareSlugParams.add(slugs ?: "<none>")
                val items = slugs.orEmpty().split(",").filter { it.isNotEmpty() }
                    .joinToString(",") { compareItemJson(it, it) }
                200 to "[$items]"
            } else {
                404 to "{}"
            }
        }
        val viewModel = makeViewModel(okHttp = okHttp, preferences = preferences)
        viewModel.savedResortSlugs.first { it.size == 3 }

        viewModel.setCompareSavedOnly(true)
        val state = viewModel.compareState.first { !it.isLoading && !it.isRefreshing && it.items.isNotEmpty() }

        assertEquals(listOf("alta", "jackson-hole", "snowbird"), state.items.map { it.slug })
        assertTrue(compareSlugParams.isNotEmpty())
        // The saved-slugs collector may trigger one extra reload; every request must still be sorted.
        assertEquals(setOf("alta,jackson-hole,snowbird"), compareSlugParams.toSet())
    }

    @Test
    fun loadCompareWithNothingToShowSurfacesAnErrorAndRetrySucceeds() = runTest {
        Dispatchers.setMain(UnconfinedTestDispatcher(testScheduler))
        val failing = AtomicBoolean(true)
        val viewModel = makeViewModel(
            okHttp = okHttpFromHandler { req ->
                if (req.url.encodedPath == "/v1/compare" && !failing.get()) {
                    200 to "[${compareItemJson("alta", "Alta")},${compareItemJson("snowbird", "Snowbird")}]"
                } else {
                    500 to """{"error":"down"}"""
                }
            },
        )

        viewModel.loadCompare(isRefresh = false)
        val failed = viewModel.compareState.first { !it.isLoading && it.errorMessage != null }
        assertTrue(failed.items.isEmpty())
        assertEquals(serverError, failed.errorMessage)

        failing.set(false)
        viewModel.loadCompare(isRefresh = false)
        val recovered = viewModel.compareState.first { !it.isLoading && it.items.isNotEmpty() }
        assertEquals(listOf("alta", "snowbird"), recovered.items.map { it.slug })
        assertNull(recovered.errorMessage)
        assertFalse(recovered.isRefreshing)
    }

    @Test
    fun compareNamesTheResortsTheApiHasNoForecastFor() = runTest {
        Dispatchers.setMain(UnconfinedTestDispatcher(testScheduler))
        val okHttp = OkHttpClient.Builder()
            .addInterceptor { chain ->
                jsonResponse(chain.request(), 200, "[${compareItemJson("alta", "Alta")}]").newBuilder()
                    .header("X-Cirque-Unavailable-Slugs", "snowbird, brighton")
                    .build()
            }
            .build()
        val viewModel = makeViewModel(okHttp = okHttp)

        viewModel.loadCompare(isRefresh = false)
        val state = viewModel.compareState.first { !it.isLoading && it.items.isNotEmpty() }

        assertEquals(listOf("alta"), state.items.map { it.slug })
        assertEquals(listOf("snowbird", "brighton"), state.unavailableSlugs)
    }

    @Test
    fun compareFallingBackToTheDashboardStillNamesMissingResorts() = runTest {
        Dispatchers.setMain(UnconfinedTestDispatcher(testScheduler))
        val dashboard = fixtureDashboard()
        assertTrue("The fixture should list a missing resort", dashboard.unavailableSlugs.isNotEmpty())
        val viewModel = makeViewModel(
            okHttp = okHttpFromHandler { req ->
                when (req.url.encodedPath) {
                    "/v1/resorts" -> 200 to loadFixture("resorts.json")
                    "/v1/dashboard" -> 200 to loadFixture("dashboard.json")
                    else -> 500 to "{}"
                }
            },
        )
        viewModel.loadMountains(isRefresh = false)
        viewModel.mountainsState.first { !it.isLoading && it.dashboard != null }

        viewModel.loadCompare(isRefresh = false)
        val state = viewModel.compareState.first { !it.isLoading && it.items.isNotEmpty() }

        assertEquals(dashboard.leaders.map { it.slug }, state.items.map { it.slug })
        assertEquals(dashboard.unavailableSlugs, state.unavailableSlugs)
    }

    @Test
    fun aFailedCompareRefreshKeepsTheRowsAndTheirMissingResortNames() = runTest {
        Dispatchers.setMain(UnconfinedTestDispatcher(testScheduler))
        val failing = AtomicBoolean(false)
        val okHttp = OkHttpClient.Builder()
            .addInterceptor { chain ->
                val req = chain.request()
                when {
                    req.url.encodedPath == "/v1/resorts" -> jsonResponse(req, 200, loadFixture("resorts.json"))
                    req.url.encodedPath == "/v1/dashboard" -> jsonResponse(req, 200, loadFixture("dashboard.json"))
                    failing.get() -> jsonResponse(req, 500, "{}")
                    else -> jsonResponse(
                        req,
                        200,
                        "[${compareItemJson("alta", "Alta")},${compareItemJson("snowbird", "Snowbird")}]",
                    ).newBuilder()
                        .header("X-Cirque-Unavailable-Slugs", "brighton, solitude")
                        .build()
                }
            }
            .build()
        val viewModel = makeViewModel(okHttp = okHttp)
        // A loaded dashboard names other missing resorts, which must not replace the ones beside these rows.
        viewModel.loadMountains(isRefresh = false)
        viewModel.mountainsState.first { !it.isLoading && it.dashboard != null }
        viewModel.loadCompare(isRefresh = false)
        viewModel.compareState.first { !it.isLoading && it.items.isNotEmpty() }

        failing.set(true)
        viewModel.loadCompare(isRefresh = true)
        assertTrue(awaitHttpIdle(okHttp))
        val state = viewModel.compareState.first { !it.isRefreshing }

        assertEquals(listOf("alta", "snowbird"), state.items.map { it.slug })
        assertEquals(listOf("brighton", "solitude"), state.unavailableSlugs)
        assertNull(state.errorMessage)
    }

    @Test
    fun savedOnlyCompareDoesNotNameUnsavedResortsAsMissing() = runTest {
        Dispatchers.setMain(UnconfinedTestDispatcher(testScheduler))
        val dashboard = json.encodeToString(
            fixtureDashboard().copy(unavailableSlugs = listOf("mt-baker", "brighton")),
        )
        val preferences = makePreferences()
        preferences.toggleSavedResort("alta")
        preferences.toggleSavedResort("mt-baker")
        val viewModel = makeViewModel(
            okHttp = okHttpFromHandler { req ->
                when (req.url.encodedPath) {
                    "/v1/resorts" -> 200 to loadFixture("resorts.json")
                    "/v1/dashboard" -> 200 to dashboard
                    else -> 500 to "{}"
                }
            },
            preferences = preferences,
        )
        viewModel.savedResortSlugs.first { it.size == 2 }
        viewModel.loadMountains(isRefresh = false)
        viewModel.mountainsState.first { !it.isLoading && it.dashboard != null }

        viewModel.setCompareSavedOnly(true)
        val state = viewModel.compareState.first { !it.isLoading && it.items.isNotEmpty() }

        assertEquals(listOf("alta"), state.items.map { it.slug })
        assertEquals(listOf("mt-baker"), state.unavailableSlugs)
    }

    @Test
    fun savedMountainsShowBeforeTheNetworkAnswers() = runTest {
        Dispatchers.setMain(UnconfinedTestDispatcher(testScheduler))
        val savedAt = 1_765_000_000_000L
        val diskCache = makeDiskCache(clock = { savedAt })
        diskCache.saveResorts(fixtureResorts().take(2))
        diskCache.saveDashboard(fixtureDashboard())
        val release = CountDownLatch(1)
        val viewModel = makeViewModel(
            okHttp = okHttpFromHandler { req ->
                release.await(10, TimeUnit.SECONDS)
                when (req.url.encodedPath) {
                    "/v1/resorts" -> 200 to loadFixture("resorts.json")
                    "/v1/dashboard" -> 200 to loadFixture("dashboard.json")
                    else -> 404 to "{}"
                }
            },
            diskCache = diskCache,
        )

        try {
            viewModel.loadMountains(isRefresh = false)
            val early = viewModel.mountainsState.first { it.resorts.isNotEmpty() }
            assertEquals(2, early.resorts.size)
            assertTrue(early.isShowingCachedData)
            assertEquals(savedAt, early.cachedAtEpochMs)
            assertTrue("The network has not answered yet", early.isLoading)

            release.countDown()
            val fresh = viewModel.mountainsState.first { !it.isLoading }
            assertEquals(32, fresh.resorts.size)
            assertFalse(fresh.isShowingCachedData)
        } finally {
            release.countDown()
        }
    }

    // ---- preference pass-throughs ----

    @Test
    fun savedResortUnitAndThemeChangesFlowThroughToStateAndStorage() = runTest {
        Dispatchers.setMain(UnconfinedTestDispatcher(testScheduler))
        val preferences = makePreferences()
        val viewModel = makeViewModel(okHttp = okHttpFromHandler { 404 to "{}" }, preferences = preferences)

        viewModel.toggleSavedResort("alta")
        awaitValue(viewModel.savedResortSlugs, setOf("alta"))
        viewModel.toggleSavedResort("snowbird")
        awaitValue(viewModel.savedResortSlugs, setOf("alta", "snowbird"))
        viewModel.toggleSavedResort("alta")
        awaitValue(viewModel.savedResortSlugs, setOf("snowbird"))
        assertEquals(setOf("snowbird"), preferences.savedResortSlugs.first())

        viewModel.setUnitSystem(UnitSystem.METRIC)
        awaitValue(viewModel.unitSystem, UnitSystem.METRIC)
        assertEquals(UnitSystem.METRIC, preferences.unitSystem.first())
        viewModel.setUnitSystem(UnitSystem.IMPERIAL)
        awaitValue(viewModel.unitSystem, UnitSystem.IMPERIAL)

        viewModel.setThemePreference(ThemePreference.DARK)
        awaitValue(viewModel.themePreference, ThemePreference.DARK)
        assertEquals(ThemePreference.DARK, preferences.themePreference.first())
        viewModel.setThemePreference(ThemePreference.LIGHT)
        awaitValue(viewModel.themePreference, ThemePreference.LIGHT)
    }

    @Test
    fun powderAlertRulesCanBeAddedToggledAndDeleted() = runTest {
        Dispatchers.setMain(UnconfinedTestDispatcher(testScheduler))
        val preferences = makePreferences()
        val viewModel = makeViewModel(okHttp = okHttpFromHandler { 404 to "{}" }, preferences = preferences)
        val anyResort = PowderAlertRule(id = "any")
        val altaDeep = PowderAlertRule(
            id = "alta-deep",
            resortSlug = "alta",
            minSnow24hCm = 30.0,
            minPowderScore = 9.0,
        )

        viewModel.addPowderAlertRule(anyResort)
        awaitValue(viewModel.powderAlertRules, listOf(anyResort))
        viewModel.addPowderAlertRule(altaDeep)
        awaitValue(viewModel.powderAlertRules, listOf(anyResort, altaDeep))

        viewModel.togglePowderAlertRule("alta-deep")
        awaitValue(viewModel.powderAlertRules, listOf(anyResort, altaDeep.copy(isEnabled = false)))
        viewModel.togglePowderAlertRule("alta-deep")
        awaitValue(viewModel.powderAlertRules, listOf(anyResort, altaDeep))

        // Unknown ids must change nothing, so only the real delete shows in the result.
        viewModel.togglePowderAlertRule("missing")
        viewModel.deletePowderAlertRule("missing")
        viewModel.deletePowderAlertRule("any")
        awaitValue(viewModel.powderAlertRules, listOf(altaDeep))
        assertEquals(listOf(altaDeep), preferences.powderAlertRules.first())
    }
}
