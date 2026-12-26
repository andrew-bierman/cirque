package com.biermancollective.cirque.e2e

import android.content.Context
import android.content.Intent
import android.os.SystemClock
import android.view.accessibility.AccessibilityNodeInfo
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.By
import androidx.test.uiautomator.BySelector
import androidx.test.uiautomator.Direction
import androidx.test.uiautomator.UiDevice
import androidx.test.uiautomator.UiObject2
import androidx.test.uiautomator.Until
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.json.JSONArray
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import java.net.InetAddress
import java.time.Instant
import java.time.temporal.ChronoUnit

/** What a skier does with the app as shipped, against a stub API on this device. */
@RunWith(AndroidJUnit4::class)
class SkierJourneyTest {
    private val device = UiDevice.getInstance(InstrumentationRegistry.getInstrumentation())
    private val context: Context = ApplicationProvider.getApplicationContext()
    private var server: MockWebServer? = null

    @Before
    fun setUp() {
        shell("pm clear $APP_PACKAGE")
        waitForOldTaskCleanup()
        server = startServer()
    }

    @After
    fun tearDown() {
        shell("am force-stop $APP_PACKAGE")
        server?.shutdown()
    }

    @Test
    fun searchOpenAForecastAndChangeUnits() {
        launchApp()

        find(By.clazz("android.widget.EditText")).text = "Alta"
        find(By.text("Search Results"))
        // The row, not the text typed into the search field.
        find(By.textStartsWith("Utah Wasatch, US")).click()

        find(By.textContains("Most likely: 7.2\""))
        find(By.textStartsWith("Made "))
        find(By.desc("Back")).click()

        find(By.text("Settings")).click()
        find(By.textStartsWith("Metric")).click()
        find(By.text("Mountains")).click()
        find(By.textStartsWith("Utah Wasatch, US")).click()
        find(By.textContains("Most likely: 18.2 cm"))
    }

    @Test
    fun relaunchOfflineShowsTheSavedForecastWithItsAge() {
        launchApp()
        openAltaFromTheMap()
        find(By.textStartsWith("Made "))

        shell("am force-stop $APP_PACKAGE")
        server?.shutdown()
        server = null
        waitForOldTaskCleanup()
        launchApp()

        find(By.textStartsWith("Offline"))
        openAltaFromTheMap()
        val banner = find(By.textStartsWith("Offline, showing a saved forecast. Made "))
        assertTrue("The banner should give an age: ${banner.text}", banner.text.contains(" ago)"))
        find(By.text("Retry"))
    }

    @Test
    fun trackRecordReadsAsSentences() {
        launchApp()
        openAltaFromTheMap()

        scrollTo(By.text("3 of 4 snow days landed in the forecast range."))
        val day = scrollTo(By.descStartsWith("Fri, Jan 8. Forecast "))
        assertTrue(
            "The day should read as a sentence: ${day.contentDescription}",
            day.contentDescription.endsWith("Measured 13.0\", in the forecast range."),
        )
    }

    @Test
    fun aMountainWithoutAForecastSaysSoOnTheMap() {
        launchApp()
        openUtahOnTheMap()
        val pin = find(By.descStartsWith("Snowbird, "))
        assertEquals("Snowbird, no current forecast", pin.contentDescription)
        assertTrue("Alta is selected first", find(By.descStartsWith("Alta Ski Area, ")).isChecked)
        assertFalse("Only one pin is selected", pin.isChecked)

        selectPin("Snowbird, ")
        // The card under the map.
        find(By.text("Snowbird"))
        find(By.text("No current forecast"))
        assertTrue("Snowbird is selected now", find(By.descStartsWith("Snowbird, ")).isChecked)
    }

    /** Moves to Snowbird and back to Alta by the names TalkBack reads, then opens Alta. */
    private fun openAltaFromTheMap() {
        openUtahOnTheMap()
        selectPin("Snowbird, ")
        find(By.text("Snowbird"))
        selectPin("Alta Ski Area, ")
        find(By.text("Alta Ski Area"))
        find(By.text("Forecast")).click()
        find(By.text("Likely 24h Snowfall"))
    }

    private fun openUtahOnTheMap() {
        find(By.text("Map")).click()
        find(By.desc("Show resorts as a list"))
        val region = By.text("Utah Wasatch")
        for (swipe in 1..40) {
            if (device.hasObject(inApp(region))) break
            // The row of regions is the first thing on the screen that scrolls.
            find(By.scrollable(true)).scroll(Direction.RIGHT, 0.7f)
        }
        find(region).click()
    }

    /** What TalkBack does on a double tap. A tap by position could land on a neighbouring pin. */
    private fun selectPin(namePrefix: String) {
        find(By.descStartsWith(namePrefix))
        fun search(node: AccessibilityNodeInfo?): AccessibilityNodeInfo? = when {
            node == null -> null
            node.contentDescription?.startsWith(namePrefix) == true -> node
            else -> (0 until node.childCount).firstNotNullOfOrNull { search(node.getChild(it)) }
        }
        val root = InstrumentationRegistry.getInstrumentation().uiAutomation.rootInActiveWindow
        val pin = requireNotNull(search(root)) { "No pin named $namePrefix" }
        assertTrue("$namePrefix cannot be selected", pin.performAction(AccessibilityNodeInfo.ACTION_CLICK))
    }

    private fun launchApp() {
        val intent = requireNotNull(context.packageManager.getLaunchIntentForPackage(APP_PACKAGE)) {
            "$APP_PACKAGE is not installed"
        }
        context.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK))
        assertNotNull("The app did not start", waitFor(By.pkg(APP_PACKAGE).depth(0)))
    }

    /**
     * Android kills every process of an app one second after removing its old task, which would
     * include an app launched in between. Nothing reports when that has passed.
     */
    private fun waitForOldTaskCleanup() = Thread.sleep(TASK_CLEANUP_MS)

    private fun waitFor(selector: BySelector): UiObject2? {
        val deadline = SystemClock.uptimeMillis() + TIMEOUT_MS
        do {
            closeDialogOfAnotherApp()
            device.wait(Until.findObject(selector), POLL_MS)?.let { return it }
        } while (SystemClock.uptimeMillis() < deadline)
        return null
    }

    /** A slow emulator's home screen can stop responding, and the system dialog then covers the app. */
    private fun closeDialogOfAnotherApp() {
        val close = device.findObject(By.res("android", "aerr_close")) ?: return
        val title = device.findObject(By.res("android", "alertTitle"))?.text ?: return
        if (title.contains(APP_NAME)) fail("System dialog about the app: $title")
        close.click()
    }

    /** A copy, because a selector takes its package only once and these are searched for repeatedly. */
    private fun inApp(selector: BySelector): BySelector = By.copy(selector).pkg(APP_PACKAGE)

    private fun find(selector: BySelector): UiObject2 =
        requireNotNull(waitFor(inApp(selector))) {
            "Not on screen: $selector"
        }

    private fun scrollTo(selector: BySelector): UiObject2 {
        repeat(25) {
            device.findObject(inApp(selector))?.let { return it }
            find(By.scrollable(true)).scroll(Direction.DOWN, 0.6f)
            device.waitForIdle()
        }
        return find(selector)
    }

    private fun shell(command: String) {
        device.executeShellCommand(command)
    }

    private fun fixture(name: String): String =
        InstrumentationRegistry.getInstrumentation().context.assets.open(name)
            .bufferedReader().use { it.readText() }

    private fun startServer(): MockWebServer {
        val now = Instant.now().truncatedTo(ChronoUnit.SECONDS).toString()
        val resorts = JSONArray(fixture("resorts.json"))
        val alta = JSONObject(fixture("forecast-alta.json")).apply {
            getJSONObject("provenance").put("generatedAt", now)
        }
        val leaders = JSONObject(fixture("dashboard.json")).apply {
            getJSONArray("leaders").getJSONObject(0).put("generatedAt", now)
            put("unavailableSlugs", JSONArray(listOf("snowbird")))
        }
        val search = JSONObject().put(
            "results",
            JSONArray().put(
                JSONObject()
                    .put("slug", "alta").put("name", "Alta Ski Area").put("region", "Utah Wasatch")
                    .put("country", "US").put("latitude", 40.5885).put("longitude", -111.638)
                    .put("elevationM", 3216).put("timezone", "America/Denver").put("isCurated", true),
            ),
        )
        val routes = mapOf(
            "/v1/resorts" to resorts.toString(),
            "/v1/resorts/search" to search.toString(),
            "/v1/dashboard" to leaders.toString(),
            "/v1/compare" to leaders.getJSONArray("leaders").toString(),
            "/v1/accuracy" to fixture("accuracy-scorecard.json"),
            "/v1/accuracy/live-summary" to fixture("live-verification-summary.json"),
            "/v1/resorts/alta/forecast" to alta.toString(),
            "/v1/resorts/alta/track-record" to fixture("track-record-alta.json"),
        )
        return MockWebServer().apply {
            dispatcher = object : Dispatcher() {
                override fun dispatch(request: RecordedRequest): MockResponse {
                    val body = routes[request.requestUrl?.encodedPath]
                        ?: return MockResponse().setResponseCode(404).setBody("{}")
                    return MockResponse().setHeader("Content-Type", "application/json").setBody(body)
                }
            }
            start(InetAddress.getByName("127.0.0.1"), PORT)
        }
    }

    private companion object {
        const val APP_PACKAGE = "com.biermancollective.cirque"
        const val APP_NAME = "Cirque"

        /** The port in `API_BASE_URL` of the app's e2e build type. */
        const val PORT = 8099
        const val TIMEOUT_MS = 20_000L
        const val POLL_MS = 1_000L
        const val TASK_CLEANUP_MS = 2_000L
    }
}
