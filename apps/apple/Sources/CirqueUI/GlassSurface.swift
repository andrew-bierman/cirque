import SwiftUI

/// Applies native Liquid Glass on iOS 26 / macOS 26 / tvOS 26+ with a `.regularMaterial` fallback on earlier releases.
public struct CirqueGlassSurfaceModifier<S: InsettableShape>: ViewModifier {
    public let shape: S
    public let tint: Color?
    public let isInteractive: Bool

    public init(in shape: S, tint: Color? = nil, isInteractive: Bool = false) {
        self.shape = shape
        self.tint = tint
        self.isInteractive = isInteractive
    }

    public func body(content: Content) -> some View {
        #if os(iOS) || os(macOS) || os(tvOS)
        if #available(iOS 26.0, macOS 26.0, tvOS 26.0, *) {
            content.glassEffect(resolvedGlass, in: shape)
        } else {
            fallbackSurface(content)
        }
        #else
        fallbackSurface(content)
        #endif
    }

    #if os(iOS) || os(macOS) || os(tvOS)
    @available(iOS 26.0, macOS 26.0, tvOS 26.0, *)
    private var resolvedGlass: Glass {
        var glass: Glass = .regular
        if let tint {
            glass = glass.tint(tint)
        }
        if isInteractive {
            glass = glass.interactive()
        }
        return glass
    }
    #endif

    @ViewBuilder
    private func fallbackSurface(_ content: Content) -> some View {
        if let tint {
            content
                .background(tint.opacity(0.18), in: shape)
                .background(.regularMaterial, in: shape)
        } else {
            content.background(.regularMaterial, in: shape)
        }
    }
}

/// Groups sibling Liquid Glass surfaces into a `GlassEffectContainer` on iOS 26 / macOS 26 / tvOS 26+.
public struct CirqueGlassContainer<Content: View>: View {
    public let spacing: CGFloat
    private let content: Content

    public init(spacing: CGFloat = 8, @ViewBuilder content: () -> Content) {
        self.spacing = spacing
        self.content = content()
    }

    public var body: some View {
        #if os(iOS) || os(macOS) || os(tvOS)
        if #available(iOS 26.0, macOS 26.0, tvOS 26.0, *) {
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

public extension View {
    func cirqueGlassSurface<S: InsettableShape>(
        in shape: S,
        tint: Color? = nil,
        interactive: Bool = false
    ) -> some View {
        modifier(CirqueGlassSurfaceModifier(in: shape, tint: tint, isInteractive: interactive))
    }

    @ViewBuilder
    func cirqueGlassButtonStyle(prominent: Bool = false) -> some View {
        #if os(iOS) || os(macOS) || os(tvOS)
        if #available(iOS 26.0, macOS 26.0, tvOS 26.0, *) {
            if prominent {
                self.buttonStyle(.glassProminent)
            } else {
                self.buttonStyle(.glass)
            }
        } else if prominent {
            self.buttonStyle(.borderedProminent)
        } else {
            self.buttonStyle(.bordered)
        }
        #else
        if prominent {
            self.buttonStyle(.borderedProminent)
        } else {
            self.buttonStyle(.bordered)
        }
        #endif
    }
}
