import SwiftUI
import XCTest
@testable import CirqueUI

@MainActor
final class AdaptiveToolbarTests: XCTestCase {
    /// The helpers are platform- and SDK-conditional, so this guards that they build on every
    /// platform and leave content renderable.
    func testAdaptiveToolbarHelpersKeepContentRenderable() {
        let placement = ToolbarItemPlacement.cirquePinnedTrailing
        _ = placement
        let view = Text("Map")
            .cirquePrefersTabBarInVerticalBar()
            .cirqueToolbarVerticalBehaviorDisabled(true)
        XCTAssertNotNil(ImageRenderer(content: view))
    }
}
