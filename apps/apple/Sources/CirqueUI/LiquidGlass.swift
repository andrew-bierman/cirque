import SwiftUI

public extension View {
    @ViewBuilder
    func cirqueGlassCard(
        cornerRadius: CGFloat = 20,
        tint: Color? = nil,
        interactive: Bool = false
    ) -> some View {
        #if compiler(>=6.2)
        if #available(iOS 26.0, macOS 26.0, *) {
            self.glassEffect(
                cirqueGlassConfiguration(tint: tint, interactive: interactive),
                in: .rect(cornerRadius: cornerRadius)
            )
        } else {
            cirqueFallbackGlassCard(cornerRadius: cornerRadius, tint: tint)
        }
        #else
        cirqueFallbackGlassCard(cornerRadius: cornerRadius, tint: tint)
        #endif
    }

    @ViewBuilder
    func cirqueGlassCapsule(
        tint: Color? = nil,
        interactive: Bool = false
    ) -> some View {
        #if compiler(>=6.2)
        if #available(iOS 26.0, macOS 26.0, *) {
            self.glassEffect(
                cirqueGlassConfiguration(tint: tint, interactive: interactive),
                in: .capsule
            )
        } else {
            cirqueFallbackGlassCapsule(tint: tint)
        }
        #else
        cirqueFallbackGlassCapsule(tint: tint)
        #endif
    }

    @ViewBuilder
    func cirqueGlassButtonStyle(prominent: Bool = false) -> some View {
        #if compiler(>=6.2)
        if #available(iOS 26.0, macOS 26.0, *) {
            if prominent {
                self.buttonStyle(.glassProminent)
            } else {
                self.buttonStyle(.glass)
            }
        } else {
            cirqueFallbackButtonStyle(prominent: prominent)
        }
        #else
        cirqueFallbackButtonStyle(prominent: prominent)
        #endif
    }

    @ViewBuilder
    func cirqueLiquidTabBar() -> some View {
        #if os(iOS)
        #if compiler(>=6.2)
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

    private func cirqueFallbackGlassCard(cornerRadius: CGFloat, tint: Color?) -> some View {
        self
            .background {
                if let tint {
                    RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
                        .fill(tint.opacity(0.14))
                }
            }
            .background(
                .ultraThinMaterial,
                in: RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
            )
            .overlay {
                RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
                    .strokeBorder(cirqueSpecularBorderGradient(), lineWidth: 0.75)
            }
            .shadow(color: Color.black.opacity(0.07), radius: 14, y: 6)
    }

    private func cirqueFallbackGlassCapsule(tint: Color?) -> some View {
        self
            .background {
                if let tint {
                    Capsule()
                        .fill(tint.opacity(0.22))
                }
            }
            .background(.ultraThinMaterial, in: Capsule())
            .overlay {
                Capsule()
                    .strokeBorder(cirqueSpecularBorderGradient(), lineWidth: 0.75)
            }
    }

    @ViewBuilder
    private func cirqueFallbackButtonStyle(prominent: Bool) -> some View {
        if prominent {
            self.buttonStyle(.borderedProminent)
        } else {
            self.buttonStyle(.bordered)
        }
    }
}

@MainActor
public struct CirqueGlassGroup<Content: View>: View {
    private let spacing: CGFloat
    private let content: Content

    public init(
        spacing: CGFloat = 12,
        @ViewBuilder content: () -> Content
    ) {
        self.spacing = spacing
        self.content = content()
    }

    public var body: some View {
        #if compiler(>=6.2)
        if #available(iOS 26.0, macOS 26.0, *) {
            GlassEffectContainer(spacing: spacing) {
                content
            }
        } else {
            content
        }
        #else
        content
        #endif
    }
}

private func cirqueSpecularBorderGradient() -> LinearGradient {
    LinearGradient(
        colors: [Color.white.opacity(0.45), Color.white.opacity(0.08)],
        startPoint: .topLeading,
        endPoint: .bottomTrailing
    )
}

#if compiler(>=6.2)
@available(iOS 26.0, macOS 26.0, *)
private func cirqueGlassConfiguration(tint: Color?, interactive: Bool) -> Glass {
    var glass = Glass.regular
    if let tint {
        glass = glass.tint(tint)
    }
    if interactive {
        glass = glass.interactive()
    }
    return glass
}
#endif
