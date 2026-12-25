import XCTest

/// Follows Alta's storm end to end against a local API serving a fresh forecast.
///
/// An activity belongs to the system and outlives the app, so every test that starts one ends
/// it in teardown and relaunches to check that it is gone.
@MainActor
final class StormActivityUITests: XCTestCase {
    private enum ButtonLabel {
        static let follow = "Follow Storm"
        static let stop = "Stop Following Storm"
    }

    private var server: StubAPIServer?
    private var app: XCUIApplication?
    private var mayHaveActivity = false

    override func setUp() async throws {
        continueAfterFailure = false
        server = try StubAPIServer()
    }

    override func tearDown() async throws {
        // One failed clean-up step must not skip the rest.
        continueAfterFailure = true
        if mayHaveActivity, let app {
            endRunningActivity(in: app)
        }
        app?.terminate()
        app = nil
        server?.stop()
        server = nil
    }

    // MARK: - Tests

    func testBundledPreviewCannotBeFollowed() throws {
        let app = launchForecast(apiURL: "http://127.0.0.1:1")

        // The banner appears once loading has settled, so the button is in its final state.
        let banner = app.staticTexts.matching(
            NSPredicate(format: "label BEGINSWITH %@", "Offline")
        ).firstMatch
        XCTAssertTrue(
            banner.waitForExistence(timeout: 20),
            "Forecast should say it is offline when the API is unreachable"
        )
        XCTAssertTrue(
            banner.label.contains("Bundled preview"),
            "This test needs an empty forecast cache, but the app shows \"\(banner.label)\". "
                + "The app must honour CIRQUE_OFFLINE_CACHE_NAME, or be uninstalled first."
        )

        let button = followButton(in: app)
        assertButtonExists(button)
        XCTAssertEqual(button.label, ButtonLabel.follow, "Nothing should be followed yet")
        XCTAssertFalse(button.isEnabled, "The bundled preview is not a live forecast and must not be followable")
    }

    func testFollowAndStopFollowing() throws {
        let app = try launchWithLiveForecast()

        follow(in: app)
        stopFollowing(in: app)
        XCTAssertTrue(
            followButton(in: app, label: ButtonLabel.follow, enabled: true).waitForExistence(timeout: 5),
            "The storm should be followable again after stopping"
        )
    }

    func testFollowingSurvivesRelaunch() throws {
        let app = try launchWithLiveForecast()
        follow(in: app)
        attachSystemScreenshots(of: app)

        relaunch(app)

        // Only the system still knows about the activity now, so this also shows it really exists.
        XCTAssertTrue(
            followButton(in: app, label: ButtonLabel.stop, enabled: true).waitForExistence(timeout: 20),
            "A relaunched app should adopt the running activity and offer \"\(ButtonLabel.stop)\""
        )
        stopFollowing(in: app)
    }

    // MARK: - Launching

    private func launchForecast(apiURL: String) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchEnvironment["CIRQUE_API_URL"] = apiURL
        // A cache of its own per test: a forecast cached by an earlier test counts as live.
        app.launchEnvironment["CIRQUE_OFFLINE_CACHE_NAME"] = "ui-test-\(UUID().uuidString)"
        // Launch arguments sit above the app's saved defaults; see CirqueUITests.launchApp().
        app.launchArguments += [
            "-CirqueScreenshotScreen", "forecast",
            "-cirque.selectedResortSlug", "alta",
            "-cirque.selectedBand", "mid",
            "-cirque.unitSystem", "imperial",
            "-cirque.favoriteSlugs", "()",
            "-cirque.alertRules", "reset"
        ]
        self.app = app
        app.launch()
        XCTAssertTrue(
            app.navigationBars["Alta Ski Area"].waitForExistence(timeout: 20),
            "The app should launch on Alta's forecast"
        )
        return app
    }

    /// Launches against the stub with nothing followed and the button ready to tap.
    private func launchWithLiveForecast() throws -> XCUIApplication {
        let server = try XCTUnwrap(server)
        let app = launchForecast(apiURL: server.baseURL.absoluteString)

        // An interrupted earlier run can leave its activity behind.
        let button = followButton(in: app)
        assertButtonExists(button)
        if button.label == ButtonLabel.stop {
            endRunningActivity(in: app)
        }

        let ready = followButton(in: app, label: ButtonLabel.follow, enabled: true)
            .waitForExistence(timeout: 20)
        let requests = server.receivedRequests
        XCTAssertTrue(
            ready,
            requests.isEmpty
                ? "The app never reached the stub API; App Transport Security may be blocking http://127.0.0.1"
                : "\"\(ButtonLabel.follow)\" should be enabled once the live forecast loads. Stub received: \(requests)"
        )
        return app
    }

    private func relaunch(_ app: XCUIApplication) {
        app.terminate()
        XCTAssertTrue(app.wait(for: .notRunning, timeout: 10), "The app should terminate")
        app.launch()
    }

    // MARK: - Following

    /// The app shows this button only after it has looked for a running activity, so its first
    /// label is already the right one.
    private func followButton(in app: XCUIApplication) -> XCUIElement {
        app.buttons.matching(identifier: "follow-storm-button").firstMatch
    }

    private func followButton(in app: XCUIApplication, label: String, enabled: Bool) -> XCUIElement {
        app.buttons.matching(
            NSPredicate(
                format: "identifier == %@ AND label == %@ AND enabled == %@",
                "follow-storm-button", label, NSNumber(value: enabled)
            )
        ).firstMatch
    }

    private func assertButtonExists(_ button: XCUIElement) {
        XCTAssertTrue(
            button.waitForExistence(timeout: 20),
            "Forecast should offer the follow button; it is hidden when Live Activities are off for Cirque"
        )
    }

    private func follow(in app: XCUIApplication) {
        mayHaveActivity = true
        followButton(in: app).tap()

        let stop = followButton(in: app, label: ButtonLabel.stop, enabled: true)
        if !stop.waitForExistence(timeout: 5) {
            allowSystemPromptIfShown()
        }
        let started = stop.waitForExistence(timeout: 10)
        let alert = app.alerts.firstMatch
        let reason = !started && alert.exists
            ? " The app shows: " + alert.staticTexts.allElementsBoundByIndex.map(\.label).joined(separator: " ")
            : ""
        XCTAssertTrue(started, "Following should change the button to \"\(ButtonLabel.stop)\".\(reason)")
    }

    /// The system draws the activity outside the app, so its layouts are kept as screenshots for
    /// review rather than asserted.
    private func attachSystemScreenshots(of app: XCUIApplication) {
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        XCUIDevice.shared.press(.home)
        // The island appears only once the app has left the screen; suspension comes just after.
        _ = app.wait(for: .runningBackgroundSuspended, timeout: 5)
        attachScreenshot(named: "storm-activity-dynamic-island")

        // Notification Center shows activities with their Lock Screen layout.
        springboard.coordinate(withNormalizedOffset: CGVector(dx: 0.2, dy: 0))
            .press(forDuration: 0.1, thenDragTo: springboard.coordinate(withNormalizedOffset: CGVector(dx: 0.2, dy: 0.8)))
        attachScreenshot(named: "storm-activity-lock-screen")
    }

    private func attachScreenshot(named name: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    private func stopFollowing(in app: XCUIApplication) {
        followButton(in: app).tap()
        XCTAssertTrue(
            followButton(in: app, label: ButtonLabel.follow, enabled: true).waitForExistence(timeout: 20),
            "Stopping should change the button back to \"\(ButtonLabel.follow)\""
        )
    }

    /// iOS normally asks about Live Activities on the Lock Screen, which does not block the app.
    /// This covers a version that asks with an alert over the app instead.
    private func allowSystemPromptIfShown() {
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        let allow = springboard.alerts.buttons["Allow"].firstMatch
        if allow.exists {
            allow.tap()
        }
    }

    /// Ends the activity and relaunches to confirm the system no longer has one. Ending is
    /// asynchronous and the relaunch can cut it short, so it gets a few attempts.
    private func endRunningActivity(in app: XCUIApplication) {
        for _ in 0..<3 {
            relaunch(app)
            let button = followButton(in: app)
            assertButtonExists(button)
            guard button.exists else { return }
            if button.label == ButtonLabel.follow {
                mayHaveActivity = false
                return
            }
            button.tap()
            _ = followButton(in: app, label: ButtonLabel.follow, enabled: true).waitForExistence(timeout: 20)
        }
        XCTFail("The storm Live Activity is still running after repeated attempts to end it")
    }
}
