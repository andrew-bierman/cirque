import SwiftUI

/// A fold crossing a view, reduced to the horizontal extent that column layouts need.
/// The vertical position is dropped on purpose: scrolling changes it on every frame.
struct FoldRegion: Equatable, Sendable {
    let minX: CGFloat
    let maxX: CGFloat
    let isVertical: Bool
    /// False while the display lies flat, when the fold does not get in the way of content.
    let isActive: Bool

    /// Inactive folds can report a zero-sized frame, which counts as neither vertical nor horizontal.
    init(frame: CGRect, margins: EdgeInsets = EdgeInsets(), isActive: Bool) {
        isVertical = frame.height > frame.width
        self.isActive = isActive
        // The margins only need to stay clear while the display is folded.
        minX = frame.minX - (isActive ? margins.leading : 0)
        maxX = frame.maxX + (isActive ? margins.trailing : 0)
    }
}

/// What a column layout knows about the space it was offered.
struct ColumnContext: Equatable, Sendable {
    var width: CGFloat = 0
    var folds: [FoldRegion] = []

    /// The fold that columns can line up with. A horizontal fold needs no change in scrolling content.
    var verticalFold: FoldRegion? {
        folds.first { $0.isVertical && $0.isActive } ?? folds.first { $0.isVertical }
    }
}

extension ColumnContext {
    init(proxy: GeometryProxy) {
        width = proxy.size.width
        // Reserved regions arrived in the 27.1 SDK; CI still builds with older ones.
        #if canImport(SwiftUI, _version: 8.1)
        if #available(iOS 27.1, macOS 27.1, *) {
            folds = proxy.reservedRegions(kind: .division, options: .includeInactive).map {
                FoldRegion(frame: $0.frame, margins: $0.margins, isActive: $0.isActive)
            }
        }
        #endif
    }
}

extension View {
    /// Fills the offered width and reports it, with any folds, in this view's own coordinates.
    func readColumnContext(into context: Binding<ColumnContext>) -> some View {
        // A zero minimum keeps columns sized for a wider window from holding the view at that width.
        frame(minWidth: 0, maxWidth: .infinity, alignment: .leading)
            .onGeometryChange(for: ColumnContext.self) { proxy in
                ColumnContext(proxy: proxy)
            } action: { newValue in
                context.wrappedValue = newValue
            }
    }
}
