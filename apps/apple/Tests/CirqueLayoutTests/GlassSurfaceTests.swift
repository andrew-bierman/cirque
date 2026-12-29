import SwiftUI
import XCTest
@testable import CirqueUI

@MainActor
final class GlassSurfaceTests: XCTestCase {
    func testGlassSurfaceModifierAndContainerConfiguration() {
        let legend = CirqueGlassSurfaceModifier(in: RoundedRectangle(cornerRadius: 10, style: .continuous))
        XCTAssertFalse(legend.isInteractive)
        XCTAssertNil(legend.tint)

        let interactivePill = CirqueGlassSurfaceModifier(in: Capsule(), isInteractive: true)
        XCTAssertTrue(interactivePill.isInteractive)
        XCTAssertNil(interactivePill.tint)

        let tintedPill = CirqueGlassSurfaceModifier(in: Capsule(), tint: .cyan, isInteractive: true)
        XCTAssertTrue(tintedPill.isInteractive)
        XCTAssertEqual(tintedPill.tint, .cyan)

        let container = CirqueGlassContainer(spacing: 10) {
            Text("Pin")
            Text("Legend")
        }
        XCTAssertEqual(container.spacing, 10)

        _ = Text("Legend").cirqueGlassSurface(in: RoundedRectangle(cornerRadius: 10, style: .continuous))
        _ = Text("Storm").cirqueGlassSurface(in: Capsule(), tint: .cyan, interactive: true)
        _ = Button("Refresh") {}.cirqueGlassButtonStyle()
        _ = Button("Follow") {}.cirqueGlassButtonStyle(prominent: true)
    }
}
