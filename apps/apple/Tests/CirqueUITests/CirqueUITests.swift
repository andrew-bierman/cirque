import XCTest

final class CirqueUITests: XCTestCase {
    override func setUpWithError() throws {
        continueAfterFailure = false
    }

    @MainActor
    private func launchApp() -> XCUIApplication {
        let app = XCUIApplication()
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

    @MainActor
    func testLaunchAndTabNavigation() throws {
        let app = launchApp()
        let tabBar = app.tabBars.firstMatch
        XCTAssertTrue(tabBar.waitForExistence(timeout: 5))

        tabBar.buttons["Forecast"].tap()
        XCTAssertTrue(
            app.navigationBars["Alta Ski Area"].waitForExistence(timeout: 10)
                || app.searchFields["Search any mountain..."].waitForExistence(timeout: 5),
            "Forecast tab should load resort detail and search"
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
    func testUnitSystemToggle() throws {
        let app = launchApp()
        let initialUnit = openOptionsMenu(in: app)

        if initialUnit == "US" {
            let metricOption = app.buttons["Metric (°C, cm, m)"]
            XCTAssertTrue(metricOption.waitForExistence(timeout: 5))
            metricOption.tap()
            XCTAssertTrue(
                app.buttons["SI"].firstMatch.waitForExistence(timeout: 5),
                "Toolbar unit label should switch to SI"
            )

            _ = openOptionsMenu(in: app)
            let imperialOption = app.buttons["Imperial (°F, in, ft)"]
            XCTAssertTrue(imperialOption.waitForExistence(timeout: 5))
            imperialOption.tap()
            XCTAssertTrue(
                app.buttons["US"].firstMatch.waitForExistence(timeout: 5),
                "Toolbar unit label should switch back to US"
            )
        } else {
            let imperialOption = app.buttons["Imperial (°F, in, ft)"]
            XCTAssertTrue(imperialOption.waitForExistence(timeout: 5))
            imperialOption.tap()
            XCTAssertTrue(
                app.buttons["US"].firstMatch.waitForExistence(timeout: 5),
                "Toolbar unit label should switch to US"
            )

            _ = openOptionsMenu(in: app)
            let metricOption = app.buttons["Metric (°C, cm, m)"]
            XCTAssertTrue(metricOption.waitForExistence(timeout: 5))
            metricOption.tap()
            XCTAssertTrue(
                app.buttons["SI"].firstMatch.waitForExistence(timeout: 5),
                "Toolbar unit label should switch back to SI"
            )
        }
    }

    @MainActor
    func testResortSwitchingAndSearch() throws {
        let app = launchApp()

        let powderMountainRow = app.buttons.matching(
            NSPredicate(format: "label CONTAINS[c] %@", "Powder Mountain")
        ).firstMatch
        XCTAssertTrue(
            powderMountainRow.waitForExistence(timeout: 10),
            "Dashboard should list Powder Mountain"
        )
        powderMountainRow.tap()

        XCTAssertTrue(
            app.navigationBars["Powder Mountain"].waitForExistence(timeout: 10),
            "Tapping a resort row on Dashboard should open Forecast for Powder Mountain"
        )

        var searchField = app.searchFields["Search any mountain..."]
        if !searchField.waitForExistence(timeout: 3) {
            let scrollView = app.scrollViews.firstMatch
            if scrollView.exists {
                scrollView.swipeDown()
            }
            searchField = app.searchFields["Search any mountain..."]
        }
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

        let altaByIdentifier = app.buttons["search-suggestion-alta"].firstMatch
        let altaByLabel = app.buttons.matching(
            NSPredicate(format: "label CONTAINS[c] %@", "Alta Ski Area")
        ).firstMatch
        let foundSuggestion = altaByIdentifier.waitForExistence(timeout: 10)
            || altaByLabel.waitForExistence(timeout: 2)
        XCTAssertTrue(foundSuggestion, "Search suggestions should include Alta Ski Area")
        let altaSuggestion = altaByIdentifier.exists ? altaByIdentifier : altaByLabel
        altaSuggestion.tap()

        XCTAssertTrue(
            app.navigationBars["Alta Ski Area"].waitForExistence(timeout: 10),
            "Selecting Alta Ski Area from search should update Forecast title"
        )
    }
}
