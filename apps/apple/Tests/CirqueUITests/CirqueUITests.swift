import XCTest

/// Runs against the app's bundled fixtures: the API base URL points at a closed local port,
/// so every fetch fails fast and no assertion depends on live weather.
final class CirqueUITests: XCTestCase {
    override func setUpWithError() throws {
        continueAfterFailure = false
    }

    @MainActor
    private func launchApp() -> XCUIApplication {
        let app = XCUIApplication()
        app.launchEnvironment["CIRQUE_API_URL"] = "http://127.0.0.1:1"
        // Launch arguments sit above the app's saved defaults, so each launch starts from the
        // same selection, units, favourites and alert rules whatever an earlier test changed.
        // The alert-rules value is deliberately not data, which makes the store use its defaults.
        app.launchArguments += [
            "-cirque.selectedResortSlug", "alta",
            "-cirque.selectedBand", "mid",
            "-cirque.unitSystem", "imperial",
            "-cirque.favoriteSlugs", "()",
            "-cirque.alertRules", "reset"
        ]
        app.launch()
        XCTAssertTrue(
            app.navigationBars["Storm Dashboard"].waitForExistence(timeout: 15),
            "Storm Dashboard should appear on launch"
        )
        return app
    }

    @MainActor
    private func openOptionsMenu(in app: XCUIApplication) -> String {
        let usButton = app.buttons["US"].firstMatch
        let siButton = app.buttons["SI"].firstMatch

        if usButton.waitForExistence(timeout: 5) {
            usButton.tap()
            return "US"
        }

        XCTAssertTrue(siButton.waitForExistence(timeout: 5), "Unit options menu button should exist")
        siButton.tap()
        return "SI"
    }

    /// A leader row on the dashboard. Rows are lazy, so scroll until the row has been created
    /// and sits wholly between the navigation bar and the tab bar, where a tap reaches it.
    @MainActor
    private func dashboardLeaderRow(slug: String, in app: XCUIApplication) -> XCUIElement {
        let row = app.buttons["dashboard-leader-\(slug)"]
        _ = row.waitForExistence(timeout: 3)
        // A SwiftUI List is a collection view on iOS, not a scroll view.
        scrollUp(app.collectionViews.firstMatch, upTo: 12) { isClearOfBars(row, in: app) }
        return row
    }

    /// Swipes up until the condition holds, giving up after `limit` swipes.
    @MainActor
    private func scrollUp(_ container: XCUIElement, upTo limit: Int, until condition: () -> Bool) {
        var swipes = 0
        while !condition(), swipes < limit {
            container.swipeUp(velocity: .slow)
            swipes += 1
        }
    }

    @MainActor
    private func waitForLabel(
        of element: XCUIElement,
        toContain text: String,
        timeout: TimeInterval = 5
    ) -> Bool {
        let expectation = XCTNSPredicateExpectation(
            predicate: NSPredicate(format: "exists == true AND label CONTAINS %@", text),
            object: element
        )
        return XCTWaiter().wait(for: [expectation], timeout: timeout) == .completed
    }

    @MainActor
    private func isClearOfBars(_ element: XCUIElement, in app: XCUIApplication) -> Bool {
        guard element.exists else { return false }
        let frame = element.frame
        let navigationBar = app.navigationBars.firstMatch
        let tabBar = app.tabBars.firstMatch
        let top = navigationBar.exists ? navigationBar.frame.maxY : app.frame.minY
        let bottom = tabBar.exists ? tabBar.frame.minY : app.frame.maxY
        return !frame.isEmpty && frame.minY >= top && frame.maxY <= bottom
    }

    @MainActor
    private func forecastSearchField(in app: XCUIApplication) -> XCUIElement {
        var searchField = app.searchFields["Search any mountain..."]
        if !searchField.waitForExistence(timeout: 3) {
            let scrollView = app.scrollViews.firstMatch
            if scrollView.exists {
                scrollView.swipeDown()
            }
            searchField = app.searchFields["Search any mountain..."]
        }
        return searchField
    }

    @MainActor
    private func forecastContentMarker(in app: XCUIApplication) -> XCUIElement {
        app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", "Best window:")).firstMatch
    }

    @MainActor
    func testLaunchAndTabNavigation() throws {
        let app = launchApp()
        let tabBar = app.tabBars.firstMatch
        XCTAssertTrue(tabBar.waitForExistence(timeout: 5))

        tabBar.buttons["Forecast"].tap()
        XCTAssertTrue(
            app.navigationBars["Alta Ski Area"].waitForExistence(timeout: 10),
            "Forecast tab should show the selected resort, Alta Ski Area"
        )
        XCTAssertTrue(
            forecastContentMarker(in: app).waitForExistence(timeout: 10),
            "Forecast tab should show Alta's forecast from the bundled or cached copy"
        )
        XCTAssertTrue(
            forecastSearchField(in: app).waitForExistence(timeout: 5),
            "Forecast tab should offer mountain search"
        )

        tabBar.buttons["Map"].tap()
        XCTAssertTrue(
            app.navigationBars["Resort Map"].waitForExistence(timeout: 10),
            "Map tab should display Resort Map"
        )

        tabBar.buttons["Compare"].tap()
        XCTAssertTrue(
            app.navigationBars["Resort Compare"].waitForExistence(timeout: 10),
            "Compare tab should display Resort Compare"
        )

        tabBar.buttons["Dashboard"].tap()
        XCTAssertTrue(
            app.navigationBars["Storm Dashboard"].waitForExistence(timeout: 10),
            "Dashboard tab should return to Storm Dashboard"
        )
    }

    @MainActor
    func testOfflineBannerVisibleWhenAPIUnreachable() throws {
        let app = launchApp()

        let banner = app.staticTexts.matching(
            NSPredicate(format: "label BEGINSWITH %@", "Offline")
        ).firstMatch
        XCTAssertTrue(
            banner.waitForExistence(timeout: 20),
            "Dashboard should say it is offline when the API is unreachable"
        )
        XCTAssertTrue(
            app.staticTexts["ACTIVE STORM TRACKER"].exists,
            "Dashboard should still show the storm summary from bundled or cached data"
        )
        let anyLeader = app.buttons.matching(
            NSPredicate(format: "identifier BEGINSWITH %@", "dashboard-leader-")
        ).firstMatch
        // Leaders are the last section and rows are lazy, so on a short screen none exists yet.
        if !anyLeader.waitForExistence(timeout: 3) {
            scrollUp(app.collectionViews.firstMatch, upTo: 4) { anyLeader.exists }
        }
        XCTAssertTrue(anyLeader.exists, "Dashboard should still list storm leaders while offline")
    }

    @MainActor
    func testOpeningResortNavigatesImmediatelyAndSettles() throws {
        let app = launchApp()

        // Snowbird has no bundled forecast, so on a clean install it ends in the unavailable state.
        let row = dashboardLeaderRow(slug: "snowbird", in: app)
        XCTAssertTrue(row.exists, "Dashboard leaders should include Snowbird")
        row.tap()

        // Shorter than the 12 s request timeout: navigation must not wait for the fetch.
        let forecastTab = app.tabBars.firstMatch.buttons["Forecast"]
        let selected = XCTNSPredicateExpectation(
            predicate: NSPredicate(format: "isSelected == true"),
            object: forecastTab
        )
        XCTAssertEqual(
            XCTWaiter().wait(for: [selected], timeout: 5),
            .completed,
            "Tapping a leader should switch to the Forecast tab straight away"
        )

        let content = forecastContentMarker(in: app)
        let retry = app.buttons["Retry"]
        let settled = content.waitForExistence(timeout: 3)
            || retry.waitForExistence(timeout: 20)
            || content.exists
        XCTAssertTrue(settled, "Forecast should end in forecast content or the unavailable state with Retry")

        let spinner = app.descendants(matching: .any).matching(
            NSPredicate(format: "label == %@", "Loading forecast…")
        ).firstMatch
        XCTAssertFalse(spinner.exists, "The loading indicator should be gone once the fetch has settled")

        if retry.exists {
            let unavailableTitle = app.descendants(matching: .any).matching(
                NSPredicate(format: "label == %@", "No Forecast Available")
            ).firstMatch
            XCTAssertTrue(
                unavailableTitle.exists,
                "The unavailable state should say that no forecast is available"
            )
            retry.tap()
            XCTAssertTrue(
                retry.waitForExistence(timeout: 20) || content.waitForExistence(timeout: 5),
                "Retry should settle again, not leave a permanent spinner"
            )
        }
    }

    @MainActor
    func testAccuracyAndAlertsSheets() throws {
        let app = launchApp()

        _ = openOptionsMenu(in: app)
        let accuracyButton = app.buttons["Model Accuracy"]
        XCTAssertTrue(accuracyButton.waitForExistence(timeout: 5))
        accuracyButton.tap()

        XCTAssertTrue(
            app.navigationBars["Verification & Accuracy"].waitForExistence(timeout: 10),
            "Accuracy sheet should open"
        )
        let doneButton = app.buttons["Done"].firstMatch
        XCTAssertTrue(doneButton.waitForExistence(timeout: 5), "Done button should exist on Accuracy sheet")
        doneButton.tap()
        XCTAssertTrue(
            app.navigationBars["Storm Dashboard"].waitForExistence(timeout: 5),
            "Dismissing Accuracy sheet should return to Dashboard"
        )

        _ = openOptionsMenu(in: app)
        let alertsPredicate = NSPredicate(format: "label BEGINSWITH %@", "Powder Alerts")
        let alertsButton = app.buttons.matching(alertsPredicate).firstMatch
        XCTAssertTrue(alertsButton.waitForExistence(timeout: 5))
        alertsButton.tap()

        XCTAssertTrue(
            app.navigationBars["Powder Alerts"].waitForExistence(timeout: 10),
            "Alerts sheet should open"
        )
        let alertsDoneButton = app.buttons["Done"].firstMatch
        XCTAssertTrue(alertsDoneButton.waitForExistence(timeout: 5), "Done button should exist on Alerts sheet")
        alertsDoneButton.tap()
        XCTAssertTrue(
            app.navigationBars["Storm Dashboard"].waitForExistence(timeout: 5),
            "Dismissing Alerts sheet should return to Dashboard"
        )
    }

    @MainActor
    func testAlertRuleToggleHasAccessibilityLabel() throws {
        let app = launchApp()

        _ = openOptionsMenu(in: app)
        let alertsButton = app.buttons.matching(
            NSPredicate(format: "label BEGINSWITH %@", "Powder Alerts")
        ).firstMatch
        XCTAssertTrue(alertsButton.waitForExistence(timeout: 5))
        alertsButton.tap()
        XCTAssertTrue(
            app.navigationBars["Powder Alerts"].waitForExistence(timeout: 10),
            "Alerts sheet should open"
        )

        // The launch arguments restore the two default rules; the first one watches Alta.
        // Rows are lazy, so scroll if one is below the fold. Swipe the app rather than a collection
        // view: the dashboard's list may still be in the hierarchy behind the sheet.
        let altaToggle = app.switches["Alert rule for Alta Ski Area"].firstMatch
        if !altaToggle.waitForExistence(timeout: 5) {
            scrollUp(app, upTo: 4) { altaToggle.exists }
        }
        XCTAssertTrue(
            altaToggle.exists,
            "The default Alta rule's toggle should be reachable by its accessibility label"
        )
        let anyResortToggle = app.switches["Alert rule for Any Watched Resort"].firstMatch
        scrollUp(app, upTo: 4) { anyResortToggle.exists }
        XCTAssertTrue(
            anyResortToggle.exists,
            "The default any-resort rule's toggle should be reachable by its accessibility label"
        )
    }

    @MainActor
    func testCompareFilterMenuChangesRegion() throws {
        let app = launchApp()
        app.tabBars.firstMatch.buttons["Compare"].tap()
        XCTAssertTrue(app.navigationBars["Resort Compare"].waitForExistence(timeout: 10))

        let activeFilter = app.descendants(matching: .any)
            .matching(identifier: "compare-active-filter").firstMatch
        XCTAssertTrue(
            waitForLabel(of: activeFilter, toContain: "All Regions"),
            "Compare should show on screen that no region filter is active"
        )

        let menu = app.buttons["compare-filter-menu"].firstMatch
        XCTAssertTrue(menu.waitForExistence(timeout: 5), "Compare should offer its filter menu in the toolbar")
        menu.tap()

        let japanOption = app.buttons["Japan"].firstMatch
        XCTAssertTrue(japanOption.waitForExistence(timeout: 5), "The filter menu should list Japan as a region")
        japanOption.tap()

        XCTAssertTrue(
            waitForLabel(of: activeFilter, toContain: "Japan"),
            "The on-screen filter line should name the chosen region"
        )
        XCTAssertTrue(
            waitForLabel(of: menu, toContain: "Japan"),
            "The filter menu's accessibility label should name the chosen region"
        )

        let niseko = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Niseko United")).firstMatch
        XCTAssertTrue(niseko.waitForExistence(timeout: 5), "Japanese resorts should stay listed")
        let alta = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Alta Ski Area")).firstMatch
        let altaGone = XCTNSPredicateExpectation(predicate: NSPredicate(format: "exists == false"), object: alta)
        XCTAssertEqual(
            XCTWaiter().wait(for: [altaGone], timeout: 5),
            .completed,
            "Resorts outside the chosen region should be filtered out"
        )
    }

    @MainActor
    func testMapOptionsMenuChangesHorizon() throws {
        let app = launchApp()
        app.tabBars.firstMatch.buttons["Map"].tap()
        XCTAssertTrue(app.navigationBars["Resort Map"].waitForExistence(timeout: 10))

        let menu = app.buttons["map-options-menu"].firstMatch
        XCTAssertTrue(menu.waitForExistence(timeout: 5), "Map should offer its options menu in the toolbar")
        XCTAssertTrue(
            waitForLabel(of: menu, toContain: "snow horizon 48h"),
            "The map should start on the 48-hour horizon"
        )
        menu.tap()

        let weekOption = app.buttons["7d"].firstMatch
        XCTAssertTrue(weekOption.waitForExistence(timeout: 5), "The options menu should list the 7-day horizon")
        weekOption.tap()

        XCTAssertTrue(
            waitForLabel(of: menu, toContain: "snow horizon 7d"),
            "The options menu's accessibility label should name the chosen horizon"
        )
    }

    @MainActor
    func testUnitSystemToggle() throws {
        let app = launchApp()
        XCTAssertEqual(openOptionsMenu(in: app), "US", "Launch arguments start every run in imperial units")

        let metricOption = app.buttons["Metric (°C, cm, m)"]
        XCTAssertTrue(metricOption.waitForExistence(timeout: 5))
        metricOption.tap()
        XCTAssertTrue(
            app.buttons["SI"].firstMatch.waitForExistence(timeout: 5),
            "Toolbar unit label should switch to SI"
        )

        XCTAssertEqual(openOptionsMenu(in: app), "SI")
        let imperialOption = app.buttons["Imperial (°F, in, ft)"]
        XCTAssertTrue(imperialOption.waitForExistence(timeout: 5))
        imperialOption.tap()
        XCTAssertTrue(
            app.buttons["US"].firstMatch.waitForExistence(timeout: 5),
            "Toolbar unit label should switch back to US"
        )
    }

    @MainActor
    func testResortSwitchingAndSearch() throws {
        let app = launchApp()

        // Matched by identifier: a label search for the name also finds the "Save Powder Mountain" star.
        let powderMountainRow = dashboardLeaderRow(slug: "powder-mountain", in: app)
        XCTAssertTrue(powderMountainRow.exists, "Dashboard leaders should include Powder Mountain")
        powderMountainRow.tap()

        XCTAssertTrue(
            app.navigationBars["Powder Mountain"].waitForExistence(timeout: 10),
            "Tapping a resort row on Dashboard should open Forecast for Powder Mountain"
        )

        var searchField = forecastSearchField(in: app)
        if !searchField.waitForExistence(timeout: 3) {
            let searchButton = app.buttons.matching(
                NSPredicate(format: "label CONTAINS[c] %@", "Search")
            ).firstMatch
            if searchButton.exists {
                searchButton.tap()
                searchField = app.searchFields.firstMatch
            }
        }
        XCTAssertTrue(searchField.waitForExistence(timeout: 5), "Search field should appear on Forecast tab")
        searchField.tap()
        searchField.typeText("Alta")

        // The suggestion row carries both an identifier and the resort name as its exact label.
        let altaByIdentifier = app.buttons["search-suggestion-alta"].firstMatch
        let altaByLabel = app.buttons["Alta Ski Area"].firstMatch
        let foundSuggestion = altaByIdentifier.waitForExistence(timeout: 10)
            || altaByLabel.waitForExistence(timeout: 2)
        XCTAssertTrue(foundSuggestion, "Search suggestions should include Alta Ski Area from the bundled catalog")
        let altaSuggestion = altaByIdentifier.exists ? altaByIdentifier : altaByLabel
        altaSuggestion.tap()

        XCTAssertTrue(
            app.navigationBars["Alta Ski Area"].waitForExistence(timeout: 10),
            "Selecting Alta Ski Area from search should update Forecast title"
        )
    }
}
