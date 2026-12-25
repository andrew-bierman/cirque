import XCTest

/// Drives the tvOS app with the Siri Remote against a local stub API, or a closed port for the
/// offline case, so no assertion depends on live weather.
@MainActor
final class CirqueTVUITests: XCTestCase {
    /// The stub serves one leader. The app's bundled sample ranks a dozen, so a dashboard without
    /// Snowbird as a leader came from the API.
    private enum Slug {
        static let stubLeader = "alta"
        static let bundledOnlyLeader = "snowbird"
    }

    /// Alta's band elevations in forecast-alta.json, as shown in imperial units.
    private enum Elevation {
        static let base = "8,530 ft"
        static let mid = "9,662 ft"
        static let summit = "11,070 ft"
    }

    private var remote: XCUIRemote { .shared }
    private var server: StubAPIServer?
    private var app: XCUIApplication?

    override func setUp() async throws {
        continueAfterFailure = false
    }

    override func tearDown() async throws {
        app?.terminate()
        app = nil
        server?.stop()
        server = nil
    }

    // MARK: - Tests

    func testDashboardLoadsLeadersFromAPI() throws {
        let app = try launchWithStub()

        XCTAssertTrue(leader(Slug.stubLeader, in: app).exists, "The API's leader should be listed")
        XCTAssertFalse(
            leader(Slug.bundledOnlyLeader, in: app).exists,
            "Bundled sample leaders should not be mixed with the API's"
        )
        XCTAssertTrue(
            status(beginningWith: "Updated", in: app).waitForExistence(timeout: 10),
            "Live data should be described by its age. \(statusDescription(in: app))"
        )
    }

    func testSelectingLeaderOpensDetailAndMenuReturns() throws {
        let app = try launchWithStub()

        openDetail(from: leader(Slug.stubLeader, in: app), in: app)
        XCTAssertTrue(
            element("tv-daily-outlook", in: app).waitForExistence(timeout: 10),
            "Alta's detail screen should show its daily outlook"
        )
        XCTAssertTrue(
            element(labelBeginningWith: "7.1\" of cold-smoke Utah powder", in: app).exists,
            "The detail screen should show Alta's briefing in the chosen units"
        )

        returnToDashboard(in: app)
        XCTAssertTrue(
            leader(Slug.stubLeader, in: app).waitForExistence(timeout: 5),
            "Menu should return to the dashboard with its leaders"
        )
    }

    func testTogglingFavoriteUpdatesDashboard() throws {
        let app = try launchWithStub()
        let favorite = app.buttons["tv-favorite-\(Slug.stubLeader)"]
        XCTAssertFalse(favorite.exists, "Launch arguments start every run without favorites")

        openDetail(from: leader(Slug.stubLeader, in: app), in: app)
        toggleFavorite(expecting: "Remove from Favorites", in: app)
        returnToDashboard(in: app)
        XCTAssertTrue(favorite.waitForExistence(timeout: 5), "A new favorite should appear on the dashboard")

        openDetail(from: favorite, searching: .up, in: app)
        toggleFavorite(expecting: "Add to Favorites", in: app)
        returnToDashboard(in: app)
        XCTAssertTrue(favorite.waitForNonExistence(timeout: 5), "A removed favorite should leave the dashboard")
    }

    func testOfflineDashboardAndDetailKeepShowingContent() {
        let app = launch(apiURL: "http://127.0.0.1:1")

        // The app also says "Bundled preview" while loading; "Offline" comes only once that settles.
        XCTAssertTrue(
            status(beginningWith: "Offline · Bundled preview", in: app).waitForExistence(timeout: 30),
            "The dashboard should say its data is an offline preview. \(statusDescription(in: app))"
        )
        let card = leader(Slug.stubLeader, in: app)
        XCTAssertTrue(card.exists, "Leaders should still be listed while offline")

        openDetail(from: card, in: app)
        XCTAssertTrue(
            status(beginningWith: "Offline · Bundled preview", in: app).waitForExistence(timeout: 30),
            "The detail screen should say its forecast is an offline preview. \(statusDescription(in: app))"
        )
        XCTAssertTrue(
            element("tv-daily-outlook", in: app).exists,
            "The bundled forecast should still be shown while offline"
        )
    }

    func testChangingElevationBandUpdatesForecast() throws {
        let app = try launchWithStub()
        openDetail(from: leader(Slug.stubLeader, in: app), in: app)
        XCTAssertTrue(
            elevationMetric(Elevation.summit, in: app).waitForExistence(timeout: 10),
            "The detail screen should open on the summit band"
        )

        moveFocus(to: element("tv-band-picker", in: app), searching: .down, in: app)
        chooseBand(showing: Elevation.base, pressing: .left, in: app)
        chooseBand(showing: Elevation.mid, pressing: .right, in: app)
    }

    // MARK: - Launching

    private func launch(apiURL: String) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchEnvironment["CIRQUE_API_URL"] = apiURL
        // A cache of its own per test, so an earlier test's responses cannot stand in for these.
        app.launchEnvironment["CIRQUE_OFFLINE_CACHE_NAME"] = "ui-test-\(UUID().uuidString)"
        // Launch arguments sit above saved defaults, so whatever an earlier test saved is ignored.
        // The store reads them once at launch and then works from memory, so changes made during a
        // test still show; they just would not survive a relaunch with the same arguments.
        app.launchArguments += [
            "-AppleLanguages", "(en)",
            "-AppleLocale", "en_US",
            "-cirque.selectedResortSlug", "alta",
            "-cirque.selectedBand", "mid",
            "-cirque.unitSystem", "imperial",
            "-cirque.favoriteSlugs", "()",
            "-cirque.alertRules", "reset"
        ]
        self.app = app
        app.launch()
        XCTAssertTrue(
            app.buttons["tv-refresh"].waitForExistence(timeout: 30),
            "The dashboard should appear on launch"
        )
        return app
    }

    /// Launches against the stub and waits until its dashboard has replaced the bundled one.
    private func launchWithStub() throws -> XCUIApplication {
        let server = try StubAPIServer()
        self.server = server
        let app = launch(apiURL: server.baseURL.absoluteString)

        // The bundled summary counts 32 resorts, the stub's 42.
        let stubSummary = app.descendants(matching: .any).matching(
            NSPredicate(format: "label CONTAINS %@", "42 tracked resorts")
        ).firstMatch
        let loaded = stubSummary.waitForExistence(timeout: 30)
        let requests = server.receivedRequests
        XCTAssertTrue(
            loaded,
            requests.isEmpty
                ? "The app never reached the stub API; App Transport Security may be blocking http://127.0.0.1"
                : "The dashboard should show the stub's summary. \(statusDescription(in: app)) Stub received: \(requests)"
        )
        return app
    }

    // MARK: - Screens

    private func openDetail(
        from card: XCUIElement,
        searching direction: XCUIRemote.Button = .down,
        in app: XCUIApplication,
        file: StaticString = #filePath,
        line: UInt = #line
    ) {
        moveFocus(to: card, searching: direction, in: app, file: file, line: line)
        remote.press(.select)
        XCTAssertTrue(
            app.buttons["tv-favorite-toggle"].waitForExistence(timeout: 10),
            "Selecting a resort card should open its detail screen",
            file: file, line: line
        )
    }

    private func returnToDashboard(
        in app: XCUIApplication,
        file: StaticString = #filePath,
        line: UInt = #line
    ) {
        remote.press(.menu)
        XCTAssertTrue(
            app.buttons["tv-favorite-toggle"].waitForNonExistence(timeout: 5),
            "Menu should close the detail screen",
            file: file, line: line
        )
        XCTAssertEqual(app.state, .runningForeground, "Menu should stay in the app", file: file, line: line)
    }

    private func toggleFavorite(
        expecting label: String,
        in app: XCUIApplication,
        file: StaticString = #filePath,
        line: UInt = #line
    ) {
        moveFocus(to: app.buttons["tv-favorite-toggle"], searching: .up, in: app, file: file, line: line)
        remote.press(.select)
        let updated = app.buttons.matching(
            NSPredicate(format: "identifier == %@ AND label == %@", "tv-favorite-toggle", label)
        ).firstMatch
        XCTAssertTrue(
            updated.waitForExistence(timeout: 5),
            "The favorite button should change to \"\(label)\"",
            file: file, line: line
        )
    }

    /// With the band picker focused, presses toward a band until its elevation is on screen.
    private func chooseBand(
        showing elevation: String,
        pressing direction: XCUIRemote.Button,
        in app: XCUIApplication,
        file: StaticString = #filePath,
        line: UInt = #line
    ) {
        let metric = elevationMetric(elevation, in: app)
        // Three bands, so two moves reach either end.
        for _ in 0..<2 where !metric.exists {
            remote.press(direction)
            // A tvOS segmented control normally selects on focus; Select covers one that does not.
            if !metric.waitForExistence(timeout: 2) {
                remote.press(.select)
                _ = metric.waitForExistence(timeout: 1)
            }
        }
        XCTAssertTrue(
            metric.exists,
            "Changing the band should show an elevation of \(elevation). Focus is on \(focusDescription(in: app))",
            file: file, line: line
        )
    }

    // MARK: - Elements

    private func element(_ identifier: String, in app: XCUIApplication) -> XCUIElement {
        app.descendants(matching: .any).matching(identifier: identifier).firstMatch
    }

    private func element(labelBeginningWith text: String, in app: XCUIApplication) -> XCUIElement {
        app.descendants(matching: .any).matching(
            NSPredicate(format: "label BEGINSWITH %@", text)
        ).firstMatch
    }

    private func leader(_ slug: String, in app: XCUIApplication) -> XCUIElement {
        app.buttons["tv-leader-\(slug)"]
    }

    private func status(beginningWith text: String, in app: XCUIApplication) -> XCUIElement {
        app.descendants(matching: .any).matching(
            NSPredicate(format: "identifier == %@ AND label BEGINSWITH %@", "tv-status", text)
        ).firstMatch
    }

    private func elevationMetric(_ elevation: String, in app: XCUIApplication) -> XCUIElement {
        app.descendants(matching: .any).matching(
            NSPredicate(format: "label == %@ AND value == %@", "Elevation", elevation)
        ).firstMatch
    }

    private func statusDescription(in app: XCUIApplication) -> String {
        let status = element("tv-status", in: app)
        return status.exists ? "Status is \"\(status.label)\"." : "No status is shown."
    }

    // MARK: - Focus

    /// Presses the remote toward `element` until it, or something inside it, has focus.
    /// `direction` is used while either end of the move is unknown, such as a lazy row that has
    /// not been created yet.
    private func moveFocus(
        to element: XCUIElement,
        searching direction: XCUIRemote.Button,
        in app: XCUIApplication,
        maximumPresses: Int = 12,
        file: StaticString = #filePath,
        line: UInt = #line
    ) {
        var trail: [String] = []
        for _ in 0..<maximumPresses {
            if hasFocus(element) { return }
            let press = nextPress(toward: element, in: app) ?? direction
            trail.append(name(of: press))
            remote.press(press)
            waitForFocus(on: element)
        }
        guard !hasFocus(element) else { return }
        XCTFail(
            """
            \(element) did not get focus after \(maximumPresses) presses (\(trail.joined(separator: ", "))). \
            It \(element.exists ? "is at \(element.frame)" : "does not exist"). \
            Focus is on \(focusDescription(in: app))
            """,
            file: file, line: line
        )
    }

    private func hasFocus(_ element: XCUIElement) -> Bool {
        guard element.exists else { return false }
        return element.hasFocus || focusedElement(in: element).exists
    }

    private func focusedElement(in container: XCUIElement) -> XCUIElement {
        container.descendants(matching: .any).matching(NSPredicate(format: "hasFocus == true")).firstMatch
    }

    /// Focus moves with an animation, so give the last press a moment before pressing again.
    private func waitForFocus(on element: XCUIElement) {
        let focused = XCTNSPredicateExpectation(
            predicate: NSPredicate(format: "exists == true AND hasFocus == true"),
            object: element
        )
        _ = XCTWaiter().wait(for: [focused], timeout: 1)
    }

    /// Vertical first: rows are focus sections, so a vertical move lands in a row wherever its cards are.
    private func nextPress(toward element: XCUIElement, in app: XCUIApplication) -> XCUIRemote.Button? {
        let focused = focusedElement(in: app)
        guard element.exists, focused.exists else { return nil }
        let target = element.frame
        let current = focused.frame
        guard !target.isEmpty, !current.isEmpty else { return nil }
        if target.midY > current.maxY { return .down }
        if target.midY < current.minY { return .up }
        return target.midX > current.midX ? .right : .left
    }

    private func focusDescription(in app: XCUIApplication) -> String {
        let focused = focusedElement(in: app)
        guard focused.exists else { return "nothing" }
        return "\"\(focused.identifier)\" (\"\(focused.label)\") at \(focused.frame)"
    }

    private func name(of button: XCUIRemote.Button) -> String {
        switch button {
        case .up: "up"
        case .down: "down"
        case .left: "left"
        case .right: "right"
        default: "button \(button.rawValue)"
        }
    }
}
