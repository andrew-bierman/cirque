import SwiftUI
import XCTest
@testable import CirqueUI

final class AdaptiveColumnsTests: XCTestCase {
    private func fold(x: CGFloat, width: CGFloat, isActive: Bool, margins: EdgeInsets = EdgeInsets()) -> FoldRegion {
        FoldRegion(frame: CGRect(x: x, y: 0, width: width, height: 669), margins: margins, isActive: isActive)
    }

    private func metrics(width: CGFloat, fold: FoldRegion? = nil) -> ColumnMetrics? {
        ColumnMetrics.resolve(width: width, spacing: 20, minColumnWidth: 280, fold: fold)
    }

    private func tracks(width: CGFloat, folds: [FoldRegion] = [], maxColumns: Int = 4) -> [GridTrack] {
        GridTrack.tracks(
            context: ColumnContext(width: width, folds: folds),
            spacing: 20,
            minColumnWidth: 280,
            maxColumns: maxColumns
        )
    }

    // MARK: Fold regions

    func testFoldOrientationComesFromItsFrame() {
        XCTAssertTrue(fold(x: 440, width: 20, isActive: true).isVertical)
        XCTAssertFalse(FoldRegion(frame: CGRect(x: 0, y: 440, width: 669, height: 20), isActive: true).isVertical)
        XCTAssertFalse(FoldRegion(frame: .zero, isActive: false).isVertical)
    }

    func testMarginsCountOnlyWhileFolded() {
        let margins = EdgeInsets(top: 0, leading: 6, bottom: 0, trailing: 10)
        let active = fold(x: 440, width: 20, isActive: true, margins: margins)
        XCTAssertEqual(active.minX, 434)
        XCTAssertEqual(active.maxX, 470)
        let flat = fold(x: 440, width: 20, isActive: false, margins: margins)
        XCTAssertEqual(flat.minX, 440)
        XCTAssertEqual(flat.maxX, 460)
    }

    func testActiveVerticalFoldIsPreferred() {
        let flat = fold(x: 300, width: 0, isActive: false)
        let active = fold(x: 440, width: 20, isActive: true)
        let horizontal = FoldRegion(frame: CGRect(x: 0, y: 300, width: 900, height: 20), isActive: true)
        XCTAssertEqual(ColumnContext(width: 900, folds: [horizontal, flat, active]).verticalFold, active)
        XCTAssertEqual(ColumnContext(width: 900, folds: [horizontal, flat]).verticalFold, flat)
        XCTAssertNil(ColumnContext(width: 900, folds: [horizontal]).verticalFold)
    }

    // MARK: Two columns

    func testTwoColumnsNeedRoomForBoth() {
        XCTAssertNil(metrics(width: 579))
        XCTAssertEqual(metrics(width: 580), ColumnMetrics(leadingWidth: 280, gutter: 20, trailingWidth: 280))
    }

    func testActiveFoldWidensTheGutterAndSetsTheSplit() {
        XCTAssertEqual(
            metrics(width: 900, fold: fold(x: 400, width: 40, isActive: true)),
            ColumnMetrics(leadingWidth: 400, gutter: 40, trailingWidth: 460)
        )
    }

    func testInactiveFoldKeepsTheNormalGutterCentredOnIt() {
        XCTAssertEqual(
            metrics(width: 900, fold: fold(x: 400, width: 40, isActive: false)),
            ColumnMetrics(leadingWidth: 410, gutter: 20, trailingWidth: 470)
        )
    }

    func testNarrowActiveFoldStillLeavesNormalSpacing() {
        XCTAssertEqual(
            metrics(width: 900, fold: fold(x: 450, width: 0, isActive: true)),
            ColumnMetrics(leadingWidth: 440, gutter: 20, trailingWidth: 440)
        )
    }

    func testUnusableFoldsFallBackToAnEvenSplit() {
        let even = ColumnMetrics(leadingWidth: 440, gutter: 20, trailingWidth: 440)
        XCTAssertEqual(metrics(width: 900, fold: FoldRegion(frame: .zero, isActive: false)), even, "zero-sized")
        XCTAssertEqual(
            metrics(width: 900, fold: FoldRegion(frame: CGRect(x: 0, y: 300, width: 900, height: 20), isActive: true)),
            even,
            "horizontal"
        )
        XCTAssertEqual(metrics(width: 900, fold: fold(x: 100, width: 20, isActive: true)), even, "too near an edge")
        XCTAssertEqual(metrics(width: 900, fold: fold(x: -200, width: 20, isActive: true)), even, "outside the view")
    }

    // MARK: Card placement

    private let layout = TwoColumnLayout(spacing: 20, minColumnWidth: 280, fold: nil)

    func testCardsStackIndependentlyAndSpanningCardsStartBelowBoth() {
        let heights: [CGFloat] = [50, 100, 30, 40, 60, 10]
        let result = layout.arrange(
            width: 620,
            columns: [nil, .leading, .trailing, .trailing, nil, .trailing]
        ) { index, _ in heights[index] }

        XCTAssertEqual(result.frames, [
            CGRect(x: 0, y: 0, width: 620, height: 50),
            CGRect(x: 0, y: 70, width: 300, height: 100),
            CGRect(x: 320, y: 70, width: 300, height: 30),
            CGRect(x: 320, y: 120, width: 300, height: 40),
            CGRect(x: 0, y: 190, width: 620, height: 60),
            CGRect(x: 320, y: 270, width: 300, height: 10)
        ])
        XCTAssertEqual(result.height, 280)
    }

    func testCardsShareOneColumnWhenTheWidthShrinks() {
        let result = layout.arrange(width: 400, columns: [.leading, .trailing]) { _, width in
            XCTAssertEqual(width, 400)
            return 50
        }
        XCTAssertEqual(result.frames.map(\.minX), [0, 0])
        XCTAssertEqual(result.frames.map(\.minY), [0, 70])
    }

    func testNoCardsTakeNoSpace() {
        XCTAssertEqual(layout.arrange(width: 620, columns: []) { _, _ in 0 }.height, 0)
    }

    // MARK: Grids

    func testGridColumnsFollowTheWidth() {
        XCTAssertEqual(tracks(width: 0).count, 1)
        XCTAssertEqual(tracks(width: 579).count, 1)
        XCTAssertEqual(tracks(width: 580).count, 2)
        XCTAssertEqual(tracks(width: 900).count, 3)
        XCTAssertEqual(tracks(width: 3000).count, 4)
        XCTAssertEqual(tracks(width: 3000, maxColumns: 1).count, 1)
    }

    func testGridStaysEvenOnADisplayThatFolds() {
        let flat = FoldRegion(frame: .zero, isActive: false)
        XCTAssertEqual(tracks(width: 900, folds: [flat]), Array(repeating: GridTrack(width: nil, spacing: 20), count: 2))
        XCTAssertEqual(tracks(width: 400, folds: [flat]).count, 1)
    }

    func testActiveFoldFallsInTheMiddleGridGap() {
        XCTAssertEqual(
            tracks(width: 900, folds: [fold(x: 400, width: 40, isActive: true)]),
            [GridTrack(width: 400, spacing: 40), GridTrack(width: 460, spacing: 20)]
        )
        XCTAssertEqual(
            tracks(width: 1240, folds: [fold(x: 590, width: 40, isActive: true)]),
            [
                GridTrack(width: 285, spacing: 20), GridTrack(width: 285, spacing: 40),
                GridTrack(width: 295, spacing: 20), GridTrack(width: 295, spacing: 20)
            ]
        )
    }

    func testGridNeverOutgrowsItsWidth() {
        for width in stride(from: CGFloat(300), through: 1600, by: 37) {
            let result = tracks(width: width, folds: [fold(x: width * 0.45, width: 30, isActive: true)])
            let fixed = result.compactMap(\.width)
            guard !fixed.isEmpty else { continue }
            let total = fixed.reduce(0, +) + result.dropLast().map(\.spacing).reduce(0, +)
            XCTAssertEqual(total, width, accuracy: 0.001)
            XCTAssertGreaterThanOrEqual(fixed.min() ?? 0, 280)
        }
    }
}
