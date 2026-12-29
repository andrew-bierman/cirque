package com.biermancollective.cirque

import android.app.Application
import androidx.compose.foundation.layout.Column
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.semantics.ProgressBarRangeInfo
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasProgressBarRangeInfo
import androidx.compose.ui.test.hasScrollAction
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.StateRestorationTester
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onFirst
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performScrollToNode
import androidx.compose.ui.test.performTextInput
import androidx.datastore.preferences.core.PreferenceDataStoreFactory
import androidx.test.core.app.ApplicationProvider
import com.biermancollective.cirque.data.CirqueApiClient
import com.biermancollective.cirque.data.CirquePreferences
import com.biermancollective.cirque.data.ForecastDiskCache
import com.biermancollective.cirque.model.AccuracyScorecard
import com.biermancollective.cirque.model.AlertSeverity
import com.biermancollective.cirque.model.AlertsResponse
import com.biermancollective.cirque.model.CompareResortItem
import com.biermancollective.cirque.model.DashboardResponse
import com.biermancollective.cirque.model.ForecastResponse
import com.biermancollective.cirque.model.LightningRisk
import com.biermancollective.cirque.model.LiveVerificationSummary
import com.biermancollective.cirque.model.Resort
import com.biermancollective.cirque.model.SearchLocationResult
import com.biermancollective.cirque.model.SeasonMode
import com.biermancollective.cirque.model.SnowQuality
import com.biermancollective.cirque.model.SnowRange
import com.biermancollective.cirque.model.SummerMetrics
import com.biermancollective.cirque.model.TrailCondition
import com.biermancollective.cirque.model.TravelCorridorResponse
import com.biermancollective.cirque.model.WeatherAlert
import com.biermancollective.cirque.ui.AccuracyScreen
import com.biermancollective.cirque.ui.AccuracyUiState
import com.biermancollective.cirque.ui.CirqueApp
import com.biermancollective.cirque.ui.CirqueViewModel
import com.biermancollective.cirque.ui.CompareScreen
import com.biermancollective.cirque.ui.CompareUiState
import com.biermancollective.cirque.ui.ForecastUiState
import com.biermancollective.cirque.ui.MapScreen
import com.biermancollective.cirque.ui.MountainsScreen
import com.biermancollective.cirque.ui.MountainsUiState
import com.biermancollective.cirque.ui.ResortForecastScreen
import com.biermancollective.cirque.ui.SettingsScreen
import com.biermancollective.cirque.ui.TravelCorridorCard
import com.biermancollective.cirque.ui.theme.CirqueTheme
import com.biermancollective.cirque.util.ThemePreference
import com.biermancollective.cirque.util.UnitSystem
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.shadows.ShadowLooper
import java.io.File
import java.nio.file.Files
import java.time.Instant
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit

@RunWith(RobolectricTestRunner::class)
class ComposeUiTest {
    @get:Rule
    val composeRule = createComposeRule()

    private lateinit var tempDir: File
    private lateinit var storeScope: CoroutineScope

    @Before
    fun setUp() {
        tempDir = Files.createTempDirectory("cirque-compose-test").toFile()
        storeScope = CoroutineScope(Dispatchers.IO + SupervisorJob())
    }

    @After
    fun tearDown() {
        storeScope.cancel()
        tempDir.deleteRecursively()
    }

    private fun makeAppViewModel(
        routes: Map<String, Pair<Int, String>>,
        autoLoad: Boolean = false,
    ): CirqueViewModel {
        val okHttp = OkHttpClient.Builder()
            .addInterceptor { chain ->
                val req = chain.request()
                val (code, body) = routes[req.url.encodedPath] ?: (404 to """{"error":"Not found"}""")
                Response.Builder()
                    .request(req)
                    .protocol(Protocol.HTTP_1_1)
                    .code(code)
                    .message(if (code in 200..299) "OK" else "Error")
                    .body(body.toResponseBody("application/json".toMediaType()))
                    .build()
            }
            .build()
        val app = ApplicationProvider.getApplicationContext<Application>()
        val dataStore = PreferenceDataStoreFactory.create(
            scope = storeScope,
            produceFile = { File(tempDir, "prefs_${UUID.randomUUID()}.preferences_pb") },
        )
        return CirqueViewModel(
            application = app,
            apiClient = CirqueApiClient(baseUrl = "https://api.cirque.test/v1", client = okHttp),
            preferences = CirquePreferences(dataStore),
            diskCache = ForecastDiskCache(File(tempDir, "cache_${UUID.randomUUID()}")),
            autoLoad = autoLoad,
        )
    }

    private fun singleAltaResortJson(): String = """
        [
          {
            "slug": "alta",
            "name": "Alta",
            "region": "Wasatch",
            "country": "US",
            "timezone": "America/Denver",
            "latitude": 40.588,
            "longitude": -111.638,
            "primaryAspect": "N",
            "featured": true,
            "bands": {
              "base": { "key": "base", "label": "Base", "elevationM": 2600.0, "elevationFt": 8530.0 },
              "mid": { "key": "mid", "label": "Mid", "elevationM": 2950.0, "elevationFt": 9678.0 },
              "summit": { "key": "summit", "label": "Summit", "elevationM": 3370.0, "elevationFt": 11056.0 }
            },
            "stations": []
          }
        ]
    """.trimIndent()

    private fun loadFixture(name: String): String {
        val candidates = listOf(
            File("../../packages/contracts/fixtures/$name"),
            File("../../../packages/contracts/fixtures/$name"),
            File("packages/contracts/fixtures/$name"),
        )
        return candidates.first { it.exists() }.readText()
    }

    @Test
    fun compareScreenDisplaysResortsAndTriggersSelection() {
        var selectedSlug: String? = null
        val item = CompareResortItem(
            slug = "alta",
            name = "Alta",
            region = "Utah",
            country = "US",
            midElevationM = 2895.0,
            snow24h = SnowRange(15.0, 20.0, 28.0),
            snow48h = SnowRange(25.0, 35.0, 45.0),
            snow7d = SnowRange(40.0, 55.0, 70.0),
            avgSlr24h = 14.0,
            snowQuality = SnowQuality.BLOWER,
            powderScore = 9.1,
            confidencePct = 88.0,
            currentTempC = -6.0,
            windHoldRisk = "low",
        )

        composeRule.setContent {
            CirqueTheme {
                CompareScreen(
                    state = CompareUiState(items = listOf(item)),
                    savedSlugs = setOf("alta"),
                    unitSystem = UnitSystem.IMPERIAL,
                    onRefresh = {},
                    onSelectSort = {},
                    onToggleSavedOnly = {},
                    onSelectResort = { selectedSlug = it },
                )
            }
        }

        composeRule.onNodeWithTag("compare_screen").assertIsDisplayed()
        composeRule.onNodeWithText("Alta").assertIsDisplayed()
        composeRule.onNodeWithText("Alta").performClick()
        assertEquals("alta", selectedSlug)
    }

    @Test
    fun compareScreenDisplaysErrorAndRetryInsteadOfEmptySavedState() {
        var retried = false
        composeRule.setContent {
            CirqueTheme {
                CompareScreen(
                    state = CompareUiState(
                        savedOnly = true,
                        items = emptyList(),
                        errorMessage = "Cirque weather service is temporarily unavailable (HTTP 503)",
                    ),
                    savedSlugs = setOf("alta"),
                    unitSystem = UnitSystem.IMPERIAL,
                    onRefresh = { retried = true },
                    onSelectSort = {},
                    onToggleSavedOnly = {},
                    onSelectResort = {},
                )
            }
        }

        composeRule.onNodeWithText("Cirque weather service is temporarily unavailable (HTTP 503)").assertIsDisplayed()
        // The error card replaces the empty-saved copy rather than stacking with it.
        composeRule.onNodeWithText("No saved resorts to compare").assertDoesNotExist()
        assertFalse(retried)
        composeRule.onNodeWithText("Retry").performClick()
        assertTrue(retried)
    }

    @Test
    fun compareScreenDisplaysEmptySavedResortsMessage() {
        composeRule.setContent {
            CirqueTheme {
                CompareScreen(
                    state = CompareUiState(savedOnly = true, items = emptyList()),
                    savedSlugs = emptySet(),
                    unitSystem = UnitSystem.IMPERIAL,
                    onRefresh = {},
                    onSelectSort = {},
                    onToggleSavedOnly = {},
                    onSelectResort = {},
                )
            }
        }

        composeRule.onNodeWithText("No saved resorts to compare").assertIsDisplayed()
    }

    @Test
    fun mapScreenDisplaysResortsAndOpensForecast() {
        val resorts = CirqueApiClient.json.decodeFromString<List<Resort>>(loadFixture("resorts.json"))
        var openedSlug: String? = null

        composeRule.setContent {
            CirqueTheme {
                MapScreen(
                    resorts = resorts.take(5),
                    leaders = emptyList(),
                    unitSystem = UnitSystem.IMPERIAL,
                    onSelectResort = { openedSlug = it },
                )
            }
        }

        composeRule.onNodeWithTag("map_screen").assertIsDisplayed()
        composeRule.onNodeWithText("Forecast").performClick()
        assertEquals(resorts.first().slug, openedSlug)
    }

    @Test
    fun settingsScreenTogglesSeasonMode() {
        var chosenSeason = SeasonMode.WINTER
        composeRule.setContent {
            CirqueTheme {
                SettingsScreen(
                    unitSystem = UnitSystem.IMPERIAL,
                    themePreference = ThemePreference.SYSTEM,
                    seasonMode = SeasonMode.WINTER,
                    onSelectUnitSystem = {},
                    onSelectThemePreference = {},
                    onSelectSeasonMode = { chosenSeason = it },
                )
            }
        }

        composeRule.onNodeWithText("Winter (Snow & Powder)").assertIsSelected()
        composeRule.onNodeWithText("Summer (Alpine Trails & Lightning)").performClick()
        assertEquals(SeasonMode.SUMMER, chosenSeason)
    }

    @Test
    fun mountainsScreenDisplaysDashboardAndSavedResorts() {
        val resorts = CirqueApiClient.json.decodeFromString<List<Resort>>(loadFixture("resorts.json")).take(3)
        val dashboard = CirqueApiClient.json.decodeFromString<DashboardResponse>(loadFixture("dashboard.json"))
        var selectedSlug: String? = null

        composeRule.setContent {
            CirqueTheme {
                MountainsScreen(
                    state = MountainsUiState(
                        resorts = resorts,
                        dashboard = dashboard,
                    ),
                    savedSlugs = setOf(resorts.first().slug),
                    unitSystem = UnitSystem.IMPERIAL,
                    onSearchQueryChange = {},
                    onClearSearch = {},
                    onRefresh = {},
                    onToggleSave = {},
                    onSelectResort = { selectedSlug = it },
                    onSelectSearchResult = {},
                )
            }
        }

        composeRule.onNodeWithText("ACTIVE STORM TRACKER").assertIsDisplayed()
        composeRule.onNodeWithText("Saved Mountains").assertIsDisplayed()
        composeRule.onNodeWithText(resorts.first().name).performClick()
        assertEquals(resorts.first().slug, selectedSlug)
    }

    @Test
    fun mountainsScreenRendersDuplicateCoordinateSearchResultsAndSearchError() {
        val duplicateA = SearchLocationResult(
            slug = null,
            name = "Summit Station",
            region = "Utah",
            country = "US",
            latitude = 40.588,
            longitude = -111.638,
            elevationM = 3200.0,
            timezone = "America/Denver",
            isCurated = false,
        )
        val duplicateB = duplicateA.copy(name = "Summit Ridge")
        var picked: SearchLocationResult? = null

        composeRule.setContent {
            CirqueTheme {
                MountainsScreen(
                    state = MountainsUiState(
                        searchQuery = "summit",
                        isSearching = false,
                        searchResults = listOf(duplicateA, duplicateB),
                        searchError = "Offline search • Showing matching tracked resorts",
                    ),
                    savedSlugs = emptySet(),
                    unitSystem = UnitSystem.IMPERIAL,
                    onSearchQueryChange = {},
                    onClearSearch = {},
                    onRefresh = {},
                    onToggleSave = {},
                    onSelectResort = {},
                    onSelectSearchResult = { picked = it },
                )
            }
        }

        composeRule.onNodeWithText("Offline search • Showing matching tracked resorts").assertIsDisplayed()
        composeRule.onNodeWithText("Summit Station").assertIsDisplayed()
        composeRule.onNodeWithText("Summit Ridge").performClick()
        assertEquals(duplicateB, picked)
    }

    @Test
    fun accuracyScreenDisplaysLiveVerificationAndOfflineScorecard() {
        val live = CirqueApiClient.json.decodeFromString<LiveVerificationSummary>(
            loadFixture("live-verification-summary.json"),
        )
        val scorecard = CirqueApiClient.json.decodeFromString<AccuracyScorecard>(
            loadFixture("accuracy-scorecard.json"),
        )

        composeRule.setContent {
            CirqueTheme {
                AccuracyScreen(
                    state = AccuracyUiState(
                        liveSummary = live,
                        scorecard = scorecard,
                    ),
                    unitSystem = UnitSystem.IMPERIAL,
                    onRefresh = {},
                )
            }
        }

        val list = composeRule.onAllNodes(hasScrollAction())[0]
        composeRule.onNodeWithText("How Cirque Measures Up").assertIsDisplayed()
        list.performScrollToNode(hasText("Live D1 Verification"))
        composeRule.onNodeWithText("Live D1 Verification").assertIsDisplayed()
        composeRule.onNodeWithText("${live.sampleCount} samples").assertIsDisplayed()
        list.performScrollToNode(hasText("Offline Holdouts vs Raw NWP"))
        composeRule.onNodeWithText("Offline Holdouts vs Raw NWP").assertIsDisplayed()
        val benchmarkLine = "${scorecard.benchmarkName} • ${scorecard.evaluationPeriod}"
        list.performScrollToNode(hasText(benchmarkLine))
        composeRule.onNodeWithText(benchmarkLine).assertIsDisplayed()
        // With data on screen the error state must not render.
        composeRule.onNodeWithText("Verification metrics unavailable").assertDoesNotExist()
    }

    @Test
    fun accuracyScreenDisplaysErrorAndTriggersRetry() {
        var retried = false
        composeRule.setContent {
            CirqueTheme {
                AccuracyScreen(
                    state = AccuracyUiState(errorMessage = "Unable to load verification metrics"),
                    unitSystem = UnitSystem.IMPERIAL,
                    onRefresh = { retried = true },
                )
            }
        }

        composeRule.onNodeWithText("Verification metrics unavailable").assertIsDisplayed()
        composeRule.onNodeWithText("Retry").performClick()
        assertTrue(retried)
    }

    @Test
    fun travelCorridorCardDisplaysDonnerAndLccFixtures() {
        val donner = CirqueApiClient.json.decodeFromString<TravelCorridorResponse>(
            loadFixture("travel-corridor-donner.json"),
        )
        val lcc = CirqueApiClient.json.decodeFromString<TravelCorridorResponse>(
            loadFixture("travel-corridor-lcc.json"),
        )

        composeRule.setContent {
            CirqueTheme {
                Column {
                    TravelCorridorCard(data = donner)
                    TravelCorridorCard(data = lcc)
                }
            }
        }

        composeRule.onNodeWithText("Traction Law Required").assertIsDisplayed()
        composeRule.onNodeWithText("Sampled checkpoints only").assertIsDisplayed()
        composeRule.onNodeWithText("Kingvale (East, MP 170.6): R-2").assertIsDisplayed()
        composeRule.onNodeWithText("SR-210 Up Canyon: 18 min (free flow 14 min)").assertIsDisplayed()
    }

    @Test
    fun forecastScreenRendersEmptyFallbackWhenNoTargetSelected() {
        var backed = false
        composeRule.setContent {
            CirqueTheme {
                ResortForecastScreen(
                    state = ForecastUiState(),
                    isSaved = false,
                    unitSystem = UnitSystem.IMPERIAL,
                    onBack = { backed = true },
                    onRefresh = {},
                    onSelectBand = {},
                    onToggleSave = null,
                )
            }
        }

        composeRule.onNodeWithTag("forecast_empty_fallback").assertIsDisplayed()
        composeRule.onNodeWithText("No forecast selected").assertIsDisplayed()
        composeRule.onNodeWithText("Back to Mountains").performClick()
        assertTrue(backed)
    }

    @Test
    fun forecastScreenRendersAlertsHourlyAndSummerModeAndHighestSeverityAlert() {
        val baseForecast = CirqueApiClient.json.decodeFromString<ForecastResponse>(
            loadFixture("forecast-alta-enriched.json"),
        )
        val summerMid = baseForecast.bands.mid.copy(
            summerMetrics = SummerMetrics(
                trailScore = 8.6,
                lightningRisk = LightningRisk.LOW,
                convectiveWindow = "14:00–17:00 MDT",
                trailCondition = TrailCondition.DRY_ALPINE,
                precip24hMm = 1.2,
                peakGust24hKph = 28.0,
            ),
        )
        val forecast = baseForecast.copy(
            bands = baseForecast.bands.copy(mid = summerMid),
        )
        val alerts = AlertsResponse(
            resortSlug = "alta",
            resortName = "Alta",
            alerts = listOf(
                WeatherAlert(
                    id = "a-minor",
                    event = "Wind Advisory",
                    severity = AlertSeverity.MINOR,
                    headline = "Breezy ridge winds",
                    description = "Gusts up to 35 mph.",
                    startsAt = "2026-12-19T12:00:00Z",
                    expiresAt = "2026-12-20T06:00:00Z",
                    source = "NWS",
                ),
                WeatherAlert(
                    id = "a-extreme",
                    event = "Avalanche Warning",
                    severity = AlertSeverity.EXTREME,
                    headline = "High avalanche danger",
                    description = "Backcountry travel not recommended.",
                    startsAt = "2026-12-19T12:00:00Z",
                    expiresAt = "2026-12-20T12:00:00Z",
                    source = "UAC",
                ),
            ),
            updatedAt = "2026-12-19T12:00:00Z",
        )

        composeRule.setContent {
            CirqueTheme {
                ResortForecastScreen(
                    state = ForecastUiState(
                        selectedResortSlug = "alta",
                        forecast = forecast,
                        alerts = alerts,
                    ),
                    isSaved = true,
                    unitSystem = UnitSystem.IMPERIAL,
                    seasonMode = SeasonMode.SUMMER,
                    onBack = {},
                    onRefresh = {},
                    onSelectBand = {},
                    onToggleSave = {},
                    // While both alerts are in force.
                    now = Instant.parse("2026-12-19T13:00:00Z").toEpochMilli(),
                )
            }
        }

        composeRule.onAllNodes(hasScrollAction())[0].performScrollToNode(hasTestTag("weather_alerts_panel"))
        composeRule.onNodeWithTag("weather_alerts_panel").assertIsDisplayed()
        composeRule.onNodeWithText("2 Active Weather Alerts").assertIsDisplayed()
        composeRule.onNodeWithText("Avalanche Warning").assertIsDisplayed()
        // Collapsed by default: alert bodies appear only after tapping the panel.
        composeRule.onNodeWithText("Backcountry travel not recommended.").assertDoesNotExist()
        composeRule.onNodeWithTag("weather_alerts_panel").performClick()
        composeRule.onNodeWithText("Backcountry travel not recommended.").assertExists()
        composeRule.onNodeWithText("Breezy ridge winds").assertExists()

        composeRule.onAllNodes(hasScrollAction())[0].performScrollToNode(hasTestTag("summer_conditions_card"))
        composeRule.onNodeWithTag("summer_conditions_card").assertIsDisplayed()
        composeRule.onNodeWithText("Trail 8.6/10").assertExists()
        composeRule.onNodeWithText("Dry Alpine").assertExists()
        composeRule.onNodeWithText("Convective window: 14:00–17:00 MDT", substring = true).assertExists()
        composeRule.onAllNodes(hasScrollAction())[0].performScrollToNode(hasTestTag("hourly_forecast_section"))
        composeRule.onNodeWithTag("hourly_forecast_section").assertIsDisplayed()
        composeRule.onAllNodes(hasScrollAction())[0].performScrollToNode(hasText("86% conf", substring = true))
        composeRule.onNodeWithText("86% conf", substring = true).assertExists()
    }

    @Test
    fun forecastScreenRefreshingWithNullForecastDoesNotFlashEmptyFallback() {
        composeRule.setContent {
            CirqueTheme {
                ResortForecastScreen(
                    state = ForecastUiState(
                        selectedResortSlug = "alta",
                        isLoading = false,
                        isRefreshing = true,
                        forecast = null,
                    ),
                    isSaved = false,
                    unitSystem = UnitSystem.IMPERIAL,
                    onBack = {},
                    onRefresh = {},
                    onSelectBand = {},
                    onToggleSave = {},
                )
            }
        }

        composeRule.onNodeWithTag("forecast_loading").assertIsDisplayed()
        assertTrue(
            "A refresh with no forecast yet must show a progress indicator",
            composeRule.onAllNodes(hasProgressBarRangeInfo(ProgressBarRangeInfo.Indeterminate))
                .fetchSemanticsNodes().isNotEmpty(),
        )
        composeRule.onNodeWithTag("forecast_empty_fallback").assertDoesNotExist()
        composeRule.onNodeWithText("Forecast not loaded").assertDoesNotExist()
    }

    @Test
    fun mountainsScreenSearchingDoesNotFlashEmptyResults() {
        composeRule.setContent {
            CirqueTheme {
                MountainsScreen(
                    state = MountainsUiState(
                        searchQuery = "alta",
                        isSearching = true,
                        searchResults = emptyList(),
                    ),
                    savedSlugs = emptySet(),
                    unitSystem = UnitSystem.IMPERIAL,
                    onSearchQueryChange = {},
                    onClearSearch = {},
                    onRefresh = {},
                    onToggleSave = {},
                    onSelectResort = {},
                    onSelectSearchResult = {},
                )
            }
        }

        // The search field stays on screen with a progress bar in place of the results header.
        composeRule.onNode(hasSetTextAction()).assertIsDisplayed()
        composeRule.onAllNodes(hasProgressBarRangeInfo(ProgressBarRangeInfo.Indeterminate))
            .onFirst()
            .assertIsDisplayed()
        composeRule.onNodeWithText("Search Results").assertDoesNotExist()
        composeRule.onNodeWithText("No matching mountains found for \"alta\".").assertDoesNotExist()
    }

    @Test
    fun cirqueAppRestoresResortForecastAfterProcessDeath() {
        val routes = mapOf(
            "/v1/resorts" to (200 to singleAltaResortJson()),
            "/v1/resorts/alta/forecast" to (200 to loadFixture("forecast-alta-enriched.json")),
        )
        var currentViewModel by mutableStateOf(makeAppViewModel(routes, autoLoad = true))
        val restorationTester = StateRestorationTester(composeRule)

        restorationTester.setContent {
            CirqueApp(viewModel = currentViewModel)
        }

        composeRule.waitUntil(timeoutMillis = 5_000) {
            ShadowLooper.idleMainLooper()
            composeRule.onAllNodesWithText("Alta").fetchSemanticsNodes().isNotEmpty()
        }
        composeRule.onNodeWithText("Alta").performClick()

        composeRule.waitUntil(timeoutMillis = 5_000) {
            ShadowLooper.idleMainLooper()
            composeRule.onAllNodesWithText("Likely 24h Snowfall").fetchSemanticsNodes().isNotEmpty()
        }

        // Simulate process death: swap in fresh ViewModel with empty ForecastUiState and restore saved state.
        val restoredViewModel = makeAppViewModel(routes, autoLoad = false)
        currentViewModel = restoredViewModel
        restorationTester.emulateSavedInstanceStateRestore()

        composeRule.waitUntil(timeoutMillis = 5_000) {
            ShadowLooper.idleMainLooper()
            restoredViewModel.forecastState.value.forecast != null &&
                composeRule.onAllNodesWithText("Likely 24h Snowfall").fetchSemanticsNodes().isNotEmpty()
        }
        assertEquals("alta", restoredViewModel.forecastState.value.selectedResortSlug)
        composeRule.onNodeWithTag("forecast_empty_fallback").assertDoesNotExist()
    }

    @Test
    fun cirqueAppRestoresPointForecastAfterProcessDeath() {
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
        val routes = mapOf(
            "/v1/resorts" to (200 to singleAltaResortJson()),
            "/v1/resorts/search" to (200 to searchJson),
            "/v1/forecast/point" to (200 to loadFixture("forecast-alta.json")),
        )
        var currentViewModel by mutableStateOf(makeAppViewModel(routes, autoLoad = true))
        val restorationTester = StateRestorationTester(composeRule)

        restorationTester.setContent {
            CirqueApp(viewModel = currentViewModel)
        }

        composeRule.waitUntil(timeoutMillis = 5_000) {
            ShadowLooper.idleMainLooper()
            composeRule.onAllNodesWithText("Alta").fetchSemanticsNodes().isNotEmpty()
        }
        composeRule.onNode(hasSetTextAction()).performTextInput("Mount Hood")

        composeRule.waitUntil(timeoutMillis = 5_000) {
            ShadowLooper.idleMainLooper(300, TimeUnit.MILLISECONDS)
            composeRule.onAllNodesWithText("Mount Hood").fetchSemanticsNodes().size >= 2
        }
        composeRule.onAllNodesWithText("Mount Hood")[1].performClick()

        composeRule.waitUntil(timeoutMillis = 5_000) {
            ShadowLooper.idleMainLooper()
            composeRule.onAllNodesWithText("Likely 24h Snowfall").fetchSemanticsNodes().isNotEmpty()
        }

        val restoredViewModel = makeAppViewModel(routes, autoLoad = false)
        currentViewModel = restoredViewModel
        restorationTester.emulateSavedInstanceStateRestore()

        composeRule.waitUntil(timeoutMillis = 5_000) {
            ShadowLooper.idleMainLooper()
            restoredViewModel.forecastState.value.forecast != null &&
                composeRule.onAllNodesWithText("Likely 24h Snowfall").fetchSemanticsNodes().isNotEmpty()
        }
        assertNull(restoredViewModel.forecastState.value.selectedResortSlug)
        assertEquals("Mount Hood", restoredViewModel.forecastState.value.selectedPointLocation?.name)
    }

    @Test
    fun cirqueAppCloseForecastClearsSavedTargetAcrossRestore() {
        val routes = mapOf(
            "/v1/resorts" to (200 to singleAltaResortJson()),
            "/v1/resorts/alta/forecast" to (200 to loadFixture("forecast-alta-enriched.json")),
        )
        var currentViewModel by mutableStateOf(makeAppViewModel(routes, autoLoad = true))
        val restorationTester = StateRestorationTester(composeRule)

        restorationTester.setContent {
            CirqueApp(viewModel = currentViewModel)
        }

        composeRule.waitUntil(timeoutMillis = 5_000) {
            ShadowLooper.idleMainLooper()
            composeRule.onAllNodesWithText("Alta").fetchSemanticsNodes().isNotEmpty()
        }
        composeRule.onNodeWithText("Alta").performClick()

        composeRule.waitUntil(timeoutMillis = 5_000) {
            ShadowLooper.idleMainLooper()
            composeRule.onAllNodesWithText("Likely 24h Snowfall").fetchSemanticsNodes().isNotEmpty()
        }

        composeRule.onNodeWithContentDescription("Back").performClick()
        composeRule.waitUntil(timeoutMillis = 5_000) {
            ShadowLooper.idleMainLooper()
            composeRule.onAllNodesWithText("Mountains").fetchSemanticsNodes().isNotEmpty()
        }

        val restoredViewModel = makeAppViewModel(routes, autoLoad = true)
        currentViewModel = restoredViewModel
        restorationTester.emulateSavedInstanceStateRestore()

        composeRule.waitUntil(timeoutMillis = 5_000) {
            ShadowLooper.idleMainLooper()
            composeRule.onAllNodesWithText("Alta").fetchSemanticsNodes().isNotEmpty()
        }
        assertNull(restoredViewModel.forecastState.value.selectedResortSlug)
        assertNull(restoredViewModel.forecastState.value.forecast)
        composeRule.onAllNodesWithText("Likely 24h Snowfall").fetchSemanticsNodes().let { nodes ->
            assertTrue("Closed forecast must not reopen after restore", nodes.isEmpty())
        }
    }

    @Test
    fun cirqueAppResetsShowingForecastWhenRestoredTargetIsInvalidOrMissing() {
        val routes = mapOf(
            "/v1/resorts" to (200 to singleAltaResortJson()),
        )
        val viewModel = makeAppViewModel(routes, autoLoad = true)
        val restorationTester = StateRestorationTester(composeRule)

        restorationTester.setContent {
            CirqueApp(
                viewModel = viewModel,
                initialShowingForecast = true,
                initialForecastSlug = null,
                initialPointForecastJson = "{corrupted-json",
            )
        }

        composeRule.waitUntil(timeoutMillis = 5_000) {
            ShadowLooper.idleMainLooper()
            composeRule.onAllNodesWithText("Mountains").fetchSemanticsNodes().isNotEmpty()
        }
        composeRule.onNodeWithTag("forecast_empty_fallback").assertDoesNotExist()
        restorationTester.emulateSavedInstanceStateRestore()
        composeRule.waitUntil(timeoutMillis = 5_000) {
            ShadowLooper.idleMainLooper()
            composeRule.onAllNodesWithText("Mountains").fetchSemanticsNodes().isNotEmpty()
        }
    }

    /** One `/v1/compare` row: the dashboard fixture's leader re-labelled as another resort. */
    private fun compareJsonFor(slug: String, name: String): String {
        val leader = CirqueApiClient.json.decodeFromString<DashboardResponse>(loadFixture("dashboard.json"))
            .leaders.first()
        return """
            [
              {
                "slug": "$slug",
                "name": "$name",
                "region": "${leader.region}",
                "country": "${leader.country}",
                "midElevationM": 2900.0,
                "snow24h": { "p10Cm": 1.0, "p50Cm": 2.0, "p90Cm": 3.0 },
                "snow48h": { "p10Cm": 2.0, "p50Cm": 4.0, "p90Cm": 6.0 },
                "snow7d": { "p10Cm": 5.0, "p50Cm": 10.0, "p90Cm": 15.0 },
                "avgSlr24h": 12.0,
                "snowQuality": "dry_powder",
                "powderScore": 4.2,
                "confidencePct": 70.0,
                "currentTempC": -3.0,
                "windHoldRisk": "low"
              }
            ]
        """.trimIndent()
    }

    @Test
    fun cirqueAppMapKeepsDashboardSnowDataAfterCompareLoadsASubset() {
        val resorts = CirqueApiClient.json.decodeFromString<List<Resort>>(loadFixture("resorts.json"))
        val viewModel = makeAppViewModel(
            routes = mapOf(
                "/v1/resorts" to (200 to loadFixture("resorts.json")),
                "/v1/dashboard" to (200 to loadFixture("dashboard.json")),
                // Compare knows only the second resort; the dashboard leads with the first.
                "/v1/compare" to (200 to compareJsonFor(resorts[1].slug, resorts[1].name)),
            ),
            autoLoad = true,
        )
        composeRule.setContent { CirqueApp(viewModel = viewModel) }
        composeRule.waitUntil(timeoutMillis = 5_000) {
            ShadowLooper.idleMainLooper()
            viewModel.mountainsState.value.dashboard != null &&
                viewModel.mountainsState.value.resorts.isNotEmpty()
        }

        composeRule.onNodeWithText("Compare").performClick()
        composeRule.waitUntil(timeoutMillis = 5_000) {
            ShadowLooper.idleMainLooper()
            viewModel.compareState.value.items.isNotEmpty()
        }
        assertEquals(listOf(resorts[1].slug), viewModel.compareState.value.items.map { it.slug })

        composeRule.onNodeWithText("Map").performClick()
        waitForNode(hasTestTag("map_screen"))

        // The map opens on the first resort, whose snow line only the dashboard can supply.
        composeRule.onNodeWithText(resorts[0].name).assertIsDisplayed()
        composeRule.onNodeWithText("Score 9.1", substring = true).assertIsDisplayed()
    }

    @Test
    fun cirqueAppMapShowsLoadErrorWithRetryThatReloadsResorts() {
        val routes = ConcurrentHashMap<String, Pair<Int, String>>()
        routes["/v1/resorts"] = 503 to """{"error":"down"}"""
        routes["/v1/dashboard"] = 503 to """{"error":"down"}"""
        val viewModel = makeAppViewModel(routes = routes, autoLoad = true)
        composeRule.setContent { CirqueApp(viewModel = viewModel) }
        composeRule.waitUntil(timeoutMillis = 5_000) {
            ShadowLooper.idleMainLooper()
            viewModel.mountainsState.value.errorMessage != null
        }

        composeRule.onNodeWithText("Map").performClick()
        waitForNode(hasText("Could not load mountains"))
        composeRule.onNodeWithText("Could not load mountains").assertIsDisplayed()
        composeRule.onNodeWithText("Forecast").assertDoesNotExist()

        routes["/v1/resorts"] = 200 to singleAltaResortJson()
        composeRule.onNodeWithText("Retry").performClick()

        waitForNode(hasText("1 resorts"))
        composeRule.onNodeWithText("Alta").assertIsDisplayed()
        composeRule.onNodeWithText("Forecast").assertIsDisplayed()
        composeRule.onNodeWithText("Could not load mountains").assertDoesNotExist()
    }

    @Test
    fun cirqueAppKeepsMapRegionFilterAcrossTabSwitches() {
        val viewModel = makeAppViewModel(
            routes = mapOf("/v1/resorts" to (200 to loadFixture("resorts.json"))),
            autoLoad = true,
        )
        composeRule.setContent { CirqueApp(viewModel = viewModel) }
        composeRule.waitUntil(timeoutMillis = 5_000) {
            ShadowLooper.idleMainLooper()
            viewModel.mountainsState.value.resorts.isNotEmpty()
        }
        val resorts = viewModel.mountainsState.value.resorts
        val region = resorts.map { it.region }.distinct().sorted().first()
        val inRegion = resorts.count { it.region == region }

        composeRule.onNodeWithText("Map").performClick()
        waitForNode(hasText("${resorts.size} resorts"))
        composeRule.onNodeWithText(region).performScrollTo().performClick()
        waitForNode(hasText("$inRegion resorts"))
        composeRule.onNodeWithText(region).assertIsSelected()

        composeRule.onNodeWithText("Settings").performClick()
        waitForNode(hasText("Season Mode"))
        composeRule.onNodeWithTag("map_screen").assertDoesNotExist()

        composeRule.onNodeWithText("Map").performClick()
        waitForNode(hasTestTag("map_screen"))
        composeRule.onNodeWithText(region).assertIsSelected()
        composeRule.onNodeWithText("$inRegion resorts").assertIsDisplayed()
    }

    @Test
    fun cirqueAppSearchErrorRetryReRunsTheSearch() {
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
        val routes = ConcurrentHashMap<String, Pair<Int, String>>()
        routes["/v1/resorts"] = 200 to singleAltaResortJson()
        routes["/v1/resorts/search"] = 503 to """{"error":"down"}"""
        val viewModel = makeAppViewModel(routes = routes, autoLoad = true)
        composeRule.setContent { CirqueApp(viewModel = viewModel) }
        composeRule.waitUntil(timeoutMillis = 5_000) {
            ShadowLooper.idleMainLooper()
            composeRule.onAllNodesWithText("Alta").fetchSemanticsNodes().isNotEmpty()
        }

        // "hood" matches no tracked resort, so the failed search has no offline fallback rows.
        composeRule.onNode(hasSetTextAction()).performTextInput("hood")
        composeRule.waitUntil(timeoutMillis = 5_000) {
            ShadowLooper.idleMainLooper(300, TimeUnit.MILLISECONDS)
            viewModel.mountainsState.value.searchError != null
        }
        waitForNode(hasText("Retry"))
        composeRule.onNodeWithText("Mount Hood").assertDoesNotExist()

        routes["/v1/resorts/search"] = 200 to searchJson
        composeRule.onNodeWithText("Retry").performClick()

        composeRule.waitUntil(timeoutMillis = 5_000) {
            ShadowLooper.idleMainLooper(300, TimeUnit.MILLISECONDS)
            composeRule.onAllNodesWithText("Mount Hood").fetchSemanticsNodes().isNotEmpty()
        }
        composeRule.onNodeWithText("Mount Hood").assertIsDisplayed()
        composeRule.onNodeWithText("Retry").assertDoesNotExist()
        assertNull(viewModel.mountainsState.value.searchError)
    }

    private fun waitForNode(matcher: SemanticsMatcher) {
        composeRule.waitUntil(timeoutMillis = 5_000) {
            ShadowLooper.idleMainLooper()
            composeRule.onAllNodes(matcher).fetchSemanticsNodes().isNotEmpty()
        }
    }

    @Test
    fun powderAlertsScreenDisablesAddAtTheRuleLimit() {
        val rules = List(com.biermancollective.cirque.model.PowderAlertRule.MAX_RULES) {
            com.biermancollective.cirque.model.PowderAlertRule(id = "r$it")
        }
        composeRule.setContent {
            CirqueTheme {
                com.biermancollective.cirque.ui.PowderAlertsScreen(
                    rules = rules,
                    matches = emptyList(),
                    resorts = emptyList(),
                    hasForecasts = true,
                    isShowingCachedData = false,
                    cachedAtEpochMs = null,
                    unitSystem = com.biermancollective.cirque.util.UnitSystem.METRIC,
                    onBack = {},
                    onAddRule = {},
                    onToggleRule = {},
                    onDeleteRule = {},
                    onSelectResort = {},
                )
            }
        }
        composeRule.onNodeWithTag("powder_alert_add_button").assertIsNotEnabled()
        composeRule.onNodeWithTag("powder_alert_limit_message").assertIsDisplayed()
        composeRule.onNodeWithText("Limit of 20 rules reached").assertIsDisplayed()
    }

    @Test
    fun cirqueAppCreatesTogglesAndDeletesPowderAlert() {
        val viewModel = makeAppViewModel(
            routes = mapOf(
                "/v1/resorts" to (200 to loadFixture("resorts.json")),
                "/v1/dashboard" to (200 to loadFixture("dashboard.json")),
                "/v1/resorts/alta/forecast" to (200 to loadFixture("forecast-alta-enriched.json")),
            ),
            autoLoad = true,
        )
        composeRule.setContent { CirqueApp(viewModel = viewModel) }
        composeRule.waitUntil(timeoutMillis = 5_000) {
            ShadowLooper.idleMainLooper()
            viewModel.mountainsState.value.dashboard != null
        }

        composeRule.onNodeWithContentDescription("Powder alerts").performClick()
        val list = composeRule.onNodeWithTag("powder_alerts_screen")
        list.assertIsDisplayed()
        composeRule.onNodeWithTag("powder_alert_match_alta").assertDoesNotExist()

        composeRule.onNodeWithText("Add alert").performClick()
        list.performScrollToNode(hasText("Save alert"))
        composeRule.onNodeWithText("Save alert").performScrollTo().performClick()

        // Fixture Alta: 18.2 cm / 24h and score 9.1 clear the 15 cm / 7.5 defaults.
        composeRule.waitUntil(timeoutMillis = 5_000) {
            ShadowLooper.idleMainLooper()
            viewModel.powderAlertRules.value.size == 1
        }
        list.performScrollToNode(hasTestTag("powder_alert_match_alta"))
        composeRule.onNodeWithTag("powder_alert_match_alta").assertIsDisplayed()

        // Opening a match shows its forecast, and Back returns to the alerts.
        composeRule.onNodeWithTag("powder_alert_match_alta").performClick()
        assertEquals("alta", viewModel.forecastState.value.selectedResortSlug)
        waitForNode(hasContentDescription("Back"))
        composeRule.onNodeWithContentDescription("Back").performClick()
        waitForNode(hasTestTag("powder_alerts_screen"))

        val toggle = hasContentDescription("Enable alert for Any tracked resort")
        list.performScrollToNode(toggle)
        composeRule.onNode(toggle).performClick()
        composeRule.waitUntil(timeoutMillis = 5_000) {
            ShadowLooper.idleMainLooper()
            viewModel.powderAlertRules.value.none { it.isEnabled }
        }
        list.performScrollToNode(hasText("No forecasts meet your alerts right now."))
        composeRule.onNodeWithTag("powder_alert_match_alta").assertDoesNotExist()

        val delete = hasContentDescription("Delete alert for Any tracked resort")
        list.performScrollToNode(delete)
        composeRule.onNode(delete).performClick()
        composeRule.waitUntil(timeoutMillis = 5_000) {
            ShadowLooper.idleMainLooper()
            viewModel.powderAlertRules.value.isEmpty()
        }
    }
}
