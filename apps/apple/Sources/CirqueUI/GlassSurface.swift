import SwiftUI

/// Applies native Liquid Glass on iOS 26 / macOS 26 / tvOS 26+ with a `.regularMaterial` fallback on earlier releases.
public struct CirqueGlassSurfaceModifier<S: InsettableShape>: ViewModifier {
    public let shape: S
    public let isInteractive: Bool

    public init(in shape: S, isInteractive: Bool = false) {
        self.shape = shape
        self.isInteractive = isInteractive
    }

    public func body(content: Content) -> some View {
        #if os(iOS) || os(macOS) || os(tvOS)
        if #available(iOS 26.0, macOS 26.0, tvOS 26.0, *) {
            content.glassEffect(isInteractive ? .regular.interactive() : .regular, in: shape)
        } else {
            content.background(.regularMaterial, in: shape)
        }
        #else
        content.background(.regularMaterial, in: shape)
        #endif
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
    func cirqueGlassSurface<S: InsettableShape>(in shape: S, interactive: Bool = false) -> some View {
        modifier(CirqueGlassSurfaceModifier(in: shape, isInteractive: interactive))
    }
}
