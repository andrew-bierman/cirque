package com.biermancollective.cirque

import android.app.Application
import android.content.Intent
import android.net.Uri
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.test.core.app.ApplicationProvider
import com.biermancollective.cirque.ui.CirqueApp
import com.biermancollective.cirque.ui.CirqueViewModel
import com.biermancollective.cirque.ui.ForecastUiState
import com.biermancollective.cirque.ui.ResortForecastScreen
import com.biermancollective.cirque.ui.theme.CirqueTheme
import com.biermancollective.cirque.util.UnitSystem
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.shadows.ShadowLooper

/** Links into a forecast, and sharing one out of the app. */
@RunWith(RobolectricTestRunner::class)
class DeepLinkAndShareUiTest : CirqueViewModelTestBase() {
    @get:Rule
    val composeRule = createComposeRule()

    private val application: Application
        get() = ApplicationProvider.getApplicationContext()

    private var pendingSlug by mutableStateOf<String?>(null)
    private var consumedCount = 0

    private fun makeAltaViewModel(): CirqueViewModel = makeViewModel(
        okHttpFromHandler { request ->
            when (request.url.encodedPath) {
                "/v1/resorts/alta/forecast" -> 200 to loadFixture("forecast-alta-enriched.json")
                else -> 404 to """{"error":"Not found"}"""
            }
        },
    )

    private fun setApp(viewModel: CirqueViewModel) {
        composeRule.setContent {
            CirqueApp(
                viewModel = viewModel,
                pendingDeepLinkSlug = pendingSlug,
                onDeepLinkConsumed = {
                    consumedCount++
                    pendingSlug = null
                },
            )
        }
    }

    private fun waitForText(text: String) {
        composeRule.waitUntil(timeoutMillis = 5_000) {
            ShadowLooper.idleMainLooper()
            composeRule.onAllNodesWithText(text).fetchSemanticsNodes().isNotEmpty()
        }
    }

    private fun view(link: String): Intent = Intent(Intent.ACTION_VIEW, Uri.parse(link))

    @Test
    fun aLinkOpensItsForecastOnceAndBackLeavesIt() {
        pendingSlug = "alta"
        val viewModel = makeAltaViewModel()
        setApp(viewModel)

        waitForText("Likely 24h Snowfall")
        assertEquals("alta", viewModel.forecastState.value.selectedResortSlug)
        assertEquals(1, consumedCount)
        assertNull(pendingSlug)

        composeRule.onNodeWithContentDescription("Back").performClick()
        waitForText("Compare")
        composeRule.onNodeWithText("Likely 24h Snowfall").assertDoesNotExist()

        // The same link works again.
        composeRule.runOnIdle { pendingSlug = "alta" }
        waitForText("Likely 24h Snowfall")
        assertEquals(2, consumedCount)
    }

    @Test
    fun aLinkThatArrivesOverTheAlertsScreenClosesIt() {
        setApp(makeAltaViewModel())
        composeRule.onNodeWithContentDescription("Powder alerts").performClick()
        composeRule.onNodeWithText("Powder Alerts").assertExists()
        composeRule.runOnIdle { pendingSlug = "alta" }
        waitForText("Likely 24h Snowfall")

        composeRule.onNodeWithContentDescription("Back").performClick()

        // The bottom bar is only on the tabs, not on the alerts screen.
        waitForText("Compare")
    }

    @Test
    fun aLinkWinsOverAForecastRestoredWithTheScreen() {
        pendingSlug = "alta"
        val viewModel = makeAltaViewModel()
        composeRule.setContent {
            CirqueApp(
                viewModel = viewModel,
                initialShowingForecast = true,
                initialForecastSlug = "snowbird",
                initialPointForecastJson = null,
                pendingDeepLinkSlug = pendingSlug,
                onDeepLinkConsumed = { pendingSlug = null },
            )
        }

        // Only Alta has a forecast here, so the restored Snowbird could never show this.
        waitForText("Likely 24h Snowfall")
        assertEquals("alta", viewModel.forecastState.value.selectedResortSlug)
        assertEquals("alta", viewModel.forecastState.value.forecast?.resortSlug)
        assertNull(pendingSlug)
    }

    @Test
    fun aLinkToAnUnknownResortShowsTheErrorAndNothingToShare() {
        pendingSlug = "no-such-resort"
        setApp(makeAltaViewModel())

        waitForText("Forecast unavailable")
        composeRule.onNodeWithText("Retry").assertExists()
        composeRule.onNodeWithContentDescription("Share forecast").assertDoesNotExist()

        composeRule.onNodeWithContentDescription("Back").performClick()
        waitForText("Compare")
    }

    @Test
    fun shareOpensTheSystemSheetWithTheForecastText() {
        pendingSlug = "alta"
        setApp(makeAltaViewModel())
        waitForText("Likely 24h Snowfall")

        composeRule.onNodeWithContentDescription("Share forecast").performClick()

        val chooser = generateSequence { shadowOf(application).nextStartedActivity }
            .first { it.action == Intent.ACTION_CHOOSER }
        @Suppress("DEPRECATION")
        val send = chooser.getParcelableExtra<Intent>(Intent.EXTRA_INTENT)!!
        assertEquals(Intent.ACTION_SEND, send.action)
        assertEquals("text/plain", send.type)
        val text = send.getStringExtra(Intent.EXTRA_TEXT)!!
        assertTrue(text, text.startsWith("Alta Ski Area forecast on Cirque: 24h 5–10\" at mid-mountain, made Dec 9, "))
        assertTrue(text, text.endsWith(" https://cirque.ski/forecast/alta"))
    }

    @Test
    fun forecastScreenHasNoShareButtonUnlessItIsGivenAnAction() {
        var shareCount = 0
        var onShare by mutableStateOf<(() -> Unit)?>(null)
        composeRule.setContent {
            CirqueTheme {
                ResortForecastScreen(
                    state = ForecastUiState(selectedResortSlug = "alta", isLoading = true),
                    isSaved = false,
                    unitSystem = UnitSystem.METRIC,
                    onBack = {},
                    onRefresh = {},
                    onSelectBand = {},
                    onToggleSave = null,
                    onShare = onShare,
                )
            }
        }

        composeRule.onNodeWithContentDescription("Share forecast").assertDoesNotExist()
        composeRule.runOnIdle { onShare = { shareCount++ } }
        composeRule.onNodeWithContentDescription("Share forecast").performClick()
        assertEquals(1, shareCount)
    }

    @Test
    fun anIntentIsReadOnceAndNotAgainFromRecents() {
        val link = "https://cirque.ski/forecast/alta"

        assertEquals("alta", view(link).deepLinkSlug())
        assertNull(view(link).addFlags(Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY).deepLinkSlug())
        assertNull(view("https://evil.test/forecast/alta").deepLinkSlug())
        assertNull(Intent(Intent.ACTION_MAIN).deepLinkSlug())
    }

    @Test
    fun theManifestOffersOnlyForecastLinks() {
        fun isOffered(link: String): Boolean = application.packageManager.queryIntentActivities(
            view(link).addCategory(Intent.CATEGORY_BROWSABLE).setPackage(application.packageName),
            0,
        ).any { it.activityInfo.name == MainActivity::class.java.name }

        assertTrue(isOffered("cirque://resort/alta"))
        assertTrue(isOffered("https://cirque.ski/forecast/alta"))
        assertTrue(isOffered("https://www.cirque.ski/forecast/alta"))
        assertFalse(isOffered("https://cirque.ski/map"))
        assertFalse(isOffered("https://api.cirque.ski/forecast/alta"))
        assertFalse(isOffered("cirque://forecast/alta"))
    }
}
