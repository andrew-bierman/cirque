import XCTest

/// Navigates between Cirque's top-level sections regardless of whether iOS renders
/// a classic bottom tab bar (compact iPhone), a vertical bar (iPhone Duo closed),
/// or a `.sidebarAdaptable` sidebar / floating tab bar (iPhone Duo open, iPad).
@MainActor
func selectCirqueSection(
    _ title: String,
    in app: XCUIApplication,
    file: StaticString = #filePath,
    line: UInt = #line
) {
    let tabBarButton = app.tabBars.firstMatch.buttons[title]
    if tabBarButton.waitForExistence(timeout: 2), tabBarButton.isHittable {
        tabBarButton.tap()
        return
    }

    if let direct = visibleSectionElement(title, in: app) {
        direct.tap()
        return
    }

    let sidebarToggle = app.buttons.matching(
        NSPredicate(format: "label CONTAINS[c] %@ OR identifier CONTAINS[c] %@", "sidebar", "sidebar")
    ).firstMatch
    if sidebarToggle.waitForExistence(timeout: 3), sidebarToggle.isHittable {
        sidebarToggle.tap()
        if let revealed = waitForSectionElement(title, in: app, timeout: 5) {
            revealed.tap()
            return
        }
    }

    XCTFail(
        "Could not locate navigation control for section \"\(title)\" in tab bar, vertical bar, or sidebar",
        file: file,
        line: line
    )
}

/// Verifies that navigating to a resort switches to the target section immediately
/// (without waiting for the API request), whether a classic `TabBar` is present or not.
@MainActor
func waitForCirqueSectionSelection(
    _ sectionTitle: String,
    expectedNavTitle: String,
    in app: XCUIApplication,
    timeout: TimeInterval = 5,
    file: StaticString = #filePath,
    line: UInt = #line
) {
    let tabBar = app.tabBars.firstMatch
    if tabBar.exists {
        let tabButton = tabBar.buttons[sectionTitle]
        let selected = XCTNSPredicateExpectation(
            predicate: NSPredicate(format: "isSelected == true"),
            object: tabButton
        )
        XCTAssertEqual(
            XCTWaiter().wait(for: [selected], timeout: timeout),
            .completed,
            "Tapping a leader should switch to the \(sectionTitle) tab straight away",
            file: file,
            line: line
        )
        return
    }

    XCTAssertTrue(
        app.navigationBars[expectedNavTitle].waitForExistence(timeout: timeout),
        "Tapping a leader should navigate straight away to \(expectedNavTitle)",
        file: file,
        line: line
    )
}

@MainActor
private func visibleSectionElement(_ title: String, in app: XCUIApplication) -> XCUIElement? {
    let candidates: [XCUIElement] = [
        app.buttons[title].firstMatch,
        app.cells.staticTexts[title].firstMatch,
        app.collectionViews.buttons[title].firstMatch,
        app.collectionViews.staticTexts[title].firstMatch,
    ]
    return candidates.first { $0.exists && $0.isHittable }
}

@MainActor
private func waitForSectionElement(
    _ title: String,
    in app: XCUIApplication,
    timeout: TimeInterval
) -> XCUIElement? {
    let deadline = Date().addingTimeInterval(timeout)
    while Date() < deadline {
        if let found = visibleSectionElement(title, in: app) {
            return found
        }
        let fallback = app.staticTexts[title].firstMatch
        if fallback.exists && fallback.isHittable {
            return fallback
        }
        Thread.sleep(forTimeInterval: 0.2)
    }
    return nil
}
