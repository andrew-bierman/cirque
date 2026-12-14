import Foundation

/// Any JSON value supported inside a `json-render` element's `props` or `state`.
public enum JsonRenderValue: Codable, Sendable, Equatable {
    case string(String)
    case number(Double)
    case bool(Bool)
    case array([JsonRenderValue])
    case object([String: JsonRenderValue])
    case null

    public init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        if container.decodeNil() {
            self = .null
        } else if let boolValue = try? container.decode(Bool.self) {
            self = .bool(boolValue)
        } else if let numberValue = try? container.decode(Double.self) {
            self = .number(numberValue)
        } else if let stringValue = try? container.decode(String.self) {
            self = .string(stringValue)
        } else if let arrayValue = try? container.decode([JsonRenderValue].self) {
            self = .array(arrayValue)
        } else if let objectValue = try? container.decode([String: JsonRenderValue].self) {
            self = .object(objectValue)
        } else {
            throw DecodingError.dataCorruptedError(
                in: container,
                debugDescription: "Unsupported JSON value in JsonRenderValue",
            )
        }
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        switch self {
        case .string(let s): try container.encode(s)
        case .number(let n): try container.encode(n)
        case .bool(let b): try container.encode(b)
        case .array(let a): try container.encode(a)
        case .object(let o): try container.encode(o)
        case .null: try container.encodeNil()
        }
    }
}

/// A single flat UI element in a `json-render` specification.
public struct JsonRenderElement: Codable, Sendable, Equatable {
    public let type: String
    public let props: [String: JsonRenderValue]
    public let children: [String]?

    public init(type: String, props: [String: JsonRenderValue], children: [String]? = nil) {
        self.type = type
        self.props = props
        self.children = children
    }
}

/// Cross-platform `json-render` specification (`@cirque/ui-spec` wire contract).
public struct JsonRenderSpec: Codable, Sendable, Equatable {
    public let root: String
    public let elements: [String: JsonRenderElement]
    public let state: [String: JsonRenderValue]?

    public init(
        root: String,
        elements: [String: JsonRenderElement],
        state: [String: JsonRenderValue]? = nil,
    ) {
        self.root = root
        self.elements = elements
        self.state = state
    }
}
