import SwiftUI

public extension View {
    func cirqueGlassCard(cornerRadius: CGFloat = 16) -> some View {
        background(cirqueSystemGroupedCardColor)
            .clipShape(RoundedRectangle(cornerRadius: cornerRadius, style: .continuous))
    }

    @ViewBuilder
    func cirqueLiquidTabBar() -> some View {
        #if os(iOS)
        #if compiler(>=6.4)
        if #available(iOS 27.0, *) {
            self
                .tabBarMinimizeBehavior(.onScrollDown)
                .defaultTabBarPlacement(.sidebar)
        } else if #available(iOS 26.0, *) {
            self.tabBarMinimizeBehavior(.onScrollDown)
        } else {
            self
        }
        #elseif compiler(>=6.2)
        if #available(iOS 26.0, *) {
            self.tabBarMinimizeBehavior(.onScrollDown)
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

private var cirqueSystemGroupedCardColor: Color {
    #if os(iOS)
    Color(uiColor: .secondarySystemGroupedBackground)
    #else
    Color(nsColor: .controlBackgroundColor)
    #endif
}
