import SwiftUI

/// Selects the backing surface treatment for `CirqueGlassSurfaceModifier` based on OS support and Reduce Transparency.
public enum CirqueGlassSurfaceStyle: Sendable, Equatable {
    case liquidGlass
    case material
    case opaque

    public static func resolve(reduceTransparency: Bool, supportsLiquidGlass: Bool) -> Self {
        if reduceTransparency { return .opaque }
        return supportsLiquidGlass ? .liquidGlass : .material
    }
}

/// Applies native Liquid Glass on iOS 26 / macOS 26 / tvOS 26+ with `.regularMaterial` fallback on earlier releases
/// and a high-contrast opaque surface when Reduce Transparency is enabled.
public struct CirqueGlassSurfaceModifier<S: InsettableShape>: ViewModifier {
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency

    public let shape: S
    public let tint: Color?
    public let tintOpacity: Double
    public let isInteractive: Bool

    public init(
        in shape: S,
        tint: Color? = nil,
        tintOpacity: Double = 0.22,
        isInteractive: Bool = false
    ) {
        self.shape = shape
        self.tint = tint
        self.tintOpacity = tintOpacity
        self.isInteractive = isInteractive
    }

    public func body(content: Content) -> some View {
        #if os(iOS) || os(macOS) || os(tvOS)
        if #available(iOS 26.0, macOS 26.0, tvOS 26.0, *) {
            switch CirqueGlassSurfaceStyle.resolve(
                reduceTransparency: reduceTransparency,
                supportsLiquidGlass: true
            ) {
            case .liquidGlass:
                content.glassEffect(resolvedGlass, in: shape)
            case .material:
                fallbackSurface(content)
            case .opaque:
                opaqueSurface(content)
            }
        } else {
            switch CirqueGlassSurfaceStyle.resolve(
                reduceTransparency: reduceTransparency,
                supportsLiquidGlass: false
            ) {
            case .liquidGlass, .material:
                fallbackSurface(content)
            case .opaque:
                opaqueSurface(content)
            }
        }
        #else
        if reduceTransparency {
            opaqueSurface(content)
        } else {
            fallbackSurface(content)
        }
        #endif
    }

    #if os(iOS) || os(macOS) || os(tvOS)
    @available(iOS 26.0, macOS 26.0, tvOS 26.0, *)
    private var resolvedGlass: Glass {
        var glass: Glass = .regular
        if let tint {
            glass = glass.tint(tint.opacity(tintOpacity))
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
                .background(tint.opacity(min(tintOpacity, 0.85)), in: shape)
                .background(.regularMaterial, in: shape)
        } else {
            content.background(.regularMaterial, in: shape)
        }
    }

    @ViewBuilder
    private func opaqueSurface(_ content: Content) -> some View {
        let baseFill: Color = {
            #if os(macOS)
            Color(nsColor: .controlBackgroundColor)
            #elseif os(iOS)
            Color(uiColor: .secondarySystemGroupedBackground)
            #elseif os(tvOS)
            Color(uiColor: .darkGray)
            #else
            Color.secondary.opacity(0.22)
            #endif
        }()
        if let tint {
            content
                .background(tint.opacity(min(tintOpacity + 0.06, 0.90)), in: shape)
                .background(baseFill, in: shape)
                .overlay(shape.strokeBorder(tint.opacity(0.55), lineWidth: 1))
        } else {
            content
                .background(baseFill, in: shape)
                .overlay(shape.strokeBorder(Color.primary.opacity(0.18), lineWidth: 1))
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
        tintOpacity: Double = 0.22,
        interactive: Bool = false
    ) -> some View {
        modifier(
            CirqueGlassSurfaceModifier(
                in: shape,
                tint: tint,
                tintOpacity: tintOpacity,
                isInteractive: interactive
            )
        )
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
