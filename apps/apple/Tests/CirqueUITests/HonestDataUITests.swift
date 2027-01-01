import XCTest

/// Runs the app against a loopback API to check what it says about old, sample and missing data.
@MainActor
final class HonestDataUITests: XCTestCase {
    private var server: StubAPIServer?
    private var app: XCUIApplication?

    override func setUp() async throws {
        continueAfterFailure = false
        server = try StubAPIServer()
    }

    override func tearDown() async throws {
        app?.terminate()
        app = nil
        server?.stop()
        server = nil
    }

    // MARK: - Forecast age

    func testFirstLaunchOfflineSaysSampleData() throws {
        let app = launch(screen: "forecast", apiURL: "http://127.0.0.1:1")
        let status = text("forecast-status", in: app)
        XCTAssertTrue(status.waitForExistence(timeout: 20), "The bundled sample needs a banner")
        XCTAssertTrue(status.label.contains("Sample data"), "The banner says \"\(status.label)\"")
        XCTAssertFalse(text("forecast-made-at", in: app).exists, "A sample was never made for a real day")
        attachScreenshot("offline-sample")
    }

    func testSampleIsLabeledBeforeAnyAnswerArrives() throws {
        let server = try XCTUnwrap(server)
        server.set("/v1/resorts/alta/forecast", .stall)
        let app = launch(screen: "forecast", apiURL: server.baseURL.absoluteString)
        let status = text("forecast-status", in: app)
        XCTAssertTrue(status.waitForExistence(timeout: 10), "The sample must be labeled while the app loads")
        XCTAssertTrue(status.label.contains("Sample data"), "The banner says \"\(status.label)\"")
    }

    func testCurrentForecastSaysWhenItWasMade() throws {
        let app = launch(screen: "forecast", apiURL: try XCTUnwrap(server).baseURL.absoluteString)
        let madeAt = text("forecast-made-at", in: app)
        XCTAssertTrue(madeAt.waitForExistence(timeout: 20), "A live forecast should say when it was made")
        XCTAssertTrue(madeAt.label.hasPrefix("Made "), "The line says \"\(madeAt.label)\"")
        XCTAssertTrue(madeAt.label.contains("ago)"), "The line says \"\(madeAt.label)\"")
        XCTAssertFalse(text("forecast-status", in: app).exists, "A current forecast needs no warning")
    }

    func testOldForecastShowsItsAge() throws {
        let server = try XCTUnwrap(server)
        try server.setForecast(
            slug: "alta", name: "Alta Ski Area", bestWindow: "Old window", madeHoursAgo: 5.5, cacheStatus: "stale"
        )
        let app = launch(screen: "forecast", apiURL: server.baseURL.absoluteString)
        XCTAssertTrue(
            waitForLabel(of: text("forecast-status", in: app), toContain: "Weather models could not be reached. Made "),
            "An old forecast should say why it is old"
        )
        XCTAssertTrue(text("forecast-status", in: app).label.contains("(5 h ago)"))
        XCTAssertTrue(app.buttons["Retry loading the forecast"].waitForExistence(timeout: 10))
        attachScreenshot("old-forecast")
    }

    // MARK: - Alerts

    func testAlertStatesReadDifferently() throws {
        let cases = [
            ("current", "No active weather alerts."),
            ("unavailable", "Weather alerts could not be checked."),
            ("not_covered", "No official alert service covers this mountain.")
        ]
        let server = try XCTUnwrap(server)
        for (status, message) in cases {
            let updatedAt = Date().formatted(.iso8601)
            let body = """
            {"resortSlug":"alta","resortName":"Alta Ski Area","alerts":[],"updatedAt":"\(updatedAt)","status":"\(status)"}
            """
            server.set("/v1/resorts/alta/alerts", .json(Data(body.utf8)))
            let app = launch(screen: "forecast", apiURL: server.baseURL.absoluteString)
            XCTAssertTrue(
                waitForLabel(of: text("alerts-status", in: app), toContain: message),
                "Alerts that are \(status) should say \"\(message)\""
            )
            app.terminate()
        }
    }

    func testAlertBannerStaysReadableAtLargeTextSizes() throws {
        let server = try XCTUnwrap(server)
        let now = Date()
        let alert = { (id: String, event: String) in
            """
            {"id":"\(id)","event":"\(event)","severity":"extreme","headline":"Heavy snow","description":"",\
            "startsAt":"\(now.formatted(.iso8601))","expiresAt":"\(now.addingTimeInterval(86400).formatted(.iso8601))",\
            "source":"NWS"}
            """
        }
        let body = """
        {"resortSlug":"alta","resortName":"Alta Ski Area","status":"current","updatedAt":"\(now.formatted(.iso8601))",\
        "alerts":[\(alert("a", "Blizzard Warning")),\(alert("b", "Wind Advisory"))]}
        """
        server.set("/v1/resorts/alta/alerts", .json(Data(body.utf8)))
        let app = launch(
            screen: "forecast", apiURL: server.baseURL.absoluteString,
            extraArguments: ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXL"]
        )
        let banner = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Blizzard Warning")).firstMatch
        XCTAssertTrue(banner.waitForExistence(timeout: 20))
        attachScreenshot("alert-banner-large-text")
        // Squeezed into a narrow column, the event and severity wrapped a few letters at a time and
        // the banner grew to most of a screen.
        XCTAssertLessThan(banner.frame.height, app.windows.firstMatch.frame.height * 0.5, "\(banner.frame)")

        let chips = app.descendants(matching: .any).matching(identifier: "snow-uncertainty").firstMatch
        for _ in 0 ..< 10 where !chips.exists { app.swipeUp() }
        XCTAssertTrue(chips.exists)
        attachScreenshot("uncertainty-large-text")
        XCTAssertLessThan(chips.frame.height, app.windows.firstMatch.frame.height * 0.4, "\(chips.frame)")
    }

    // MARK: - Switching mountains

    func testSwitchingMountainsNeverMixesTheirData() throws {
        let server = try XCTUnwrap(server)
        try server.setRankedResorts(["alta", "snowbird"])
        try server.setForecast(slug: "alta", name: "Alta Ski Area", bestWindow: "Alta window")
        try server.setForecast(slug: "snowbird", name: "Snowbird", bestWindow: "Snowbird window", delay: 6)
        let app = launch(screen: "forecast", apiURL: server.baseURL.absoluteString)
        XCTAssertTrue(bestWindow("Alta window", in: app).waitForExistence(timeout: 20))

        selectCirqueSection("Compare", in: app)
        let row = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Snowbird")).firstMatch
        for _ in 0 ..< 6 where !(row.exists && row.isHittable) { app.swipeUp(velocity: .slow) }
        XCTAssertTrue(row.waitForExistence(timeout: 5), "Compare should list Snowbird")
        row.tap()

        XCTAssertTrue(app.navigationBars["Snowbird"].waitForExistence(timeout: 5))
        XCTAssertFalse(
            bestWindow("Snowbird window", in: app).exists,
            "This test needs Snowbird's forecast to be still on its way here"
        )
        XCTAssertFalse(bestWindow("Alta window", in: app).exists, "Alta's forecast is under Snowbird's name")

        XCTAssertTrue(bestWindow("Snowbird window", in: app).waitForExistence(timeout: 20))
        XCTAssertFalse(bestWindow("Alta window", in: app).exists)
    }

    // MARK: - Track record

    func testTrackRecordShowsItsSentenceAndEachDay() throws {
        let app = launch(screen: "forecast", apiURL: try XCTUnwrap(server).baseURL.absoluteString)
        let headline = text("track-record-headline", in: app)
        scrollTo(headline, in: app)
        XCTAssertEqual(headline.label, "3 of 4 snow days landed in the forecast range.")
        attachScreenshot("track-record")

        let days = app.buttons["Day by Day"].firstMatch
        scrollTo(days, in: app)
        days.tap()
        let day = app.staticTexts.matching(
            NSPredicate(format: "label CONTAINS %@ AND label CONTAINS %@", "Jan 8", "Measured")
        ).firstMatch
        scrollTo(day, in: app)
        XCTAssertTrue(day.label.contains("in the forecast range"), "The day says \"\(day.label)\"")
    }

    func testTrackRecordFailureOffersRetry() throws {
        let server = try XCTUnwrap(server)
        server.set("/v1/resorts/alta/track-record", .fail("500 Internal Server Error"))
        let app = launch(screen: "forecast", apiURL: server.baseURL.absoluteString)
        let retry = app.buttons["Retry loading past forecasts"].firstMatch
        scrollTo(retry, in: app)

        try server.setTrackRecord()
        retry.tap()
        XCTAssertTrue(text("track-record-headline", in: app).waitForExistence(timeout: 10))
    }

    // MARK: - Map

    func testTapNearAPinsEdgeSelectsIt() throws {
        let server = try XCTUnwrap(server)
        // Alta and a neighbour far enough away to stand clear of it.
        try server.setRankedResorts(["alta", "brighton"])
        let app = launch(screen: "map", apiURL: server.baseURL.absoluteString)
        let pins = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@", "map-pin-"))
        XCTAssertTrue(app.buttons["map-pin-brighton"].waitForExistence(timeout: 20), "The map should show Brighton")

        // Alta is selected already, so opening it would prove nothing. Neighbours can cover a pin, so
        // take one whose whole target is clear of every other pin and of the bars.
        let frames = pins.allElementsBoundByIndex.map { ($0, $0.frame) }.filter { !$0.1.isEmpty }
        let visible = app.windows.firstMatch.frame.insetBy(dx: 8, dy: 150)
        let candidate = frames.first { pin, frame in
            pin.identifier != "map-pin-alta" && visible.contains(frame)
                && !frames.contains { $0.0.identifier != pin.identifier && $0.1.intersects(frame) }
        }
        let (pin, frame) = try XCTUnwrap(candidate, "No pin stands clear of the others: \(frames.map(\.1))")
        XCTAssertGreaterThanOrEqual(frame.width, 44)
        XCTAssertGreaterThanOrEqual(frame.height, 44)
        let resortName = try XCTUnwrap(pin.label.components(separatedBy: ", ").first)
        attachScreenshot("map-pins")

        // Above the badge, where only the enlarged target can answer.
        pin.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0)).withOffset(CGVector(dx: 0, dy: 4)).tap()
        XCTAssertTrue(
            app.navigationBars[resortName].waitForExistence(timeout: 10),
            "A tap at the edge of \(resortName)'s pin should open its forecast"
        )
    }

    // MARK: - Helpers

    private func launch(screen: String, apiURL: String, extraArguments: [String] = []) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchEnvironment["CIRQUE_API_URL"] = apiURL
        // A cache of its own per launch, so no earlier forecast is shown as a saved one.
        app.launchEnvironment["CIRQUE_OFFLINE_CACHE_NAME"] = "ui-test-\(UUID().uuidString)"
        app.launchArguments += [
            "-CirqueScreenshotScreen", screen,
            "-cirque.selectedResortSlug", "alta",
            "-cirque.selectedBand", "mid",
            "-cirque.unitSystem", "imperial",
            "-cirque.favoriteSlugs", "()",
            "-cirque.alertRules", "reset"
        ] + extraArguments
        self.app = app
        app.launch()
        return app
    }

    private func text(_ identifier: String, in app: XCUIApplication) -> XCUIElement {
        app.staticTexts.matching(identifier: identifier).firstMatch
    }

    private func bestWindow(_ window: String, in app: XCUIApplication) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", window)).firstMatch
    }

    private func waitForLabel(of element: XCUIElement, toContain text: String) -> Bool {
        let expectation = XCTNSPredicateExpectation(
            predicate: NSPredicate(format: "exists == true AND label CONTAINS %@", text), object: element
        )
        return XCTWaiter().wait(for: [expectation], timeout: 20) == .completed
    }

    private func scrollTo(_ element: XCUIElement, in app: XCUIApplication) {
        _ = element.waitForExistence(timeout: 10)
        for _ in 0 ..< 20 where !(element.exists && element.isHittable) {
            app.swipeUp()
        }
        XCTAssertTrue(element.exists && element.isHittable, "Could not scroll to \(element)")
    }

    private func attachScreenshot(_ name: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }
}
