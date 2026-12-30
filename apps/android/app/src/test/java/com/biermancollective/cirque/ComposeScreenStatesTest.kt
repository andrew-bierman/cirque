package com.biermancollective.cirque

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.semantics.ProgressBarRangeInfo
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assertContentDescriptionEquals
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertHeightIsEqualTo
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotSelected
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.assertTextEquals
import androidx.compose.ui.test.assertWidthIsEqualTo
import androidx.compose.ui.test.click
import androidx.compose.ui.test.getBoundsInRoot
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasProgressBarRangeInfo
import androidx.compose.ui.test.hasScrollAction
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onFirst
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performKeyInput
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performScrollToNode
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.pinch
import androidx.compose.ui.test.pressKey
import androidx.compose.ui.test.requestFocus
import androidx.compose.ui.unit.dp
import com.biermancollective.cirque.data.CirqueApiClient
import com.biermancollective.cirque.model.AccuracyScorecard
import com.biermancollective.cirque.model.AlertsResponse
import com.biermancollective.cirque.model.AlertsStatus
import com.biermancollective.cirque.model.CompareResortItem
import com.biermancollective.cirque.model.DashboardResponse
import com.biermancollective.cirque.model.ElevationBandKey
import com.biermancollective.cirque.model.ForecastResponse
import com.biermancollective.cirque.model.LightningRisk
import com.biermancollective.cirque.model.LiveVerificationSummary
import com.biermancollective.cirque.model.ObservationsResponse
import com.biermancollective.cirque.model.PowderAlertRule
import com.biermancollective.cirque.model.Resort
import com.biermancollective.cirque.model.SearchLocationResult
import com.biermancollective.cirque.model.SeasonMode
import com.biermancollective.cirque.model.SnotelObservation
import com.biermancollective.cirque.model.SnowQuality
import com.biermancollective.cirque.model.SnowRange
import com.biermancollective.cirque.model.SummerMetrics
import com.biermancollective.cirque.model.TrackRecordResponse
import com.biermancollective.cirque.model.TrailCondition
import com.biermancollective.cirque.model.UnavailableStation
import com.biermancollective.cirque.ui.AccuracyScreen
import com.biermancollective.cirque.ui.AccuracyUiState
import com.biermancollective.cirque.ui.CompareScreen
import com.biermancollective.cirque.ui.CompareSort
import com.biermancollective.cirque.ui.CompareUiState
import com.biermancollective.cirque.ui.ForecastUiState
import com.biermancollective.cirque.ui.MapScreen
import com.biermancollective.cirque.ui.MountainsScreen
import com.biermancollective.cirque.ui.MountainsUiState
import com.biermancollective.cirque.ui.PowderAlertsScreen
import com.biermancollective.cirque.ui.ResortForecastScreen
import com.biermancollective.cirque.ui.SettingsScreen
import com.biermancollective.cirque.ui.theme.CirqueTheme
import com.biermancollective.cirque.util.ThemePreference
import com.biermancollective.cirque.util.UnitSystem
import java.io.File
import java.time.Instant
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

/**
 * Loading, empty, error and unit-rendering states of each screen, driven through the
 * stateless screen composables. App-level flows live in [ComposeUiTest].
 */
@OptIn(ExperimentalTestApi::class)
@RunWith(RobolectricTestRunner::class)
class ComposeScreenStatesTest {
    @get:Rule
    val composeRule = createComposeRule()

    private fun loadFixture(name: String): String {
        val candidates = listOf(
            File("../../packages/contracts/fixtures/$name"),
            File("../../../packages/contracts/fixtures/$name"),
            File("packages/contracts/fixtures/$name"),
        )
        return candidates.first { it.exists() }.readText()
    }

    private fun fixtureResorts(): List<Resort> =
        CirqueApiClient.json.decodeFromString<List<Resort>>(loadFixture("resorts.json"))

    private fun fixtureDashboard(): DashboardResponse =
        CirqueApiClient.json.decodeFromString<DashboardResponse>(loadFixture("dashboard.json"))

    private fun altaForecast(): ForecastResponse =
        CirqueApiClient.json.decodeFromString<ForecastResponse>(loadFixture("forecast-alta-enriched.json"))

    private fun ForecastResponse.withMidSummerMetrics(metrics: SummerMetrics?): ForecastResponse =
        copy(bands = bands.copy(mid = bands.mid.copy(summerMetrics = metrics)))

    private val summerMetrics = SummerMetrics(
        trailScore = 8.6,
        lightningRisk = LightningRisk.LOW,
        convectiveWindow = "14:00–17:00 MDT",
        trailCondition = TrailCondition.DRY_ALPINE,
        precip24hMm = 1.2,
        peakGust24hKph = 28.0,
    )

    private val indeterminateProgress = hasProgressBarRangeInfo(ProgressBarRangeInfo.Indeterminate)

    private fun assertSpinnerDisplayed() {
        composeRule.onAllNodes(indeterminateProgress).onFirst().assertIsDisplayed()
    }

    private fun firstList() = composeRule.onAllNodes(hasScrollAction())[0]

    /**
     * Lazy lists only compose what is on screen, so `assertDoesNotExist` alone cannot prove
     * an item is absent. Scrolling the whole list for it can: it fails when nothing matches.
     */
    private fun assertNoListItem(matcher: SemanticsMatcher) {
        val failure = runCatching { firstList().performScrollToNode(matcher) }.exceptionOrNull()
        assertTrue(
            "Expected no list item matching: ${matcher.description}",
            failure != null,
        )
    }

    // region Forecast

    /** One hour after the fixture forecast was made. */
    private val fixtureNow = Instant.parse("2026-12-10T04:00:00Z").toEpochMilli()

    private fun setForecastScreen(
        state: ForecastUiState,
        unitSystem: UnitSystem = UnitSystem.IMPERIAL,
        seasonMode: SeasonMode = SeasonMode.WINTER,
        onBack: () -> Unit = {},
        onRefresh: () -> Unit = {},
        onSelectBand: (ElevationBandKey) -> Unit = {},
        onRetryTrackRecord: () -> Unit = {},
        now: Long = fixtureNow,
    ) {
        composeRule.setContent {
            CirqueTheme {
                ResortForecastScreen(
                    state = state,
                    isSaved = false,
                    unitSystem = unitSystem,
                    seasonMode = seasonMode,
                    onBack = onBack,
                    onRefresh = onRefresh,
                    onSelectBand = onSelectBand,
                    onToggleSave = {},
                    onRetryTrackRecord = onRetryTrackRecord,
                    now = now,
                )
            }
        }
    }

    @Test
    fun forecastScreenHidesSummerCardInWinterEvenWhenApiSendsSummerMetrics() {
        setForecastScreen(
            state = ForecastUiState(
                selectedResortSlug = "alta",
                forecast = altaForecast().withMidSummerMetrics(summerMetrics),
            ),
            seasonMode = SeasonMode.WINTER,
        )

        composeRule.onNodeWithText("Likely 24h Snowfall").assertIsDisplayed()
        assertNoListItem(hasTestTag("summer_conditions_card"))
        assertNoListItem(hasText("Summer Alpine & Trail Mode"))
        // The rest of the forecast is still there, so the card is not missing by accident.
        firstList().performScrollToNode(hasTestTag("hourly_forecast_section"))
        composeRule.onNodeWithTag("hourly_forecast_section").assertIsDisplayed()
    }

    @Test
    fun forecastScreenShowsSummerCardFallbackInSummerWithoutSummerMetrics() {
        setForecastScreen(
            state = ForecastUiState(
                selectedResortSlug = "alta",
                forecast = altaForecast().withMidSummerMetrics(null),
            ),
            seasonMode = SeasonMode.SUMMER,
        )

        firstList().performScrollToNode(hasTestTag("summer_conditions_card"))
        composeRule.onNodeWithTag("summer_conditions_card").assertIsDisplayed()
        composeRule.onNodeWithText("Summer Alpine & Trail Mode").assertIsDisplayed()
        composeRule.onNodeWithText("Alpine temp", substring = true).assertExists()
        composeRule.onNodeWithText("Trail Condition").assertDoesNotExist()
    }

    @Test
    fun forecastScreenShowsSpinnerWhileLoadingWithoutForecast() {
        setForecastScreen(state = ForecastUiState(selectedResortSlug = "alta", isLoading = true))

        composeRule.onNodeWithTag("forecast_loading").assertIsDisplayed()
        assertSpinnerDisplayed()
        composeRule.onNodeWithText("Mountain Forecast").assertIsDisplayed()
        composeRule.onNodeWithTag("forecast_empty_fallback").assertDoesNotExist()
        composeRule.onNodeWithText("Forecast unavailable").assertDoesNotExist()
    }

    @Test
    fun forecastScreenShowsErrorCardAndRetryInvokesRefresh() {
        var refreshCount = 0
        val message = "Cirque weather service is temporarily unavailable (HTTP 503)"
        setForecastScreen(
            state = ForecastUiState(selectedResortSlug = "alta", errorMessage = message),
            onRefresh = { refreshCount++ },
        )

        composeRule.onNodeWithText("Forecast unavailable").assertIsDisplayed()
        composeRule.onNodeWithText(message).assertIsDisplayed()
        composeRule.onNodeWithTag("forecast_empty_fallback").assertDoesNotExist()
        assertEquals(0, refreshCount)
        composeRule.onNodeWithText("Retry").performClick()
        assertEquals(1, refreshCount)
    }

    @Test
    fun forecastScreenShowsNotLoadedStateWithRetryAndBackForSelectedPoint() {
        var refreshCount = 0
        var backCount = 0
        val point = SearchLocationResult(
            name = "Mount Hood",
            region = "Oregon",
            country = "US",
            latitude = 45.373,
            longitude = -121.696,
            elevationM = 3429.0,
            timezone = "America/Los_Angeles",
        )
        setForecastScreen(
            state = ForecastUiState(selectedPointLocation = point),
            onBack = { backCount++ },
            onRefresh = { refreshCount++ },
        )

        composeRule.onNodeWithTag("forecast_empty_fallback").assertIsDisplayed()
        composeRule.onNodeWithText("Mount Hood").assertIsDisplayed()
        composeRule.onNodeWithText("Forecast not loaded").assertIsDisplayed()
        composeRule.onNodeWithText("Pull down or tap retry to reload this mountain forecast.").assertIsDisplayed()
        composeRule.onNodeWithText("No forecast selected").assertDoesNotExist()
        composeRule.onNodeWithText("Retry").performClick()
        assertEquals(1, refreshCount)
        composeRule.onNodeWithText("Back to Mountains").performClick()
        assertEquals(1, backCount)
    }

    @Test
    fun forecastScreenBandChipInvokesCallbackAndRendersSelectedBandInImperialUnits() {
        val forecast = altaForecast()
        var band by mutableStateOf(ElevationBandKey.MID)
        val picked = mutableListOf<ElevationBandKey>()
        composeRule.setContent {
            CirqueTheme {
                ResortForecastScreen(
                    state = ForecastUiState(
                        selectedResortSlug = "alta",
                        forecast = forecast,
                        selectedBand = band,
                    ),
                    isSaved = false,
                    unitSystem = UnitSystem.IMPERIAL,
                    onBack = {},
                    onRefresh = {},
                    onSelectBand = {
                        picked += it
                        band = it
                    },
                    onToggleSave = {},
                    now = fixtureNow,
                )
            }
        }

        // Fixture mid band: 2945 m, 12.4–25.4 cm / 24h (p50 18.2), -8.6 °C, 24 km/h.
        composeRule.onNodeWithText("Mid").assertIsSelected()
        composeRule.onNodeWithText("Summit").assertIsNotSelected()
        composeRule.onNodeWithText("Mid • 9,662 ft").assertIsDisplayed()
        composeRule.onAllNodesWithText("5–10\"").onFirst().assertIsDisplayed()
        composeRule.onNodeWithText("Most likely: 7.2\" (p10–p90 spread)").assertIsDisplayed()
        composeRule.onNodeWithText("17°F • 15 mph").assertExists()
        composeRule.onNodeWithTag("forecast_status").assertDoesNotExist()
        composeRule.onNodeWithText("Made 8:00 PM MST (1 h ago)").assertExists()

        composeRule.onNodeWithText("Summit").performSemanticsAction(SemanticsActions.OnClick)

        assertEquals(listOf(ElevationBandKey.SUMMIT), picked)
        composeRule.onNodeWithText("Summit").assertIsSelected()
        composeRule.onNodeWithText("Summit •", substring = true).assertIsDisplayed()
        composeRule.onNodeWithText("Mid • 9,662 ft").assertDoesNotExist()
    }

    @Test
    fun forecastScreenRendersMetricUnits() {
        setForecastScreen(
            state = ForecastUiState(selectedResortSlug = "alta", forecast = altaForecast()),
            unitSystem = UnitSystem.METRIC,
        )

        // Fixture mid band: 2945 m, 12.4–25.4 cm / 24h (p50 18.2), -8.6 °C, 24 km/h.
        composeRule.onNodeWithText("Mid • 2,945 m").assertIsDisplayed()
        composeRule.onAllNodesWithText("12–25 cm").onFirst().assertIsDisplayed()
        composeRule.onNodeWithText("Most likely: 18.2 cm (p10–p90 spread)").assertIsDisplayed()
        firstList().performScrollToNode(hasText("-9°C • 24 km/h"))
        composeRule.onNodeWithText("-9°C • 24 km/h").assertIsDisplayed()
        composeRule.onAllNodesWithText("°F", substring = true).assertCountEquals(0)
        composeRule.onAllNodesWithText("mph", substring = true).assertCountEquals(0)
    }

    @Test
    fun forecastScreenShowsCachedBannerWithTheForecastsAgeAndRetry() {
        var refreshCount = 0
        setForecastScreen(
            onRefresh = { refreshCount++ },
            state = ForecastUiState(
                selectedResortSlug = "alta",
                forecast = altaForecast(),
                isShowingCachedData = true,
                isOffline = true,
                cachedAtEpochMs = 1_765_000_000_000L,
            ),
        )

        composeRule.onNodeWithText("Offline, showing a saved forecast. Made 8:00 PM MST (1 h ago)").assertIsDisplayed()
        composeRule.onNodeWithTag("forecast_made_at").assertDoesNotExist()
        composeRule.onNodeWithText("Retry").performClick()
        assertEquals(1, refreshCount)
        composeRule.onNodeWithText("Likely 24h Snowfall").assertExists()
    }

    private fun station(name: String, missing: List<String> = emptyList()) = SnotelObservation(
        stationId = name, stationName = name, network = "SNOTEL", elevationM = 2938.0,
        observedAt = "2026-12-10T05:00:00Z", snowDepthCm = 180.0, sweMm = 390.0,
        snow24hCm = 0.0, snow72hCm = 34.0, tempC = -7.0, missing = missing,
    )

    @Test
    fun forecastScreenShowsMissingReadingsAsDashesAndNamesSilentStations() {
        setForecastScreen(
            state = ForecastUiState(
                selectedResortSlug = "alta",
                forecast = altaForecast(),
                observations = ObservationsResponse(
                    resortSlug = "alta",
                    resortName = "Alta",
                    stations = listOf(
                        station("Snowbird", missing = listOf("snow24hCm")),
                        station("Atwater"),
                        station("Mill-D").copy(observedAt = "2026-12-08T05:00:00Z"),
                    ),
                    updatedAt = "2026-12-10T05:00:00Z",
                    unavailableStations = listOf(UnavailableStation("628", "Brighton")),
                ),
            ),
        )

        firstList().performScrollToNode(hasText("Past 24h: —"))
        composeRule.onNodeWithContentDescription("Past 24h: not reported").assertExists()
        // Atwater measured none, which is not the same as no reading.
        composeRule.onNodeWithText("Past 24h: 0.0\"").assertExists()
        composeRule.onNodeWithText("No recent reading from Brighton, Mill-D.").assertExists()
        composeRule.onNodeWithText("Mill-D (SNOTEL)").assertDoesNotExist()
    }

    @Test
    fun forecastScreenOnlyRulesOutAlertsWhenTheyWereChecked() {
        val noAlerts = "No active weather alerts."
        var state by mutableStateOf(ForecastUiState(selectedResortSlug = "alta", forecast = altaForecast()))
        composeRule.setContent {
            CirqueTheme {
                ResortForecastScreen(
                    state = state, isSaved = false, unitSystem = UnitSystem.IMPERIAL,
                    onBack = {}, onRefresh = {}, onSelectBand = {}, onToggleSave = {}, now = fixtureNow,
                )
            }
        }
        assertNoListItem(hasTestTag("alerts_status"))

        fun answer(status: AlertsStatus) = state.copy(
            alerts = AlertsResponse("alta", "Alta", updatedAt = "2026-12-10T04:00:00Z", status = status),
            alertsReceivedAtEpochMs = fixtureNow,
        )
        val messages = mapOf(
            answer(AlertsStatus.CURRENT) to noAlerts,
            answer(AlertsStatus.UNAVAILABLE) to "Weather alerts could not be checked.",
            answer(AlertsStatus.UNKNOWN) to "Weather alerts could not be checked.",
            answer(AlertsStatus.NOT_COVERED) to "No official alert service covers this mountain.",
            state.copy(haveAlertsFailed = true) to "Weather alerts could not be checked.",
        )
        messages.forEach { (next, message) ->
            state = next
            composeRule.waitForIdle()
            firstList().performScrollToNode(hasTestTag("alerts_status"))
            composeRule.onNodeWithTag("alerts_status").assertTextEquals(message)
        }
    }

    @Test
    fun forecastScreenShowsTheTrackRecordAndReadsEachDayAsASentence() {
        val record = CirqueApiClient.json.decodeFromString<TrackRecordResponse>(loadFixture("track-record-alta.json"))
        setForecastScreen(
            state = ForecastUiState(
                selectedResortSlug = "alta", forecast = altaForecast(), trackRecord = record,
            ),
        )

        firstList().performScrollToNode(hasTestTag("track_record_card"))
        composeRule.onNodeWithText("3 of 4 snow days landed in the forecast range.").assertExists()
        composeRule.onNodeWithContentDescription(
            "Fri, Jan 8. Forecast 7.1\" to 16.1\", expected 11.0\". Measured 13.0\", in the forecast range.",
        ).assertExists()
        composeRule.onNodeWithText(record.truthNote).assertExists()
    }

    @Test
    fun forecastScreenOffersRetryWhenTheTrackRecordFails() {
        var retryCount = 0
        setForecastScreen(
            state = ForecastUiState(
                selectedResortSlug = "alta", forecast = altaForecast(), hasTrackRecordFailed = true,
            ),
            onRetryTrackRecord = { retryCount++ },
        )

        firstList().performScrollToNode(hasTestTag("track_record_card"))
        composeRule.onNodeWithText("Past forecasts could not be loaded.").assertExists()
        composeRule.onNodeWithTag("track_record_retry").performSemanticsAction(SemanticsActions.OnClick)
        assertEquals(1, retryCount)
    }

    @Test
    fun forecastScreenRendersHourlyStripWhenTwoHoursShareTheSameLocalTime() {
        val forecast = altaForecast()
        val hour = forecast.bands.mid.hourly.first()
        // A DST fall-back repeats a local hour; duplicate LazyRow keys used to crash here.
        val repeated = forecast.copy(
            bands = forecast.bands.copy(
                mid = forecast.bands.mid.copy(hourly = listOf(hour, hour.copy(tempC = hour.tempC + 1.0))),
            ),
        )
        setForecastScreen(state = ForecastUiState(selectedResortSlug = "alta", forecast = repeated))

        firstList().performScrollToNode(hasTestTag("hourly_forecast_section"))
        composeRule.onNodeWithTag("hourly_forecast_section").assertIsDisplayed()
        firstList().performScrollToNode(hasText("Bars: Snowfall (in/hr)"))
        composeRule.onNodeWithText("Bars: Snowfall (in/hr)").performScrollTo().assertIsDisplayed()
    }

    // endregion

    // region Mountains

    private fun setMountainsScreen(
        state: MountainsUiState,
        savedSlugs: Set<String> = emptySet(),
        onSearchQueryChange: (String) -> Unit = {},
        onClearSearch: () -> Unit = {},
        onRefresh: () -> Unit = {},
        onToggleSave: (String) -> Unit = {},
    ) {
        composeRule.setContent {
            CirqueTheme {
                MountainsScreen(
                    state = state,
                    savedSlugs = savedSlugs,
                    unitSystem = UnitSystem.IMPERIAL,
                    onSearchQueryChange = onSearchQueryChange,
                    onClearSearch = onClearSearch,
                    onRefresh = onRefresh,
                    onToggleSave = onToggleSave,
                    onSelectResort = {},
                    onSelectSearchResult = {},
                )
            }
        }
    }

    @Test
    fun mountainsScreenShowsSpinnerInsteadOfListOnFirstLoad() {
        setMountainsScreen(state = MountainsUiState(isLoading = true))

        assertSpinnerDisplayed()
        composeRule.onNode(hasSetTextAction()).assertDoesNotExist()
        composeRule.onNodeWithText("Could not load mountains").assertDoesNotExist()
    }

    @Test
    fun mountainsScreenShowsLoadErrorAndRetryInvokesRefresh() {
        var refreshCount = 0
        setMountainsScreen(
            state = MountainsUiState(errorMessage = "Requested mountain data was not found (HTTP 404)"),
            onRefresh = { refreshCount++ },
        )

        composeRule.onNodeWithText("Could not load mountains").assertIsDisplayed()
        composeRule.onNodeWithText("Requested mountain data was not found (HTTP 404)").assertIsDisplayed()
        composeRule.onNode(hasSetTextAction()).assertIsDisplayed()
        composeRule.onNodeWithText("Retry").performClick()
        assertEquals(1, refreshCount)
    }

    @Test
    fun mountainsScreenShowsNoResultsMessageWithTrimmedQuery() {
        setMountainsScreen(
            state = MountainsUiState(
                searchQuery = "  zzyzx ",
                isSearching = false,
                searchResults = emptyList(),
            ),
        )

        composeRule.onNodeWithText("Search Results").assertIsDisplayed()
        composeRule.onNodeWithText("No matching mountains found for \"zzyzx\".").assertIsDisplayed()
        composeRule.onNodeWithText("Retry").assertDoesNotExist()
    }

    @Test
    fun mountainsScreenShowsClearSearchIconOnlyForNonEmptyQuery() {
        var query by mutableStateOf("")
        var clearCount = 0
        composeRule.setContent {
            CirqueTheme {
                MountainsScreen(
                    state = MountainsUiState(searchQuery = query),
                    savedSlugs = emptySet(),
                    unitSystem = UnitSystem.IMPERIAL,
                    onSearchQueryChange = {},
                    onClearSearch = { clearCount++ },
                    onRefresh = {},
                    onToggleSave = {},
                    onSelectResort = {},
                    onSelectSearchResult = {},
                )
            }
        }

        composeRule.onNode(hasSetTextAction()).assertIsDisplayed()
        composeRule.onNodeWithContentDescription("Clear search").assertDoesNotExist()

        query = "alta"
        composeRule.waitForIdle()

        composeRule.onNodeWithContentDescription("Clear search").assertIsDisplayed()
        composeRule.onNodeWithContentDescription("Clear search").performClick()
        assertEquals(1, clearCount)
    }

    @Test
    fun mountainsScreenSearchErrorRetryResubmitsTheCurrentQuery() {
        val submitted = mutableListOf<String>()
        setMountainsScreen(
            state = MountainsUiState(
                searchQuery = "hood",
                isSearching = false,
                searchResults = emptyList(),
                searchError = "Cirque weather service is temporarily unavailable (HTTP 503)",
            ),
            onSearchQueryChange = { submitted += it },
        )

        composeRule.onNodeWithText("Cirque weather service is temporarily unavailable (HTTP 503)").assertIsDisplayed()
        // The error replaces the "no matches" copy rather than stacking with it.
        composeRule.onNodeWithText("No matching mountains found for \"hood\".").assertDoesNotExist()
        assertTrue(submitted.isEmpty())
        composeRule.onNodeWithText("Retry").performClick()
        assertEquals(listOf("hood"), submitted)
    }

    @Test
    fun mountainsScreenStarDescriptionsNameTheResortAndToggleThatResort() {
        val resorts = fixtureResorts().take(2)
        val saved = resorts[0]
        val unsaved = resorts[1]
        val toggled = mutableListOf<String>()
        setMountainsScreen(
            state = MountainsUiState(resorts = resorts),
            savedSlugs = setOf(saved.slug),
            onToggleSave = { toggled += it },
        )

        composeRule.onNodeWithContentDescription("Remove ${saved.name} from saved").assertIsDisplayed()
        composeRule.onNodeWithContentDescription("Save ${unsaved.name}").assertIsDisplayed()
        // Each star is distinguishable: no description is shared between rows.
        composeRule.onNodeWithContentDescription("Save ${saved.name}").assertDoesNotExist()
        composeRule.onNodeWithContentDescription("Remove ${unsaved.name} from saved").assertDoesNotExist()

        composeRule.onNodeWithContentDescription("Save ${unsaved.name}").performClick()
        composeRule.onNodeWithContentDescription("Remove ${saved.name} from saved").performClick()
        assertEquals(listOf(unsaved.slug, saved.slug), toggled)
    }

    @Test
    fun mountainsScreenShowsCachedBannerAboveResortsWhenOffline() {
        val resorts = fixtureResorts().take(1)
        setMountainsScreen(
            state = MountainsUiState(
                resorts = resorts,
                isShowingCachedData = true,
                cachedAtEpochMs = null,
            ),
        )

        composeRule.onNodeWithText("Offline • Showing cached data").assertIsDisplayed()
        composeRule.onNodeWithText("All Tracked Resorts").assertIsDisplayed()
        composeRule.onNodeWithText(resorts[0].name).assertIsDisplayed()
    }

    // endregion

    // region Compare

    private fun fiveHoursOld(item: CompareResortItem) =
        item.copy(generatedAt = Instant.now().minusSeconds(5 * 3600 + 60).toString())

    private fun compareItem(confidencePct: Double = 88.0) = CompareResortItem(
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
        confidencePct = confidencePct,
        currentTempC = -6.0,
        windHoldRisk = "low",
    )

    private fun setCompareScreen(
        state: CompareUiState,
        savedSlugs: Set<String> = emptySet(),
        resortNames: Map<String, String> = emptyMap(),
        unitSystem: UnitSystem = UnitSystem.IMPERIAL,
        onSelectSort: (CompareSort) -> Unit = {},
        onToggleSavedOnly: (Boolean) -> Unit = {},
    ) {
        composeRule.setContent {
            CirqueTheme {
                CompareScreen(
                    state = state,
                    savedSlugs = savedSlugs,
                    unitSystem = unitSystem,
                    onRefresh = {},
                    onSelectSort = onSelectSort,
                    onToggleSavedOnly = onToggleSavedOnly,
                    onSelectResort = {},
                    resortNames = resortNames,
                )
            }
        }
    }

    @Test
    fun compareScreenShowsSpinnerBelowFiltersWhileLoading() {
        setCompareScreen(state = CompareUiState(isLoading = true))

        assertSpinnerDisplayed()
        composeRule.onNodeWithText("All Featured").assertIsDisplayed()
        composeRule.onNodeWithText("No resorts available").assertDoesNotExist()
    }

    @Test
    fun compareScreenNamesResortsWithoutAForecast() {
        setCompareScreen(
            state = CompareUiState(items = listOf(compareItem()), unavailableSlugs = listOf("snowbird", "brighton")),
            resortNames = mapOf("snowbird" to "Snowbird", "brighton" to "Brighton"),
        )

        val missing = "No current forecast: Brighton, Snowbird"
        firstList().performScrollToNode(hasText(missing))
        composeRule.onNodeWithText(missing).assertIsDisplayed()
    }

    @Test
    fun compareScreenShowsEmptyFeaturedMessage() {
        setCompareScreen(state = CompareUiState(savedOnly = false, items = emptyList()))

        composeRule.onNodeWithText("No resorts available").assertIsDisplayed()
        composeRule.onNodeWithText("Pull down to refresh resort comparison metrics.").assertIsDisplayed()
        composeRule.onNodeWithText("No saved resorts to compare").assertDoesNotExist()
    }

    @Test
    fun compareScreenShowsEmptySavedGuidance() {
        setCompareScreen(state = CompareUiState(savedOnly = true, items = emptyList()))

        composeRule.onNodeWithText("No saved resorts to compare").assertIsDisplayed()
        composeRule.onNodeWithText(
            "Bookmark resorts in Mountains to compare your personal lineup side-by-side.",
        ).assertIsDisplayed()
        composeRule.onNodeWithText("Saved (0)").assertIsSelected()
        composeRule.onNodeWithText("All Featured").assertIsNotSelected()
    }

    @Test
    fun compareScreenFilterChipsInvokeSavedOnlyCallback() {
        val toggles = mutableListOf<Boolean>()
        setCompareScreen(
            state = CompareUiState(items = listOf(compareItem())),
            savedSlugs = setOf("alta", "snowbird"),
            onToggleSavedOnly = { toggles += it },
        )

        composeRule.onNodeWithText("All Featured").assertIsSelected()
        composeRule.onNodeWithText("Saved (2)").assertIsNotSelected()
        composeRule.onNodeWithText("Saved (2)").performClick()
        composeRule.onNodeWithText("All Featured").performClick()
        assertEquals(listOf(true, false), toggles)
    }

    @Test
    fun compareScreenSortChipsInvokeCallbackForEverySortAndMarkTheActiveOne() {
        val picked = mutableListOf<CompareSort>()
        setCompareScreen(
            state = CompareUiState(sortBy = CompareSort.POWDER_SCORE),
            onSelectSort = { picked += it },
        )

        composeRule.onNodeWithText(CompareSort.POWDER_SCORE.label).assertIsSelected()
        composeRule.onNodeWithText(CompareSort.SNOW_24H.label).assertIsNotSelected()
        CompareSort.entries.forEach { sort ->
            composeRule.onNodeWithText(sort.label).performScrollTo().performClick()
        }
        assertEquals(CompareSort.entries.toList(), picked)
    }

    @Test
    fun compareScreenRendersMetricUnitsAndRoundsConfidence() {
        setCompareScreen(
            state = CompareUiState(items = listOf(compareItem(confidencePct = 87.6))),
            unitSystem = UnitSystem.METRIC,
        )

        composeRule.onNodeWithText("Utah · Mid 2,895 m").assertIsDisplayed()
        composeRule.onNodeWithText("15–28 cm").assertIsDisplayed()
        composeRule.onNodeWithText("-6°C").assertIsDisplayed()
        // 87.6 rounds to 88; truncation would print 87.
        composeRule.onNodeWithText("Wind: Low · 88% conf").assertIsDisplayed()
    }

    // endregion

    // region Accuracy

    private fun setAccuracyScreen(state: AccuracyUiState) {
        composeRule.setContent {
            CirqueTheme {
                AccuracyScreen(state = state, unitSystem = UnitSystem.IMPERIAL, onRefresh = {})
            }
        }
    }

    @Test
    fun accuracyScreenShowsSpinnerOnFirstLoad() {
        setAccuracyScreen(AccuracyUiState(isLoading = true))

        assertSpinnerDisplayed()
        composeRule.onNodeWithText("How Cirque Measures Up").assertDoesNotExist()
        composeRule.onNodeWithText("Verification metrics unavailable").assertDoesNotExist()
    }

    @Test
    fun accuracyScreenRendersDashForMissingCoverageAndPercentWhenPresent() {
        val live = CirqueApiClient.json.decodeFromString<LiveVerificationSummary>(
            loadFixture("live-verification-summary.json"),
        )
        setAccuracyScreen(AccuracyUiState(liveSummary = live))

        // Fixture: Cirque-3.0 has coverage80pct 0.81, Raw NOAA HRRR 3km has null.
        val withCoverage = "148 events • 81% 80-cov • Brier 0.041"
        val withoutCoverage = "148 events • — • Brier 0.089"
        firstList().performScrollToNode(hasText(withCoverage))
        composeRule.onNodeWithText(withCoverage).assertIsDisplayed()
        firstList().performScrollToNode(hasText(withoutCoverage))
        composeRule.onNodeWithText(withoutCoverage).assertIsDisplayed()
        composeRule.onNodeWithText("Raw NOAA HRRR 3km").assertExists()
    }

    @Test
    fun accuracyScreenShowsEmptyLiveSummaryCopyAndGenericExplainerWithoutScorecard() {
        setAccuracyScreen(
            AccuracyUiState(liveSummary = LiveVerificationSummary(sampleCount = 0, source = "empty")),
        )

        composeRule.onNodeWithText("How Cirque Measures Up").assertIsDisplayed()
        composeRule.onNodeWithText("Cirque calibrates raw weather models", substring = true).assertExists()
        val emptyCopy = "Live verification rows will appear as D1 collects daily SNOTEL and station matches."
        firstList().performScrollToNode(hasText(emptyCopy))
        composeRule.onNodeWithText(emptyCopy).assertIsDisplayed()
        composeRule.onNodeWithText("0 samples").assertExists()
        assertNoListItem(hasText("Offline Holdouts vs Raw NWP"))
    }

    @Test
    fun accuracyScreenExplainerUsesScorecardErrorAndSampleCount() {
        val scorecard = CirqueApiClient.json.decodeFromString<AccuracyScorecard>(
            loadFixture("accuracy-scorecard.json"),
        )
        setAccuracyScreen(AccuracyUiState(scorecard = scorecard))

        // Fixture cirque_ml model: maeCm 5.6024 (2.2 in) across 205 events.
        composeRule.onNodeWithText("within 2.2\" across 205 verified events", substring = true).assertExists()
        assertNoListItem(hasText("Live D1 Verification"))
    }

    // endregion

    // region Settings

    private val radioRole = SemanticsMatcher.expectValue(SemanticsProperties.Role, Role.RadioButton)

    @Test
    fun settingsScreenUnitAndThemeRowsAreRadioButtonsThatInvokeCallbacks() {
        var chosenUnits: UnitSystem? = null
        var chosenTheme: ThemePreference? = null
        var chosenSeason: SeasonMode? = null
        composeRule.setContent {
            CirqueTheme {
                SettingsScreen(
                    unitSystem = UnitSystem.IMPERIAL,
                    themePreference = ThemePreference.SYSTEM,
                    seasonMode = SeasonMode.SUMMER,
                    onSelectUnitSystem = { chosenUnits = it },
                    onSelectThemePreference = { chosenTheme = it },
                    onSelectSeasonMode = { chosenSeason = it },
                )
            }
        }
        val list = composeRule.onNode(hasScrollAction())

        composeRule.onNodeWithText("Summer (Alpine Trails & Lightning)").assertIsSelected()
        composeRule.onNodeWithText("Winter (Snow & Powder)").assertIsNotSelected()

        list.performScrollToNode(hasText(UnitSystem.METRIC.label))
        composeRule.onNode(hasText(UnitSystem.IMPERIAL.label) and radioRole).assertIsSelected()
        composeRule.onNode(hasText(UnitSystem.METRIC.label) and radioRole).assertIsNotSelected()
        composeRule.onNodeWithText(UnitSystem.METRIC.label).performClick()
        assertEquals(UnitSystem.METRIC, chosenUnits)

        list.performScrollToNode(hasText(ThemePreference.DARK.label))
        composeRule.onNode(hasText(ThemePreference.SYSTEM.label) and radioRole).assertIsSelected()
        composeRule.onNode(hasText(ThemePreference.DARK.label) and radioRole).assertIsNotSelected()
        composeRule.onNodeWithText(ThemePreference.DARK.label).performClick()
        assertEquals(ThemePreference.DARK, chosenTheme)

        assertNull("Season must not change when other settings are tapped", chosenSeason)
    }

    // endregion

    // region Powder alerts

    private fun setPowderAlertsScreen(
        rules: List<PowderAlertRule>,
        matches: List<CompareResortItem> = emptyList(),
        isUpdating: Boolean = false,
        resorts: List<Resort> = emptyList(),
        hasForecasts: Boolean = false,
        unitSystem: UnitSystem = UnitSystem.IMPERIAL,
        onBack: () -> Unit = {},
        onAddRule: (PowderAlertRule) -> Unit = {},
        onToggleRule: (String) -> Unit = {},
        onDeleteRule: (String) -> Unit = {},
    ) {
        composeRule.setContent {
            CirqueTheme {
                PowderAlertsScreen(
                    rules = rules,
                    matches = matches,
                    resorts = resorts,
                    hasForecasts = hasForecasts,
                    isShowingCachedData = isUpdating,
                    isUpdating = isUpdating,
                    cachedAtEpochMs = null,
                    unitSystem = unitSystem,
                    onBack = onBack,
                    onAddRule = onAddRule,
                    onToggleRule = onToggleRule,
                    onDeleteRule = onDeleteRule,
                    onSelectResort = {},
                )
            }
        }
    }

    @Test
    fun powderAlertsScreenShowsNoAlertsCopyWithoutRules() {
        var backCount = 0
        setPowderAlertsScreen(rules = emptyList(), hasForecasts = true, onBack = { backCount++ })

        composeRule.onNodeWithText("Powder Alerts").assertIsDisplayed()
        composeRule.onNodeWithText(
            "No alerts yet. Add one to flag resorts that meet your snowfall and powder score.",
        ).assertIsDisplayed()
        composeRule.onNodeWithText("Add alert").assertIsDisplayed()
        // Match-status copy belongs to the has-rules state only.
        composeRule.onNodeWithText("No forecasts meet your alerts right now.").assertDoesNotExist()
        composeRule.onNodeWithText("Forecasts are not available to check yet.").assertDoesNotExist()
        composeRule.onNodeWithContentDescription("Back").performClick()
        assertEquals(1, backCount)
    }

    @Test
    fun powderAlertsGiveTheAgeOfAnOldForecastAndDoNotCallALoadOffline() {
        setPowderAlertsScreen(
            rules = listOf(PowderAlertRule(id = "any")),
            matches = listOf(fiveHoursOld(compareItem())),
            isUpdating = true,
            hasForecasts = true,
        )

        composeRule.onNodeWithText("5 h old").assertIsDisplayed()
        composeRule.onNodeWithText("Updating • Showing cached data").assertIsDisplayed()
    }

    @Test
    fun powderAlertsScreenShowsForecastsUnavailableCopyAndRuleCallbacks() {
        val resorts = fixtureResorts().take(2)
        val watched = resorts[1]
        val toggled = mutableListOf<String>()
        val deleted = mutableListOf<String>()
        setPowderAlertsScreen(
            rules = listOf(PowderAlertRule(id = "rule-1", resortSlug = watched.slug)),
            resorts = resorts,
            hasForecasts = false,
            unitSystem = UnitSystem.METRIC,
            onToggleRule = { toggled += it },
            onDeleteRule = { deleted += it },
        )
        val list = composeRule.onNodeWithTag("powder_alerts_screen")

        composeRule.onNodeWithText("Forecasts are not available to check yet.").assertIsDisplayed()
        composeRule.onNodeWithText("No forecasts meet your alerts right now.").assertDoesNotExist()
        assertNoListItem(hasText("No alerts yet.", substring = true))

        // Defaults: 15 cm / 24h and a 7.5 powder score.
        list.performScrollToNode(hasText("≥ 15.0 cm / 24h • Score ≥ 7.5"))
        composeRule.onNodeWithText("≥ 15.0 cm / 24h • Score ≥ 7.5").assertIsDisplayed()
        composeRule.onNodeWithText(watched.name).assertIsDisplayed()

        val toggle = hasContentDescription("Enable alert for ${watched.name}")
        list.performScrollToNode(toggle)
        composeRule.onNode(toggle).performClick()
        assertEquals(listOf("rule-1"), toggled)

        val delete = hasContentDescription("Delete alert for ${watched.name}")
        list.performScrollToNode(delete)
        composeRule.onNode(delete).performClick()
        assertEquals(listOf("rule-1"), deleted)
    }

    @Test
    fun powderAlertsScreenAddFormCancelsWithoutSavingAndSavesDefaultRule() {
        val added = mutableListOf<PowderAlertRule>()
        setPowderAlertsScreen(rules = emptyList(), onAddRule = { added += it })
        val list = composeRule.onNodeWithTag("powder_alerts_screen")

        composeRule.onNodeWithText("Add alert").performClick()
        list.performScrollToNode(hasText("Minimum powder score: 7.5"))
        composeRule.onNodeWithText("Minimum powder score: 7.5").assertIsDisplayed()
        composeRule.onNodeWithText("Minimum 24h snow: 5.9\"").assertExists()
        list.performScrollToNode(hasText("Cancel"))
        composeRule.onNodeWithText("Cancel").performScrollTo().performClick()

        assertTrue(added.isEmpty())
        composeRule.onNodeWithText("Save alert").assertDoesNotExist()

        list.performScrollToNode(hasText("Add alert"))
        composeRule.onNodeWithText("Add alert").performClick()
        list.performScrollToNode(hasText("Save alert"))
        composeRule.onNodeWithText("Save alert").performScrollTo().performClick()

        assertEquals(1, added.size)
        val rule = added.single()
        assertNull(rule.resortSlug)
        assertEquals(PowderAlertRule.DEFAULT_MIN_SNOW_24H_CM, rule.minSnow24hCm, 0.0)
        assertEquals(PowderAlertRule.DEFAULT_MIN_POWDER_SCORE, rule.minPowderScore, 0.0)
        assertTrue(rule.isEnabled)
        composeRule.onNodeWithText("Save alert").assertDoesNotExist()
        composeRule.onNodeWithText("Add alert").assertExists()
    }

    // endregion

    // region Map

    private fun setMapScreen(
        resorts: List<Resort>,
        leaders: List<CompareResortItem> = emptyList(),
        isLoading: Boolean = false,
        errorMessage: String? = null,
        hasRanking: Boolean = true,
        onSelectResort: (String) -> Unit = {},
        onRetry: () -> Unit = {},
    ) {
        composeRule.setContent {
            CirqueTheme {
                MapScreen(
                    resorts = resorts,
                    leaders = leaders,
                    unitSystem = UnitSystem.IMPERIAL,
                    onSelectResort = onSelectResort,
                    isLoading = isLoading,
                    errorMessage = errorMessage,
                    onRetry = onRetry,
                    hasRanking = hasRanking,
                )
            }
        }
    }

    @Test
    fun mapScreenShowsSpinnerWhileResortsLoad() {
        setMapScreen(resorts = emptyList(), isLoading = true)

        composeRule.onNodeWithTag("map_screen").assertIsDisplayed()
        assertSpinnerDisplayed()
        composeRule.onNodeWithText("Retry").assertDoesNotExist()
        composeRule.onNodeWithText("Forecast").assertDoesNotExist()
    }

    @Test
    fun mapScreenShowsLoadErrorAndRetryInvokesCallback() {
        var retryCount = 0
        setMapScreen(
            resorts = emptyList(),
            errorMessage = "Cirque weather service is temporarily unavailable (HTTP 503)",
            onRetry = { retryCount++ },
        )

        composeRule.onNodeWithText("Could not load mountains").assertIsDisplayed()
        composeRule.onNodeWithText("Cirque weather service is temporarily unavailable (HTTP 503)").assertIsDisplayed()
        composeRule.onAllNodes(indeterminateProgress).assertCountEquals(0)
        assertEquals(0, retryCount)
        composeRule.onNodeWithText("Retry").performClick()
        assertEquals(1, retryCount)
    }

    @Test
    fun mapScreenShowsEmptyMessageWithRetryWhenThereAreNoResortsAndNoError() {
        var retryCount = 0
        setMapScreen(resorts = emptyList(), onRetry = { retryCount++ })

        composeRule.onNodeWithText("No resorts available").assertIsDisplayed()
        composeRule.onNodeWithText("Tap retry to reload the resort map.").assertIsDisplayed()
        composeRule.onNodeWithText("Could not load mountains").assertDoesNotExist()
        composeRule.onNodeWithText("Retry").performClick()
        assertEquals(1, retryCount)
    }

    @Test
    fun mapScreenShowsResortsWithSnowDataAndFiltersByRegion() {
        val all = fixtureResorts()
        val utah = all.filter { it.region == "Utah Wasatch" }.take(3)
        val rockies = all.filter { it.region == "Northern Rockies" }
        val leaders = fixtureDashboard().leaders
        var openedSlug: String? = null
        assertEquals("Fixture should keep two Northern Rockies resorts", 2, rockies.size)
        assertEquals("Fixture dashboard should lead with the first Utah resort", utah.first().slug, leaders.first().slug)

        // A stale error or a background refresh must not hide resorts that are already loaded.
        setMapScreen(
            resorts = utah + rockies,
            leaders = leaders,
            isLoading = true,
            errorMessage = "stale error",
            onSelectResort = { openedSlug = it },
        )

        composeRule.onNodeWithTag("map_screen").assertIsDisplayed()
        composeRule.onNodeWithText("5 resorts").assertIsDisplayed()
        composeRule.onNodeWithText("All").assertIsSelected()
        composeRule.onNodeWithText(utah.first().name).assertIsDisplayed()
        // Fixture leader: 12.4–25.4 cm / 24h, powder score 9.1.
        composeRule.onNodeWithText("24h 5–10\" · Score 9.1").assertIsDisplayed()
        composeRule.onNodeWithText("Could not load mountains").assertDoesNotExist()
        composeRule.onNodeWithText("stale error").assertDoesNotExist()
        composeRule.onAllNodes(indeterminateProgress).assertCountEquals(0)

        composeRule.onNodeWithText("Northern Rockies").performScrollTo().performClick()

        composeRule.onNodeWithText("Northern Rockies").assertIsSelected()
        composeRule.onNodeWithText("All").assertIsNotSelected()
        composeRule.onNodeWithText("2 resorts").assertIsDisplayed()
        composeRule.onNodeWithText(rockies.first().name).assertIsDisplayed()
        composeRule.onNodeWithText(utah.first().name).assertDoesNotExist()
        composeRule.onNodeWithText("Score", substring = true).assertDoesNotExist()
        composeRule.onNodeWithText("Forecast").performClick()
        assertEquals(rockies.first().slug, openedSlug)
    }

    @Test
    fun mapPinsAreNamedButtonsThatTellNoSnowFromNoForecast() {
        val resorts = fixtureResorts().filter { it.region == "Utah Wasatch" }.take(3)
        val leader = fixtureDashboard().leaders.first().copy(generatedAt = Instant.now().toString())
        setMapScreen(
            resorts = resorts,
            leaders = listOf(
                leader,
                leader.copy(slug = resorts[1].slug, name = resorts[1].name, snow24h = SnowRange(0.0, 0.0, 0.0)),
            ),
        )

        composeRule.onNodeWithTag("map_pin_${resorts[0].slug}")
            .assertContentDescriptionEquals("${resorts[0].name}, 5–10\" of snow in 24 hours")
            .assertIsSelected()
            .assertWidthIsEqualTo(48.dp)
            .assertHeightIsEqualTo(48.dp)
        composeRule.onNodeWithTag("map_pin_${resorts[1].slug}")
            .assertContentDescriptionEquals("${resorts[1].name}, 0–0\" of snow in 24 hours")
        composeRule.onNodeWithTag("map_pin_${resorts[2].slug}")
            .assertContentDescriptionEquals("${resorts[2].name}, no current forecast")
            .assertIsNotSelected()
            // What TalkBack does on a double tap.
            .performSemanticsAction(SemanticsActions.OnClick)
        composeRule.onNodeWithTag("map_pin_${resorts[2].slug}").assertIsSelected()
        composeRule.onNodeWithText(resorts[2].name).assertIsDisplayed()
        composeRule.onNodeWithText("No current forecast").assertIsDisplayed()
    }

    @Test
    fun mapGivesTheAgeOfAnOldForecastInPinsAndList() {
        val resorts = fixtureResorts().filter { it.region == "Utah Wasatch" }.take(2)
        setMapScreen(resorts = resorts, leaders = listOf(fiveHoursOld(fixtureDashboard().leaders.first())))

        composeRule.onNodeWithTag("map_pin_${resorts[0].slug}")
            .assertContentDescriptionEquals("${resorts[0].name}, 5–10\" of snow in 24 hours, 5 h old")
        composeRule.onNodeWithContentDescription("Show resorts as a list").performClick()
        composeRule.onNodeWithText("24h 5–10\" · 5 h old").assertIsDisplayed()
    }

    @Test
    fun mapDoesNotClaimAForecastIsMissingBeforeARankingHasLoaded() {
        val resort = fixtureResorts().first()
        setMapScreen(resorts = listOf(resort), hasRanking = false)

        composeRule.onNodeWithTag("map_pin_${resort.slug}")
            .assertContentDescriptionEquals("${resort.name}, forecast not loaded")
        composeRule.onNodeWithText("Forecast not loaded").assertIsDisplayed()
        composeRule.onNodeWithText("No current forecast").assertDoesNotExist()
    }

    @Test
    fun forecastScreenSaysWhenRoadStatusCouldNotBeCheckedAndOffersRetryBesideSlowExtras() {
        var retries = 0
        val forecast = altaForecast()
        setForecastScreen(
            state = ForecastUiState(
                selectedResortSlug = "alta",
                forecast = forecast.copy(provenance = forecast.provenance.copy(cacheStatus = "stale")),
                isLoading = true,
                hasTravelFailed = true,
            ),
            onRefresh = { retries++ },
        )

        composeRule.onNodeWithText("Retry").performClick()
        assertEquals(1, retries)
        firstList().performScrollToNode(hasText("Road status could not be checked."))
        composeRule.onNodeWithText("Road status could not be checked.").assertIsDisplayed()
    }

    @Test
    fun mapPinsCanBeChosenWithAKeyboard() {
        val resorts = fixtureResorts().filter { it.region == "Utah Wasatch" }.take(2)
        setMapScreen(resorts = resorts)

        val pin = composeRule.onNodeWithTag("map_pin_${resorts[1].slug}")
        pin.assertIsNotSelected()
        pin.requestFocus()
        pin.performKeyInput { pressKey(Key.Enter) }
        pin.assertIsSelected()
    }

    @Test
    fun mapPinsStayTappableAfterZoom() {
        val resorts = fixtureResorts().filter { it.region == "Utah Wasatch" }.take(3)
        setMapScreen(resorts = resorts)
        val pin = composeRule.onNodeWithTag("map_pin_${resorts[1].slug}")
        val before = pin.getBoundsInRoot()

        // Pinch around the pin itself, so it stays on the map.
        pin.performTouchInput {
            pinch(
                start0 = center - Offset(20f, 0f), end0 = center - Offset(60f, 0f),
                start1 = center + Offset(20f, 0f), end1 = center + Offset(60f, 0f),
            )
        }
        composeRule.waitForIdle()

        assertTrue("The pinch should move the pin", pin.getBoundsInRoot() != before)
        pin.assertIsNotSelected()
        pin.performTouchInput { click(center) }
        composeRule.mainClock.advanceTimeBy(500)
        pin.assertIsSelected()
    }

    @Test
    fun mapListOffersTheSameResortsAndOpensTheirForecast() {
        val resorts = fixtureResorts().filter { it.region == "Utah Wasatch" }.take(3)
        var openedSlug: String? = null
        setMapScreen(resorts = resorts, onSelectResort = { openedSlug = it })

        composeRule.onNodeWithContentDescription("Show resorts as a list").performClick()
        composeRule.onNodeWithTag("map_resort_list").performScrollToNode(hasText(resorts[2].name))
        composeRule.onNodeWithText(resorts[2].name).performClick()
        assertEquals(resorts[2].slug, openedSlug)
    }

    @Test
    fun mountainsScreenNamesResortsWithoutAForecastAndMarksOldRows() {
        val resorts = fixtureResorts().take(2)
        val dashboard = fixtureDashboard()
        setMountainsScreen(
            state = MountainsUiState(
                resorts = resorts,
                dashboard = dashboard.copy(
                    leaders = listOf(
                        dashboard.leaders.first().copy(
                            stale = true,
                            generatedAt = Instant.now().minusSeconds(5 * 3600 + 60).toString(),
                        ),
                    ),
                    unavailableSlugs = listOf(resorts[1].slug),
                ),
            ),
        )

        composeRule.onNodeWithText("Forecasts made 5 h ago").assertExists()
        firstList().performScrollToNode(hasText("5 h old"))
        composeRule.onNodeWithText("5 h old").assertExists()
        firstList().performScrollToNode(hasText("No current forecast"))
        composeRule.onNodeWithText("No current forecast").assertExists()
    }

    @Test
    fun powderAlertsScreenSelectingStormPresetUpdatesThresholdsAndSavesRule() {
        val added = mutableListOf<PowderAlertRule>()
        setPowderAlertsScreen(
            rules = emptyList(),
            unitSystem = UnitSystem.METRIC,
            onAddRule = { added += it },
        )
        val list = composeRule.onNodeWithTag("powder_alerts_screen")

        composeRule.onNodeWithText("Add alert").performClick()
        list.performScrollToNode(hasTestTag("powder_alert_preset_deep_storm"))
        composeRule.onNodeWithTag("powder_alert_preset_deep_storm")
            .assertIsDisplayed()
            .performClick()

        list.performScrollToNode(hasText("Minimum 24h snow: 30.0 cm"))
        composeRule.onNodeWithText("Minimum 24h snow: 30.0 cm").assertIsDisplayed()
        composeRule.onNodeWithText("Minimum powder score: 8.5").assertIsDisplayed()

        list.performScrollToNode(hasText("Save alert"))
        composeRule.onNodeWithText("Save alert").performScrollTo().performClick()

        assertEquals(1, added.size)
        assertEquals(30.0, added.single().minSnow24hCm, 0.0)
        assertEquals(8.5, added.single().minPowderScore, 0.0)
    }

    @Test
    fun forecastScreenShowsElevationBandBreakdownAndSelectsBand() {
        var selectedBand: ElevationBandKey? = null
        setForecastScreen(
            state = ForecastUiState(
                selectedResortSlug = "alta",
                forecast = altaForecast(),
                selectedBand = ElevationBandKey.MID,
            ),
            onSelectBand = { selectedBand = it },
        )

        firstList().performScrollToNode(hasTestTag("elevation_band_breakdown"))
        composeRule.onNodeWithText("Elevation Snow Breakdown").assertIsDisplayed()
        composeRule.onNodeWithTag("band_breakdown_base").assertIsDisplayed()
        composeRule.onNodeWithTag("band_breakdown_mid").assertIsSelected()
        composeRule.onNodeWithTag("band_breakdown_summit")
            .assertIsDisplayed()
            .performClick()

        assertEquals(ElevationBandKey.SUMMIT, selectedBand)
    }

    @Test
    fun mountainsScreenExposesSearchAccessibilityDescription() {
        setMountainsScreen(
            state = MountainsUiState(
                resorts = fixtureResorts().take(2),
                dashboard = fixtureDashboard(),
            ),
        )

        composeRule.onNodeWithContentDescription("Search ski resorts or mountain peaks")
            .assertIsDisplayed()
    }

    // endregion
}
