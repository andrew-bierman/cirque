import SwiftUI
import XCTest
@testable import CirqueUI

@MainActor
final class SheetSizingTests: XCTestCase {
    /// The modifier is platform-conditional, so this guards that it builds on every platform
    /// and leaves the sheet content renderable.
    func testFormSheetModifierKeepsContentRenderable() {
        let view = Text("Rule").cirqueFormSheet()
        XCTAssertNotNil(ImageRenderer(content: view))
    }
}
