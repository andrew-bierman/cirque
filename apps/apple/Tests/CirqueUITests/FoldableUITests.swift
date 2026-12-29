// XCUIHinge arrived in the 27.1 SDK; older SDKs have nothing to run here.
#if canImport(SwiftUI, _version: 8.1)
import SwiftUI
import XCTest

/// Folds and unfolds an iPhone Duo simulator. Skipped on devices without a hinge.
@available(iOS 27.1, *)
final class FoldableUITests: XCTestCase {
    private enum Pose: CGFloat {
        case closed = 0
        case book = 2.0
        case open = 3.14159
    }

    @MainActor private var initialOrientation: UIDeviceOrientation?
    @MainActor private var initialHingeAngle: CGFloat?

    override func setUpWithError() throws {
        continueAfterFailure = false
    }

    @MainActor
    override func tearDown() async throws {
        var needsSettle = false
        if let angle = initialHingeAngle, let hinge = XCUIDevice.shared.hinge {
            hinge.angle = angle
            needsSettle = true
        }
        if let orientation = initialOrientation {
            let restored: UIDeviceOrientation = orientation.isValidInterfaceOrientation ? orientation : .portrait
            if XCUIDevice.shared.orientation != restored {
                XCUIDevice.shared.orientation = restored
                needsSettle = true
            }
        }
        if needsSettle {
            try? await Task.sleep(for: .seconds(1))
        }
        initialHingeAngle = nil
        initialOrientation = nil
        try await super.tearDown()
    }

    @MainActor
    private func launch(screen: String) throws -> XCUIApplication {
        guard let hinge = XCUIDevice.shared.hinge else {
            throw XCTSkip("This device has no hinge")
        }
        if initialHingeAngle == nil {
            initialHingeAngle = hinge.angle
        }
        if initialOrientation == nil {
            let current = XCUIDevice.shared.orientation
            initialOrientation = current.isValidInterfaceOrientation ? current : .portrait
        }
        pose(.closed)
        let app = XCUIApplication()
        app.launchEnvironment["CIRQUE_API_URL"] = "http://127.0.0.1:1"
        app.launchArguments += [
            "-CirqueScreenshotScreen", screen,
            "-cirque.selectedResortSlug", "alta",
            "-cirque.selectedBand", "mid",
            "-cirque.unitSystem", "imperial",
            "-cirque.favoriteSlugs", "()"
        ]
        app.launch()
        return app
    }

    @MainActor
    private func pose(_ pose: Pose) {
        XCUIDevice.shared.hinge?.angle = pose.rawValue
        // Displays swap and the app resizes with an animation that has no element to wait for.
        Thread.sleep(forTimeInterval: 2)
    }

    /// A forecast card's heading. Cards are not lazy, so it exists even when scrolled off screen.
    @MainActor
    private func card(_ title: String, in app: XCUIApplication) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", title)).firstMatch
    }

    @MainActor
    private func attachScreenshot(of app: XCUIApplication, named name: String) {
        // The main screen can be the display that is switched off, so capture the app instead.
        let attachment = XCTAttachment(screenshot: app.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    @MainActor
    func testUnfoldingKeepsTheScreenAndItsChoices() throws {
        let app = try launch(screen: "compare")
        XCTAssertTrue(app.navigationBars["Resort Compare"].waitForExistence(timeout: 15))
        app.buttons["compare-filter-menu"].firstMatch.tap()
        app.buttons["Japan"].firstMatch.tap()
        let filter = app.staticTexts.matching(
            NSPredicate(format: "identifier == %@ AND label CONTAINS %@", "compare-active-filter", "Japan")
        ).firstMatch
        XCTAssertTrue(filter.waitForExistence(timeout: 5))

        for step in [Pose.open, .book, .closed] {
            pose(step)
            attachScreenshot(of: app, named: "compare-\(step)")
            XCTAssertTrue(
                app.navigationBars["Resort Compare"].waitForExistence(timeout: 10),
                "Compare should stay open when \(step)"
            )
            XCTAssertTrue(filter.waitForExistence(timeout: 5), "The Japan filter should survive when \(step)")
        }
    }

    @MainActor
    func testForecastCardsUseTwoColumnsWhenUnfolded() throws {
        let app = try launch(screen: "forecast")
        let snowfall = card("Forecast Snowfall & Confidence Band", in: app)
        let report = card("Mountain Weather Report", in: app)
        XCTAssertTrue(report.waitForExistence(timeout: 15))
        XCTAssertEqual(report.frame.minX, snowfall.frame.minX, accuracy: 1, "One column on the outer display")

        pose(.open)
        // Upright for the device, which lays the inner display out wide with a vertical fold.
        XCUIDevice.shared.orientation = .portrait
        Thread.sleep(forTimeInterval: 2)
        hideSidebar(in: app)
        let flatX = report.frame.minX
        attachScreenshot(of: app, named: "forecast-open")
        XCTAssertGreaterThan(flatX, snowfall.frame.maxX, "Two columns across the inner display")
        assertReadingOrder(in: app)

        pose(.book)
        attachScreenshot(of: app, named: "forecast-book")
        XCTAssertGreaterThan(report.frame.minX, flatX + 5, "The gap should widen to clear the fold")

        pose(.closed)
        XCTAssertTrue(report.waitForExistence(timeout: 10))
        XCTAssertEqual(report.frame.minX, snowfall.frame.minX, accuracy: 1, "One column again once closed")
    }

    @MainActor
    func testUnfoldingInPortraitLeavesTheForecastUncovered() throws {
        let app = try launch(screen: "forecast")
        // For the device, landscape is what makes the inner display taller than it is wide.
        XCUIDevice.shared.orientation = .landscapeLeft
        pose(.open)
        let baseElevation = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Base ")).firstMatch
        XCTAssertTrue(baseElevation.waitForExistence(timeout: 15))
        // Give a sidebar that opens late the time to appear.
        Thread.sleep(forTimeInterval: 2)
        attachScreenshot(of: app, named: "forecast-unfolded-portrait")
        XCTAssertTrue(baseElevation.isHittable, "The sidebar should not open over the forecast")
    }

    /// Beside the sidebar there is room for only one column of cards.
    @MainActor
    private func hideSidebar(in app: XCUIApplication) {
        let toggle = app.buttons.matching(NSPredicate(format: "label CONTAINS[c] %@", "sidebar")).firstMatch
        if card("Views", in: app).exists, toggle.exists {
            toggle.tap()
            Thread.sleep(forTimeInterval: 1)
        }
    }

    /// The snapshot lists elements in the order VoiceOver reads them.
    @MainActor
    private func assertReadingOrder(in app: XCUIApplication) {
        let expected = [
            "Mountain Weather Report", "Forecast Snowfall & Confidence Band",
            "24h Atmospheric Profile", "Hourly Explorer", "Multi-Model Ensemble (48h)", "Live SNOTEL & Mountain Stations"
        ]
        let titles = app.staticTexts.matching(NSPredicate(format: "label IN %@", expected))
            .allElementsBoundByIndex.map(\.label)
        XCTAssertEqual(titles, expected, "Cards should be read in the same order as in one column")
    }
}
#endif
