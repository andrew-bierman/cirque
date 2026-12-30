import SwiftUI

/// The column a card takes once there is room for two.
enum CardColumn: Sendable {
    case leading
    case trailing
}

private struct CardColumnKey: LayoutValueKey {
    static let defaultValue: CardColumn? = nil
}

extension View {
    /// Places a card in one column of an `AdaptiveCardStack`. Cards without a column span both.
    func column(_ column: CardColumn) -> some View {
        layoutValue(key: CardColumnKey.self, value: column)
    }
}

/// The widths of two columns and the gutter between them.
struct ColumnMetrics: Equatable, Sendable {
    let leadingWidth: CGFloat
    let gutter: CGFloat
    let trailingWidth: CGFloat

    /// Returns nil when two columns do not fit. The gutter sits on a vertical fold and widens to
    /// cover it only while the fold is active; otherwise the columns split the width evenly.
    static func resolve(
        width: CGFloat,
        spacing: CGFloat,
        minColumnWidth: CGFloat,
        fold: FoldRegion?
    ) -> ColumnMetrics? {
        guard width >= minColumnWidth * 2 + spacing else { return nil }

        if let fold, fold.isVertical {
            let center = (fold.minX + fold.maxX) / 2
            let foldWidth = fold.isActive ? fold.maxX - fold.minX : 0
            let gutter = max(spacing, foldWidth)
            let leadingWidth = center - gutter / 2
            let trailingWidth = width - center - gutter / 2
            // A fold near one edge would squeeze a column, so it does not decide the split.
            if min(leadingWidth, trailingWidth) >= minColumnWidth {
                return ColumnMetrics(leadingWidth: leadingWidth, gutter: gutter, trailingWidth: trailingWidth)
            }
        }

        let columnWidth = (width - spacing) / 2
        return ColumnMetrics(leadingWidth: columnWidth, gutter: spacing, trailingWidth: columnWidth)
    }
}

/// Stacks cards in two independent columns. A card that spans both starts below everything
/// before it, so the reading order stays the same as in a single column.
struct TwoColumnLayout: Layout {
    var spacing: CGFloat
    var minColumnWidth: CGFloat
    var fold: FoldRegion?

    struct Arrangement: Equatable {
        var frames: [CGRect] = []
        var height: CGFloat = 0
    }

    struct Cache {
        var width: CGFloat?
        var arrangement = Arrangement()
    }

    func makeCache(subviews: Subviews) -> Cache {
        Cache()
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout Cache) -> CGSize {
        let idealWidth = minColumnWidth * 2 + spacing
        let width = proposal.width.flatMap { $0.isFinite ? $0 : nil } ?? idealWidth
        return CGSize(width: width, height: arrangement(width: width, subviews: subviews, cache: &cache).height)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout Cache) {
        let frames = arrangement(width: bounds.width, subviews: subviews, cache: &cache).frames
        for (subview, frame) in zip(subviews, frames) {
            subview.place(
                at: CGPoint(x: bounds.minX + frame.minX, y: bounds.minY + frame.minY),
                proposal: ProposedViewSize(width: frame.width, height: frame.height)
            )
        }
    }

    private func arrangement(width: CGFloat, subviews: Subviews, cache: inout Cache) -> Arrangement {
        if cache.width == width { return cache.arrangement }
        let result = arrange(width: width, columns: subviews.map { $0[CardColumnKey.self] }) { index, cardWidth in
            subviews[index].sizeThatFits(ProposedViewSize(width: cardWidth, height: nil)).height
        }
        cache = Cache(width: width, arrangement: result)
        return result
    }

    /// `columns` holds one entry per card in reading order; nil spans the full width.
    func arrange(
        width: CGFloat,
        columns: [CardColumn?],
        heightOf: (_ index: Int, _ width: CGFloat) -> CGFloat
    ) -> Arrangement {
        let metrics = ColumnMetrics.resolve(
            width: width,
            spacing: spacing,
            minColumnWidth: minColumnWidth,
            fold: fold
        )
        var frames: [CGRect] = []
        frames.reserveCapacity(columns.count)
        // Where the next card in each column starts, including the space above it.
        var leadingY: CGFloat = 0
        var trailingY: CGFloat = 0
        var maxHeight: CGFloat = 0

        for (index, column) in columns.enumerated() {
            let frame: CGRect
            switch (metrics, column) {
            case let (metrics?, .leading):
                let cardWidth = metrics.leadingWidth
                frame = CGRect(x: 0, y: leadingY, width: cardWidth, height: heightOf(index, cardWidth))
                leadingY = frame.maxY + spacing
            case let (metrics?, .trailing):
                let cardWidth = metrics.trailingWidth
                frame = CGRect(
                    x: metrics.leadingWidth + metrics.gutter,
                    y: trailingY,
                    width: cardWidth,
                    height: heightOf(index, cardWidth)
                )
                trailingY = frame.maxY + spacing
            default:
                frame = CGRect(x: 0, y: max(leadingY, trailingY), width: width, height: heightOf(index, width))
                leadingY = frame.maxY + spacing
                trailingY = leadingY
            }
            if frame.maxY > maxHeight {
                maxHeight = frame.maxY
            }
            frames.append(frame)
        }
        return Arrangement(frames: frames, height: maxHeight)
    }
}

/// One column of cards that becomes two when the offered width allows it. Cards keep their state
/// across the change, and accessibility text sizes always use one column.
struct AdaptiveCardStack<Content: View>: View {
    private let spacing: CGFloat
    private let content: Content

    @State private var context = ColumnContext()
    @ScaledMetric private var minColumnWidth = CardMetrics.minColumnWidth
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    init(spacing: CGFloat, @ViewBuilder content: () -> Content) {
        self.spacing = spacing
        self.content = content()
    }

    var body: some View {
        Group(subviews: content) { cards in
            layout {
                ForEach(Array(cards.enumerated()), id: \.element.id) { index, card in
                    // VoiceOver reads by position, which would jump between columns.
                    card
                        .accessibilityElement(children: .contain)
                        .accessibilitySortPriority(Double(cards.count - index))
                }
            }
            .readColumnContext(into: $context)
        }
    }

    private var layout: AnyLayout {
        let fitsTwoColumns = ColumnMetrics.resolve(
            width: context.width,
            spacing: spacing,
            minColumnWidth: minColumnWidth,
            fold: context.verticalFold
        ) != nil
        guard fitsTwoColumns, !dynamicTypeSize.isAccessibilitySize else {
            return AnyLayout(VStackLayout(alignment: .leading, spacing: spacing))
        }
        return AnyLayout(
            TwoColumnLayout(spacing: spacing, minColumnWidth: minColumnWidth, fold: context.verticalFold)
        )
    }
}

enum CardMetrics {
    /// The narrowest column in which a forecast or resort card still reads well.
    static let minColumnWidth: CGFloat = 280
}
