import SwiftUI
import XCTest
@testable import CirqueUI

final class MotionPolicyTests: XCTestCase {
    func testMotionPolicyDisablesAnimationWhenReduceMotionEnabled() {
        XCTAssertFalse(CirqueMotionPolicy.shouldAnimate(reduceMotion: true))
        XCTAssertTrue(CirqueMotionPolicy.shouldAnimate(reduceMotion: false))
    }

    @MainActor
    func testNumericTransitionModifierStoresValue() {
        let modifier = CirqueNumericTransitionModifier(value: 42)
        XCTAssertEqual(modifier.value, 42)
    }
}
