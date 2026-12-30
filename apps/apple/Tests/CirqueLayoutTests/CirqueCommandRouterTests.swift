import XCTest
@testable import CirqueUI

@MainActor
final class CirqueCommandRouterTests: XCTestCase {
    func testSendIncrementsSequenceAndRecordsLatestCommand() {
        let router = CirqueCommandRouter()
        XCTAssertEqual(router.sequence, 0)
        XCTAssertNil(router.lastCommand)

        router.send(.selectSection(.map))
        XCTAssertEqual(router.sequence, 1)
        XCTAssertEqual(router.lastCommand, .selectSection(.map))

        router.send(.selectSection(.map))
        XCTAssertEqual(router.sequence, 2, "Repeated commands still advance the sequence so observers fire")

        router.send(.openAlerts)
        XCTAssertEqual(router.sequence, 3)
        XCTAssertEqual(router.lastCommand, .openAlerts)

        router.send(.toggleUnits)
        XCTAssertEqual(router.sequence, 4)
        XCTAssertEqual(router.lastCommand, .toggleUnits)
    }
}
