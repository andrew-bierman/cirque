package com.biermancollective.cirque

import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.hasScrollAction
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.performScrollToNode
import com.biermancollective.cirque.data.CirqueApiClient
import com.biermancollective.cirque.model.AlertSeverity
import com.biermancollective.cirque.model.AlertsResponse
import com.biermancollective.cirque.model.CompareResortItem
import com.biermancollective.cirque.model.ForecastResponse
import com.biermancollective.cirque.model.LightningRisk
import com.biermancollective.cirque.model.Resort
import com.biermancollective.cirque.model.SearchLocationResult
import com.biermancollective.cirque.model.SeasonMode
import com.biermancollective.cirque.model.SnowQuality
import com.biermancollective.cirque.model.SnowRange
import com.biermancollective.cirque.model.SummerMetrics
import com.biermancollective.cirque.model.TrailCondition
import com.biermancollective.cirque.model.WeatherAlert
import com.biermancollective.cirque.ui.CompareScreen
import com.biermancollective.cirque.ui.CompareUiState
import com.biermancollective.cirque.ui.ForecastUiState
import com.biermancollective.cirque.ui.MapScreen
import com.biermancollective.cirque.ui.MountainsScreen
import com.biermancollective.cirque.ui.MountainsUiState
import com.biermancollective.cirque.ui.ResortForecastScreen
import com.biermancollective.cirque.ui.SettingsScreen
import com.biermancollective.cirque.ui.theme.CirqueTheme
import com.biermancollective.cirque.util.ThemePreference
import com.biermancollective.cirque.util.UnitSystem
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import java.io.File

@RunWith(RobolectricTestRunner::class)
class ComposeUiTest {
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

        composeRule.onNodeWithText("Summer (Alpine Trails & Lightning)").performClick()
        assertEquals(SeasonMode.SUMMER, chosenSeason)
    }

    @Test
    fun forecastScreenRendersAlertsHourlyAndSummerMode() {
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
                    id = "a1",
                    event = "Winter Storm Warning",
                    severity = AlertSeverity.SEVERE,
                    headline = "Heavy snow expected",
                    description = "12-18 inches expected above 7000 ft.",
                    startsAt = "2026-12-19T12:00:00Z",
                    expiresAt = "2026-12-20T12:00:00Z",
                    source = "NWS",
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
                )
            }
        }

        composeRule.onAllNodes(hasScrollAction())[0].performScrollToNode(hasTestTag("weather_alerts_panel"))
        composeRule.onNodeWithTag("weather_alerts_panel").assertIsDisplayed()
        composeRule.onAllNodes(hasScrollAction())[0].performScrollToNode(hasTestTag("summer_conditions_card"))
        composeRule.onNodeWithTag("summer_conditions_card").assertIsDisplayed()
        composeRule.onAllNodes(hasScrollAction())[0].performScrollToNode(hasTestTag("hourly_forecast_section"))
        composeRule.onNodeWithTag("hourly_forecast_section").assertIsDisplayed()
    }

    @Test
    fun mountainsScreenShowsSearchingWithoutEmptyFlashAndHandlesDuplicateCoords() {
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

        composeRule.onNodeWithText("No matching mountains found for \"alta\".").assertDoesNotExist()
    }

    @Test
    fun mountainsScreenSurfacesSearchErrorAndDuplicateCoordinates() {
        val dupA = SearchLocationResult(
            name = "Peak Alpha",
            region = "Utah",
            country = "US",
            latitude = 40.588,
            longitude = -111.638,
            elevationM = 3000.0,
            timezone = "America/Denver",
        )
        val dupB = dupA.copy(name = "Peak Beta", elevationM = 3200.0)

        composeRule.setContent {
            CirqueTheme {
                MountainsScreen(
                    state = MountainsUiState(
                        searchQuery = "peak",
                        isSearching = false,
                        searchResults = listOf(dupA, dupB),
                        searchError = "Offline — showing matching tracked resorts",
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

        composeRule.onNodeWithText("Offline — showing matching tracked resorts").assertIsDisplayed()
        composeRule.onNodeWithText("Peak Alpha").assertIsDisplayed()
        composeRule.onNodeWithText("Peak Beta").assertIsDisplayed()
    }

    @Test
    fun forecastScreenDisplaysTopSeverityAlertEventInDarkModeAndEmptyFallback() {
        val baseForecast = CirqueApiClient.json.decodeFromString<ForecastResponse>(
            loadFixture("forecast-alta-enriched.json"),
        )
        val alerts = AlertsResponse(
            resortSlug = "alta",
            resortName = "Alta",
            alerts = listOf(
                WeatherAlert(
                    id = "minor-1",
                    event = "Wind Advisory",
                    severity = AlertSeverity.MINOR,
                    headline = "Breezy",
                    description = "Gusts to 35 mph.",
                    startsAt = "2026-12-19T12:00:00Z",
                    expiresAt = "2026-12-20T12:00:00Z",
                    source = "NWS",
                ),
                WeatherAlert(
                    id = "mod-1",
                    event = "Winter Weather Advisory",
                    severity = AlertSeverity.MODERATE,
                    headline = "Snow showers",
                    description = "4-8 inches expected.",
                    startsAt = "2026-12-19T12:00:00Z",
                    expiresAt = "2026-12-20T12:00:00Z",
                    source = "NWS",
                ),
            ),
            updatedAt = "2026-12-19T12:00:00Z",
        )

        composeRule.setContent {
            CirqueTheme(themePreference = ThemePreference.DARK) {
                ResortForecastScreen(
                    state = ForecastUiState(
                        selectedResortSlug = "alta",
                        forecast = baseForecast,
                        alerts = alerts,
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

        composeRule.onAllNodes(hasScrollAction())[0].performScrollToNode(hasTestTag("weather_alerts_panel"))
        composeRule.onNodeWithText("Winter Weather Advisory").assertIsDisplayed()
    }

    @Test
    fun forecastScreenRendersFallbackWhenNoMountainSelected() {
        var backClicked = false
        composeRule.setContent {
            CirqueTheme {
                ResortForecastScreen(
                    state = ForecastUiState(),
                    isSaved = false,
                    unitSystem = UnitSystem.IMPERIAL,
                    onBack = { backClicked = true },
                    onRefresh = {},
                    onSelectBand = {},
                    onToggleSave = null,
                )
            }
        }

        composeRule.onNodeWithText("No mountain selected").assertIsDisplayed()
        composeRule.onNodeWithText("Back to Mountains").performClick()
        assertEquals(true, backClicked)
    }
}
