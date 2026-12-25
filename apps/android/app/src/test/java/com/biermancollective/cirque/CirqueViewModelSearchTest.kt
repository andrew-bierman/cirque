package com.biermancollective.cirque

import com.biermancollective.cirque.model.SearchLocationResult
import com.biermancollective.cirque.ui.CirqueViewModel
import com.biermancollective.cirque.ui.MountainsUiState
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import okhttp3.OkHttpClient
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import java.io.IOException
import java.util.concurrent.CopyOnWriteArrayList

@OptIn(ExperimentalCoroutinesApi::class)
@RunWith(RobolectricTestRunner::class)
class CirqueViewModelSearchTest : CirqueViewModelTestBase() {
    private enum class SearchMode { OK, HTTP_500, HTTP_429, OFFLINE, BAD_PAYLOAD }

    @Volatile
    private var searchMode: SearchMode = SearchMode.OK

    private val searchQueries = CopyOnWriteArrayList<String>()

    private fun searchItemJson(slug: String, name: String): String = """
        {
          "slug": "$slug",
          "name": "$name",
          "region": "Remote API",
          "country": "US",
          "latitude": 40.0,
          "longitude": -111.0,
          "elevationM": 3000.0,
          "timezone": "America/Denver",
          "isCurated": true
        }
    """.trimIndent()

    /** Serves the shared resort catalog and a search endpoint that follows [searchMode]. */
    private fun searchClient(): OkHttpClient = okHttpFromHandler { req ->
        when (req.url.encodedPath) {
            "/v1/resorts" -> 200 to loadFixture("resorts.json")
            "/v1/dashboard" -> 200 to loadFixture("dashboard.json")
            "/v1/resorts/search" -> {
                searchQueries.add(req.url.queryParameter("q").orEmpty())
                when (searchMode) {
                    SearchMode.OK -> 200 to "[${searchItemJson("alta", "Alta From API")}]"
                    SearchMode.HTTP_500 -> 500 to """{"error":"search down"}"""
                    SearchMode.HTTP_429 -> 429 to """{"error":"slow down"}"""
                    SearchMode.OFFLINE -> throw IOException("Unable to resolve host")
                    SearchMode.BAD_PAYLOAD -> 200 to "{}"
                }
            }
            else -> 404 to "{}"
        }
    }

    /** Like [searchClient], but the search for [gatedQuery] is held open and then answered with [gatedCode]. */
    private fun gatedSearchClient(gate: RequestGate, gatedQuery: String, gatedCode: Int): OkHttpClient =
        OkHttpClient.Builder()
            .addInterceptor { chain ->
                val req = chain.request()
                when (req.url.encodedPath) {
                    "/v1/resorts" -> jsonResponse(req, 200, loadFixture("resorts.json"))
                    "/v1/dashboard" -> jsonResponse(req, 200, loadFixture("dashboard.json"))
                    "/v1/resorts/search" -> {
                        val query = req.url.queryParameter("q").orEmpty()
                        searchQueries.add(query)
                        if (query == gatedQuery) {
                            gate.hold(chain) {
                                if (gatedCode == 200) {
                                    jsonResponse(req, 200, "[${searchItemJson("alta", "Alta From API")}]")
                                } else {
                                    jsonResponse(req, gatedCode, """{"error":"search down"}""")
                                }
                            }
                        } else {
                            jsonResponse(req, 200, "[${searchItemJson("jackson-hole", "Jackson From API")}]")
                        }
                    }
                    else -> jsonResponse(req, 404, "{}")
                }
            }
            .build()

    private suspend fun loadCatalog(viewModel: CirqueViewModel) {
        viewModel.loadMountains(isRefresh = false)
        viewModel.mountainsState.first { !it.isLoading && it.resorts.isNotEmpty() }
    }

    /** Types [query], lets the 250 ms debounce elapse and waits for the failed search to settle. */
    private suspend fun TestScope.searchExpectingError(
        viewModel: CirqueViewModel,
        query: String,
    ): MountainsUiState {
        viewModel.onSearchQueryChange(query)
        advanceTimeBy(250)
        runCurrent()
        return viewModel.mountainsState.first { !it.isSearching && it.searchError != null }
    }

    @Test
    fun failedSearchFallsBackToTrackedResortsAndSaysOfflineOnlyWhenOffline() = runTest {
        Dispatchers.setMain(UnconfinedTestDispatcher(testScheduler))
        val viewModel = makeViewModel(okHttp = searchClient())
        loadCatalog(viewModel)

        // Name match, with no answer from the API at all.
        searchMode = SearchMode.OFFLINE
        val byName = searchExpectingError(viewModel, "alt")
        assertEquals("Offline search • Showing matching tracked resorts", byName.searchError)
        assertEquals(
            listOf(
                SearchLocationResult(
                    slug = "alta",
                    name = "Alta Ski Area",
                    region = "Utah Wasatch",
                    country = "US",
                    latitude = 40.5885,
                    longitude = -111.638,
                    elevationM = 3374.0,
                    timezone = "America/Denver",
                    isCurated = true,
                ),
            ),
            byName.searchResults,
        )

        // Region match is case-insensitive; the API answered, so this is not "offline".
        searchMode = SearchMode.HTTP_500
        val byRegion = searchExpectingError(viewModel, "WASATCH")
        assertEquals("Search unavailable • Showing matching tracked resorts", byRegion.searchError)
        assertEquals(
            listOf(
                "alta",
                "snowbird",
                "brighton",
                "solitude",
                "park-city",
                "deer-valley",
                "snowbasin",
                "powder-mountain",
            ),
            byRegion.searchResults.map { it.slug },
        )
        assertTrue(byRegion.searchResults.all { it.isCurated })

        // Slug match ("Jackson Hole" has no hyphen in its name), query trimmed for the request only.
        searchMode = SearchMode.HTTP_429
        val bySlug = searchExpectingError(viewModel, "  jackson-hole ")
        assertEquals("Search unavailable • Showing matching tracked resorts", bySlug.searchError)
        assertEquals(listOf("jackson-hole"), bySlug.searchResults.map { it.slug })
        assertEquals("Jackson Hole", bySlug.searchResults.single().name)
        assertEquals("  jackson-hole ", bySlug.searchQuery)

        // A 200 with an unparseable body is also "the API answered".
        searchMode = SearchMode.BAD_PAYLOAD
        val badPayload = searchExpectingError(viewModel, "hokkaido")
        assertEquals("Search unavailable • Showing matching tracked resorts", badPayload.searchError)
        assertEquals(listOf("niseko", "furano"), badPayload.searchResults.map { it.slug })

        assertEquals(listOf("alt", "WASATCH", "jackson-hole", "hokkaido"), searchQueries.toList())
    }

    @Test
    fun failedSearchWithoutALocalMatchSurfacesTheUnderlyingError() = runTest {
        Dispatchers.setMain(UnconfinedTestDispatcher(testScheduler))
        val viewModel = makeViewModel(okHttp = searchClient())
        loadCatalog(viewModel)

        searchMode = SearchMode.HTTP_500
        val httpFailure = searchExpectingError(viewModel, "zzz-nowhere")
        assertTrue(httpFailure.searchResults.isEmpty())
        assertEquals("Cirque weather service is temporarily unavailable (HTTP 500)", httpFailure.searchError)

        searchMode = SearchMode.HTTP_429
        val rateLimited = searchExpectingError(viewModel, "zzz-still-nowhere")
        assertTrue(rateLimited.searchResults.isEmpty())
        assertEquals(
            "Too many requests to Cirque API. Please try again shortly (HTTP 429)",
            rateLimited.searchError,
        )

        searchMode = SearchMode.OFFLINE
        val offline = searchExpectingError(viewModel, "zzz-nowhere-at-all")
        assertTrue(offline.searchResults.isEmpty())
        assertEquals("Unable to resolve host", offline.searchError)
    }

    @Test
    fun failedSearchReplacesEarlierApiResultsWithLocalMatches() = runTest {
        Dispatchers.setMain(UnconfinedTestDispatcher(testScheduler))
        val viewModel = makeViewModel(okHttp = searchClient())
        loadCatalog(viewModel)

        searchMode = SearchMode.OK
        viewModel.onSearchQueryChange("alta")
        advanceTimeBy(250)
        runCurrent()
        val online = viewModel.mountainsState.first { !it.isSearching && it.searchResults.isNotEmpty() }
        assertEquals(listOf("Alta From API"), online.searchResults.map { it.name })
        assertNull(online.searchError)

        searchMode = SearchMode.OFFLINE
        val offline = searchExpectingError(viewModel, "snowb")
        assertEquals(listOf("snowbird", "snowbasin"), offline.searchResults.map { it.slug })
        assertEquals("Offline search • Showing matching tracked resorts", offline.searchError)
    }

    @Test
    fun whitespaceOnlyQueryResetsSearchWithoutARequest() = runTest {
        Dispatchers.setMain(UnconfinedTestDispatcher(testScheduler))
        val okHttp = searchClient()
        val viewModel = makeViewModel(okHttp = okHttp)

        searchMode = SearchMode.OK
        viewModel.onSearchQueryChange("alta")
        advanceTimeBy(250)
        runCurrent()
        viewModel.mountainsState.first { !it.isSearching && it.searchResults.isNotEmpty() }
        assertEquals(listOf("alta"), searchQueries.toList())

        // Whitespace clears the previous results immediately and keeps the raw text in the field.
        viewModel.onSearchQueryChange("   ")
        val reset = viewModel.mountainsState.value
        assertEquals("   ", reset.searchQuery)
        assertFalse(reset.isSearching)
        assertTrue(reset.searchResults.isEmpty())
        assertNull(reset.searchError)

        // Whitespace typed during the debounce cancels the pending search.
        viewModel.onSearchQueryChange("snow")
        assertTrue(viewModel.mountainsState.value.isSearching)
        advanceTimeBy(100)
        runCurrent()
        viewModel.onSearchQueryChange(" \t ")
        assertFalse(viewModel.mountainsState.value.isSearching)
        advanceTimeBy(1_000)
        runCurrent()
        assertTrue(awaitHttpIdle(okHttp))

        assertEquals("Expected no request for the cancelled or blank queries", listOf("alta"), searchQueries.toList())
        assertTrue(viewModel.mountainsState.value.searchResults.isEmpty())
        assertFalse(viewModel.mountainsState.value.isSearching)
    }

    @Test
    fun searchFailureArrivingAfterClearSearchIsDropped() = runTest {
        Dispatchers.setMain(UnconfinedTestDispatcher(testScheduler))
        val gate = RequestGate()
        val okHttp = gatedSearchClient(gate, gatedQuery = "alta", gatedCode = 500)
        val viewModel = makeViewModel(okHttp = okHttp)
        // With the catalog loaded, a leaked failure would show local matches and an error.
        loadCatalog(viewModel)

        try {
            viewModel.onSearchQueryChange("alta")
            advanceTimeBy(250)
            runCurrent()
            assertTrue("Expected the search request to start", awaitLatch(gate.started))
            assertTrue(viewModel.mountainsState.value.isSearching)

            viewModel.clearSearch()
            gate.release.countDown()
            assertTrue("Expected the search request to finish", awaitLatch(gate.finished))
            assertTrue("Expected OkHttp to settle", awaitHttpIdle(okHttp))
            assertTrue("Expected the stale search call to be cancelled", gate.canceledWhenReleased.get())

            val settled = viewModel.mountainsState.value
            assertEquals("", settled.searchQuery)
            assertFalse(settled.isSearching)
            assertTrue(settled.searchResults.isEmpty())
            assertNull(settled.searchError)
        } finally {
            gate.release.countDown()
        }
    }

    @Test
    fun searchResponseForAnOlderQueryIsDroppedOnceANewerQueryIsTyped() = runTest {
        Dispatchers.setMain(UnconfinedTestDispatcher(testScheduler))
        val gate = RequestGate()
        val okHttp = gatedSearchClient(gate, gatedQuery = "alta", gatedCode = 200)
        val viewModel = makeViewModel(okHttp = okHttp)

        try {
            viewModel.onSearchQueryChange("alta")
            advanceTimeBy(250)
            runCurrent()
            assertTrue("Expected the first search request to start", awaitLatch(gate.started))

            viewModel.onSearchQueryChange("jackson")
            advanceTimeBy(250)
            runCurrent()
            val newer = viewModel.mountainsState.first { !it.isSearching && it.searchResults.isNotEmpty() }
            assertEquals(listOf("jackson-hole"), newer.searchResults.map { it.slug })

            gate.release.countDown()
            assertTrue("Expected the first search request to finish", awaitLatch(gate.finished))
            assertTrue("Expected OkHttp to settle", awaitHttpIdle(okHttp))
            assertTrue("Expected the stale search call to be cancelled", gate.canceledWhenReleased.get())

            val settled = viewModel.mountainsState.value
            assertEquals("jackson", settled.searchQuery)
            assertEquals(listOf("jackson-hole"), settled.searchResults.map { it.slug })
            assertNull(settled.searchError)
            assertFalse(settled.isSearching)
            assertEquals(listOf("alta", "jackson"), searchQueries.toList())
        } finally {
            gate.release.countDown()
        }
    }
}
