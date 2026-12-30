import SwiftUI
import XCTest
@testable import CirqueUI

final class GlassSurfaceA11yTests: XCTestCase {
    func testReduceTransparencyAlwaysSelectsOpaqueSurface() {
        XCTAssertEqual(
            CirqueGlassSurfaceStyle.resolve(reduceTransparency: true, supportsLiquidGlass: true),
            .opaque
        )
        XCTAssertEqual(
            CirqueGlassSurfaceStyle.resolve(reduceTransparency: true, supportsLiquidGlass: false),
            .opaque
        )
    }

    func testDefaultTransparencySelectsLiquidGlassWhenSupportedElseMaterial() {
        XCTAssertEqual(
            CirqueGlassSurfaceStyle.resolve(reduceTransparency: false, supportsLiquidGlass: true),
            .liquidGlass
        )
        XCTAssertEqual(
            CirqueGlassSurfaceStyle.resolve(reduceTransparency: false, supportsLiquidGlass: false),
            .material
        )
    }

    @MainActor
    func testGlassSurfaceModifierRetainsTintAndInteractiveConfiguration() {
        let defaultModifier = CirqueGlassSurfaceModifier(in: Capsule())
        XCTAssertNil(defaultModifier.tint)
        XCTAssertEqual(defaultModifier.tintOpacity, 0.22, accuracy: 0.0001)
        XCTAssertFalse(defaultModifier.isInteractive)

        let tintedModifier = CirqueGlassSurfaceModifier(
            in: RoundedRectangle(cornerRadius: 12, style: .continuous),
            tint: .cyan,
            tintOpacity: 0.85,
            isInteractive: true
        )
        XCTAssertEqual(tintedModifier.tint, .cyan)
        XCTAssertEqual(tintedModifier.tintOpacity, 0.85, accuracy: 0.0001)
        XCTAssertTrue(tintedModifier.isInteractive)
    }
}
