import SwiftUI

/// One grid column: a fixed width beside an active fold, otherwise an equal share of the row.
struct GridTrack: Equatable, Sendable {
    var width: CGFloat?
    /// The space after this column.
    var spacing: CGFloat

    /// Fits as many columns as the width allows, up to `maxColumns`. A display that can fold gets
    /// an even number, so the middle gap can cover the fold.
    static func tracks(
        context: ColumnContext,
        spacing: CGFloat,
        minColumnWidth: CGFloat,
        maxColumns: Int
    ) -> [GridTrack] {
        var count = min(maxColumns, columnsFitting(context.width, spacing: spacing, minColumnWidth: minColumnWidth))
        if !context.folds.isEmpty, count > 1 {
            count -= count % 2
        }

        if count > 1, let fold = context.verticalFold, fold.isActive,
           let sides = ColumnMetrics.resolve(
               width: context.width,
               spacing: spacing,
               minColumnWidth: minColumnWidth,
               fold: fold
           ) {
            // The two sides can differ in width, so each divides its own space.
            let narrowSide = min(sides.leadingWidth, sides.trailingWidth)
            let perSide = min(
                count / 2,
                columnsFitting(narrowSide, spacing: spacing, minColumnWidth: minColumnWidth)
            )
            var result: [GridTrack] = []
            result.reserveCapacity(perSide * 2)
            let leadingColWidth = (sides.leadingWidth - spacing * CGFloat(perSide - 1)) / CGFloat(perSide)
            for idx in 1...perSide {
                result.append(GridTrack(width: leadingColWidth, spacing: idx == perSide ? sides.gutter : spacing))
            }
            let trailingColWidth = (sides.trailingWidth - spacing * CGFloat(perSide - 1)) / CGFloat(perSide)
            for _ in 1...perSide {
                result.append(GridTrack(width: trailingColWidth, spacing: spacing))
            }
            return result
        }

        return Array(repeating: GridTrack(width: nil, spacing: spacing), count: count)
    }

    private static func columnsFitting(_ width: CGFloat, spacing: CGFloat, minColumnWidth: CGFloat) -> Int {
        max(1, Int((width + spacing) / (minColumnWidth + spacing)))
    }

    var gridItem: GridItem {
        GridItem(width.map { .fixed($0) } ?? .flexible(), spacing: spacing, alignment: .top)
    }
}

/// A lazy grid of similar cards whose column count follows the offered width and any fold.
struct AdaptiveCardGrid<Content: View>: View {
    private let spacing: CGFloat
    private let maxColumns: Int
    private let content: Content

    @State private var context = ColumnContext()
    @ScaledMetric private var minColumnWidth = CardMetrics.minColumnWidth
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    init(spacing: CGFloat, maxColumns: Int = 4, @ViewBuilder content: () -> Content) {
        self.spacing = spacing
        self.maxColumns = maxColumns
        self.content = content()
    }

    var body: some View {
        let tracks = GridTrack.tracks(
            context: context,
            spacing: spacing,
            minColumnWidth: minColumnWidth,
            maxColumns: dynamicTypeSize.isAccessibilitySize ? 1 : maxColumns
        )
        LazyVGrid(columns: tracks.map(\.gridItem), alignment: .leading, spacing: spacing) {
            content
        }
        .readColumnContext(into: $context)
    }
}
