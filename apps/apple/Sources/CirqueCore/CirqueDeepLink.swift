import Foundation

/// Links the widgets and Live Activity open in the app: `cirque://resort/<slug>`.
public enum CirqueDeepLink: Sendable, Equatable {
    case resort(slug: String)

    private static let scheme = "cirque"
    private static let resortHost = "resort"

    public init?(url: URL) {
        guard url.scheme?.lowercased() == Self.scheme,
              url.host()?.lowercased() == Self.resortHost else {
            return nil
        }
        let parts = url.pathComponents.filter { $0 != "/" }
        guard parts.count == 1, let slug = parts.first, Self.isValidSlug(slug) else {
            return nil
        }
        self = .resort(slug: slug)
    }

    /// Nil when the slug could not be parsed back, so a bad slug never becomes a dead link.
    public var url: URL? {
        switch self {
        case .resort(let slug):
            guard Self.isValidSlug(slug) else { return nil }
            return URL(string: "\(Self.scheme)://\(Self.resortHost)/\(slug)")
        }
    }

    /// Resort slugs are lowercase ASCII words joined by hyphens.
    private static func isValidSlug(_ slug: String) -> Bool {
        !slug.isEmpty && slug.utf8.allSatisfy { byte in
            (UInt8(ascii: "a")...UInt8(ascii: "z")).contains(byte)
                || (UInt8(ascii: "0")...UInt8(ascii: "9")).contains(byte)
                || byte == UInt8(ascii: "-")
        }
    }
}
