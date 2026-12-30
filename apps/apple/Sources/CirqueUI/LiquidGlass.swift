import SwiftUI

/// Centralizes Reduce Motion animation gating so interactive transitions degrade cleanly for accessibility.
public enum CirqueMotionPolicy: Sendable, Equatable {
    public static func shouldAnimate(reduceMotion: Bool) -> Bool {
        !reduceMotion
    }
}

/// Applies numeric text content transitions with `.snappy` animation when Reduce Motion is disabled.
public struct CirqueNumericTransitionModifier<V: Equatable>: ViewModifier {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    public let value: V

    public init(value: V) {
        self.value = value
    }

    public func body(content: Content) -> some View {
        if CirqueMotionPolicy.shouldAnimate(reduceMotion: reduceMotion) {
            content
                .contentTransition(.numericText())
                .animation(.snappy, value: value)
        } else {
            content
        }
    }
}

public extension View {
    func cirqueNumericTransition<V: Equatable>(value: V) -> some View {
        modifier(CirqueNumericTransitionModifier(value: value))
    }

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
