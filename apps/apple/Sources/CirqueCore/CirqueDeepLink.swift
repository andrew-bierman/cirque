import Foundation

/// Links the widgets and Live Activity open in the app: `cirque://resort/<slug>`.
public enum CirqueDeepLink: Sendable, Equatable {
    case resort(slug: String)

    private static let scheme = "cirque"
    private static let resortHost = "resort"

    public init?(url: URL) {
        guard let scheme = url.scheme,
              Self.equalsASCIILowercase(scheme, Self.scheme),
              let host = url.host(),
              Self.equalsASCIILowercase(host, Self.resortHost) else {
            return nil
        }
        var slug: String?
        for component in url.pathComponents where component != "/" {
            guard slug == nil else { return nil }
            slug = component
        }
        guard let slug, Self.isValidSlug(slug) else {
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

    private static func equalsASCIILowercase(_ value: String, _ lowercaseASCII: String) -> Bool {
        let lhs = value.utf8
        let rhs = lowercaseASCII.utf8
        guard lhs.count == rhs.count else { return false }
        for (a, b) in zip(lhs, rhs) {
            let lowered = (a >= UInt8(ascii: "A") && a <= UInt8(ascii: "Z")) ? (a | 0x20) : a
            if lowered != b { return false }
        }
        return true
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
