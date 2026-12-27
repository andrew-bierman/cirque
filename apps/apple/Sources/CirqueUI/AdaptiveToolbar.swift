import SwiftUI

extension ToolbarItemPlacement {
    /// Keeps a screen's primary action pinned at the trailing edge (or vertical-bar anchor)
    /// on iOS 27+, falling back to `.topBarTrailing` on earlier iOS and `.automatic` on macOS.
    static var cirquePinnedTrailing: ToolbarItemPlacement {
        #if os(iOS)
        #if compiler(>=6.4)
        if #available(iOS 27.0, *) {
            return .topBarPinnedTrailing
        }
        #endif
        return .topBarTrailing
        #else
        return .automatic
        #endif
    }
}

extension View {
    /// Favors top-level tab destinations when a vertical bar has to compress on iPhone Duo.
    @ViewBuilder
    func cirquePrefersTabBarInVerticalBar() -> some View {
        #if os(iOS)
        #if canImport(SwiftUI, _version: 8.1)
        if #available(iOS 27.1, *) {
            toolbarVerticalCompressionBehavior(.prefersTabBar)
        } else {
            self
        }
        #else
        self
        #endif
        #else
        self
        #endif
    }

    /// Disables the vertical bar for sheets with a lone dismiss action, where reserving a
    /// dedicated vertical column would cost more space than it saves.
    @ViewBuilder
    func cirqueToolbarVerticalBehaviorDisabled(_ isDisabled: Bool = true) -> some View {
        #if os(iOS)
        #if canImport(SwiftUI, _version: 8.1)
        if #available(iOS 27.1, *) {
            toolbarVerticalBehavior(isDisabled ? .disabled : .automatic)
        } else {
            self
        }
        #else
        self
        #endif
        #else
        self
        #endif
    }
}
