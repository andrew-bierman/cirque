package com.biermancollective.cirque

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.assertContentDescriptionEquals
import androidx.compose.ui.test.assertIsNotSelected
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performSemanticsAction
import com.biermancollective.cirque.model.BandForecast
import com.biermancollective.cirque.model.ElevationBandKey
import com.biermancollective.cirque.model.HourlyPoint
import com.biermancollective.cirque.model.SnowRange
import com.biermancollective.cirque.ui.HourlyForecastSection
import com.biermancollective.cirque.ui.theme.CirqueTheme
import com.biermancollective.cirque.util.UnitSystem
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

/** Storm-wave chips and the hourly horizon, driven through [HourlyForecastSection]. */
@RunWith(RobolectricTestRunner::class)
class StormWavesComposeTest {
    @get:Rule
    val composeRule = createComposeRule()

    private fun band(hourly: List<HourlyPoint>) = BandForecast(
        band = ElevationBandKey.MID,
        elevationM = 2945.0,
        elevationFt = 9662.0,
        snowOvernightCm = 0.0,
        snow24h = SnowRange(5.0, 8.4, 12.4),
        snow48h = SnowRange(10.0, 17.3, 25.0),
        snow7d = SnowRange(10.0, 17.3, 25.0),
        currentTempC = -6.0,
        currentWindKph = 15.0,
        avgSlr24h = 13.0,
        powderScore = 7.0,
        hourly = hourly,
    )

    private var hourly by mutableStateOf(emptyList<HourlyPoint>())

    private fun setSection(points: List<HourlyPoint>, unitSystem: UnitSystem = UnitSystem.METRIC) {
        hourly = points
        composeRule.setContent {
            CirqueTheme {
                // Scrolls so that no part of the card is squeezed out on the small test screen.
                Column(modifier = Modifier.verticalScroll(rememberScrollState())) {
                    HourlyForecastSection(band = band(hourly), unitSystem = unitSystem)
                }
            }
        }
    }

    private fun tap(tag: String) {
        composeRule.onNodeWithTag(tag).performSemanticsAction(SemanticsActions.OnClick)
        composeRule.waitForIdle()
    }

    private fun assertTitleHorizon(label: String) {
        composeRule.onNodeWithText("Hourly Snow & Temp (Next $label)").assertExists()
    }

    @Test
    fun chipsShowEachWaveInMetricUnits() {
        setSection(twoWaveSeries())

        composeRule.onNodeWithText("Wave 1 · Today 8a – 2p · 8.4 cm").assertExists()
        composeRule.onNodeWithText("Peak 3.4 cm/hr · 13:1 SLR").assertExists()
        composeRule.onNodeWithText("Wave 2 · Mon 12p – 2p · 8.0 cm").assertExists()
        composeRule.onNodeWithTag("storm_wave_1").assertContentDescriptionEquals(
            "Wave 1, Today 8a – 2p, 8.4 cm total, p10 to p90 range 5–12 cm, peak 3.4 cm per hour, 13:1 SLR",
        )
        composeRule.onNodeWithTag("storm_wave_3").assertDoesNotExist()
    }

    @Test
    fun chipsShowEachWaveInImperialUnits() {
        setSection(twoWaveSeries(), unitSystem = UnitSystem.IMPERIAL)

        composeRule.onNodeWithText("Wave 1 · Today 8a – 2p · 3.3\"").assertExists()
        composeRule.onNodeWithText("Wave 2 · Mon 12p – 2p · 3.1\"").assertExists()
        composeRule.onNodeWithTag("storm_wave_1").assertContentDescriptionEquals(
            "Wave 1, Today 8a – 2p, 3.3\" total, p10 to p90 range 2–5\", peak 1.3\" per hour, 13:1 SLR",
        )
    }

    @Test
    fun aSingleWaveIsCalledStormAndOneDayOfHoursHasNoHorizonChips() {
        setSection(twoWaveSeries().take(24))

        composeRule.onNodeWithText("Storm · Today 8a – 2p · 8.4 cm").assertExists()
        composeRule.onNodeWithTag("hourly_horizon_24h").assertDoesNotExist()
        assertTitleHorizon("24h")
    }

    @Test
    fun selectingALaterWaveMarksItWidensTheHorizonAndScrollsToItsStart() {
        setSection(twoWaveSeries())
        assertTitleHorizon("24h")
        composeRule.onNodeWithTag("hourly_horizon_24h").assertIsSelected()
        composeRule.onNodeWithTag("storm_wave_2").assertIsNotSelected()
        composeRule.onNodeWithTag("hourly_hour_0").assertExists()

        tap("storm_wave_2")

        composeRule.onNodeWithTag("storm_wave_2").assertIsSelected()
        composeRule.onNodeWithTag("storm_wave_1").assertIsNotSelected()
        assertTitleHorizon("48h")
        composeRule.onNodeWithTag("hourly_horizon_48h").assertIsSelected()
        composeRule.onNodeWithTag("hourly_horizon_24h").assertIsNotSelected()
        composeRule.onNodeWithTag("hourly_hour_30").assertExists()
        composeRule.onNodeWithTag("hourly_hour_0").assertDoesNotExist()

        // An earlier wave keeps the wider horizon.
        tap("storm_wave_1")
        composeRule.onNodeWithTag("storm_wave_1").assertIsSelected()
        composeRule.onNodeWithTag("storm_wave_2").assertIsNotSelected()
        assertTitleHorizon("48h")
        composeRule.onNodeWithTag("hourly_hour_2").assertExists()
    }

    @Test
    fun aHorizonTooShortForTheSelectedWaveClearsTheSelection() {
        setSection(twoWaveSeries())
        tap("storm_wave_2")

        tap("hourly_horizon_72h")
        composeRule.onNodeWithTag("storm_wave_2").assertIsSelected()
        assertTitleHorizon("72h")

        tap("hourly_horizon_24h")
        composeRule.onNodeWithTag("storm_wave_2").assertIsNotSelected()
        assertTitleHorizon("24h")
    }

    @Test
    fun aShorterSeriesFallsBackToAHorizonItCanFill() {
        setSection(twoWaveSeries())
        tap("hourly_horizon_72h")

        composeRule.runOnIdle { hourly = twoWaveSeries().take(40) }

        assertTitleHorizon("48h")
        composeRule.onNodeWithTag("hourly_horizon_48h").assertIsSelected()
        composeRule.onNodeWithTag("hourly_horizon_72h").assertDoesNotExist()
    }

    @Test
    fun aFullWeekOffersEveryHorizonAndADryWeekHasNoWaveRow() {
        setSection(List(168) { stormHour(it) })

        composeRule.onNodeWithTag("storm_waves").assertDoesNotExist()
        composeRule.onNodeWithText("Storm waves").assertDoesNotExist()
        for (label in listOf("24h", "48h", "72h", "7d")) {
            composeRule.onNodeWithTag("hourly_horizon_$label").assertExists()
        }
        tap("hourly_horizon_7d")
        assertTitleHorizon("7d")
    }
}
