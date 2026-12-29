import SwiftUI
import XCTest
@testable import CirqueUI

@MainActor
final class GlassSurfaceTests: XCTestCase {
    func testGlassSurfaceModifierAndContainerConfiguration() {
        let legend = CirqueGlassSurfaceModifier(in: RoundedRectangle(cornerRadius: 10, style: .continuous))
        XCTAssertFalse(legend.isInteractive)

        let interactivePill = CirqueGlassSurfaceModifier(in: Capsule(), isInteractive: true)
        XCTAssertTrue(interactivePill.isInteractive)

        let container = CirqueGlassContainer(spacing: 10) {
            Text("Pin")
            Text("Legend")
        }
        XCTAssertEqual(container.spacing, 10)

        _ = Text("Legend").cirqueGlassSurface(in: RoundedRectangle(cornerRadius: 10, style: .continuous))
    }
}
