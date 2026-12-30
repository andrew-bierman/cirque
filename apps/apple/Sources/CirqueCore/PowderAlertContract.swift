import Foundation

/// Swift mirror of `PowderAlertRuleSchema` and `evaluatePowderAlerts` in
/// `packages/contracts/src/powder-alerts.ts`.
///
/// This is the cross-surface wire rule (Web, Android, MCP). The Apple app's own
/// `PowderAlertRule` (UUID id, per-band matching) stays the in-app model; the two
/// convert through `PowderAlertRule(contract:)` and `PowderAlertRule.contractRule`.
public struct PowderAlertContractRule: Codable, Sendable, Equatable, Hashable, Identifiable {
    public var id: String
    /// `nil` watches every resort. Encoded as an explicit JSON `null`, as the contract requires.
    public var resortSlug: String?
    public var minSnow24hCm: Double
    public var minPowderScore: Double
    public var isEnabled: Bool

    public init(
        id: String,
        resortSlug: String? = nil,
        minSnow24hCm: Double = PowderAlertContract.defaultSnow24hCm,
        minPowderScore: Double = PowderAlertContract.defaultPowderScore,
        isEnabled: Bool = true
    ) {
        self.id = id
        self.resortSlug = resortSlug
        self.minSnow24hCm = minSnow24hCm
        self.minPowderScore = minPowderScore
        self.isEnabled = isEnabled
    }

    private enum CodingKeys: String, CodingKey {
        case id, resortSlug, minSnow24hCm, minPowderScore, isEnabled
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        id = try container.decode(String.self, forKey: .id)
        resortSlug = try container.decodeIfPresent(String.self, forKey: .resortSlug)
        minSnow24hCm = try container.decode(Double.self, forKey: .minSnow24hCm)
        minPowderScore = try container.decode(Double.self, forKey: .minPowderScore)
        isEnabled = try container.decode(Bool.self, forKey: .isEnabled)
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(id, forKey: .id)
        try container.encode(resortSlug, forKey: .resortSlug)
        try container.encode(minSnow24hCm, forKey: .minSnow24hCm)
        try container.encode(minPowderScore, forKey: .minPowderScore)
        try container.encode(isEnabled, forKey: .isEnabled)
    }

    /// Mirrors the contract schema constraints (see `PowderAlertContract` bounds).
    public var isValid: Bool {
        !id.isEmpty && id.utf16.count <= PowderAlertContract.maxIdLength
            && (resortSlug.map { !$0.isEmpty } ?? true)
            && minSnow24hCm.isFinite && minSnow24hCm >= PowderAlertContract.minSnow24hCm
            && minSnow24hCm <= PowderAlertContract.maxSnow24hCm
            && minPowderScore.isFinite
            && minPowderScore >= PowderAlertContract.minPowderScore
            && minPowderScore <= PowderAlertContract.maxPowderScore
    }
}

public enum PowderAlertContract: Sendable {
    public static let defaultSnow24hCm: Double = 15
    public static let defaultPowderScore: Double = 7.5

    // Bounds mirrored from packages/contracts/src/powder-alerts.ts. Re-sync here (and in
    // apps/mcp/src/powder-alerts.ts) whenever the contract's bounds change.
    public static let minSnow24hCm: Double = 0
    public static let maxSnow24hCm: Double = 200
    public static let maxRules = 20
    public static let maxIdLength = 64
    public static let minPowderScore: Double = 0
    public static let maxPowderScore: Double = 10

    /// Resorts whose mid-mountain 24h p50 snowfall and powder score both meet at least one
    /// enabled rule. Each resort appears once, snowiest first (ties by powder score).
    public static func evaluate(
        items: [CompareResortItem],
        rules: [PowderAlertContractRule]
    ) -> [CompareResortItem] {
        guard !items.isEmpty, !rules.isEmpty else { return [] }

        var globalRules: [PowderAlertContractRule] = []
        var rulesBySlug: [String: [PowderAlertContractRule]] = [:]
        for rule in rules where rule.isEnabled {
            if let slug = rule.resortSlug {
                rulesBySlug[slug, default: []].append(rule)
            } else {
                globalRules.append(rule)
            }
        }
        guard !globalRules.isEmpty || !rulesBySlug.isEmpty else { return [] }

        var matched: [(index: Int, item: CompareResortItem)] = []
        for (index, item) in items.enumerated() {
            let matchesGlobal = globalRules.contains {
                item.snow24h.p50Cm >= $0.minSnow24hCm && item.powderScore >= $0.minPowderScore
            }
            let matchesScoped = !matchesGlobal && (rulesBySlug[item.slug]?.contains {
                item.snow24h.p50Cm >= $0.minSnow24hCm && item.powderScore >= $0.minPowderScore
            } ?? false)
            if matchesGlobal || matchesScoped {
                matched.append((index: index, item: item))
            }
        }

        matched.sort { lhs, rhs in
            let (a, b) = (lhs.item, rhs.item)
            if a.snow24h.p50Cm != b.snow24h.p50Cm { return a.snow24h.p50Cm > b.snow24h.p50Cm }
            if a.powderScore != b.powderScore { return a.powderScore > b.powderScore }
            return lhs.index < rhs.index  // stable, like Array.prototype.sort
        }
        return matched.map(\.item)
    }

    /// Decodes a JSON array of rules, dropping corrupt entries (see `sanitized`; oversized snowfall is clamped to 200) and keeping the rest,
    /// and truncating to the first `maxRules`, like `migrateUserState` does on the contract side. Non-array input yields no rules.
    public static func decodeRules(from data: Data) -> [PowderAlertContractRule] {
        guard let boxes = try? JSONDecoder().decode([LossyPowderAlertRule].self, from: data) else {
            return []
        }
        return collectValidRules(boxes)
    }

    /// Reads the optional `powderAlertRules` field of a `UserStateV1` JSON object. States saved
    /// before powder alerts existed simply have no field and decode to `[]`.
    public static func decodeRules(inUserStateJSON data: Data) -> [PowderAlertContractRule] {
        guard let envelope = try? JSONDecoder().decode(UserStateRulesEnvelope.self, from: data),
              let boxes = envelope.powderAlertRules else {
            return []
        }
        return collectValidRules(boxes)
    }

    /// Lenient migration of one stored rule: a finite snowfall above `maxSnow24hCm` is clamped to it;
    /// negative or non-finite snowfall, out-of-range scores and bad ids are dropped (`nil`).
    /// Fresh input is validated strictly with `isValid` instead (no clamping).
    public static func sanitized(_ rule: PowderAlertContractRule) -> PowderAlertContractRule? {
        var rule = rule
        if rule.minSnow24hCm.isFinite && rule.minSnow24hCm > maxSnow24hCm {
            rule.minSnow24hCm = maxSnow24hCm
        }
        return rule.isValid ? rule : nil
    }

    private struct LossyPowderAlertRule: Decodable {
        let rule: PowderAlertContractRule?

        init(from decoder: Decoder) throws {
            self.rule = try? PowderAlertContractRule(from: decoder)
        }
    }

    private struct UserStateRulesEnvelope: Decodable {
        let powderAlertRules: [LossyPowderAlertRule]?
    }

    private static func collectValidRules(_ boxes: [LossyPowderAlertRule]) -> [PowderAlertContractRule] {
        var result: [PowderAlertContractRule] = []
        result.reserveCapacity(min(boxes.count, maxRules))
        for box in boxes {
            guard let raw = box.rule, let valid = sanitized(raw) else { continue }
            result.append(valid)
            if result.count == maxRules { break }
        }
        return result
    }
}

public extension PowderAlertRule {
    /// Adopts a contract rule. Contract rules always evaluate the mid-mountain band.
    /// Only UUID-shaped contract ids survive a round trip; any other id gets a fresh UUID.
    init(contract: PowderAlertContractRule) {
        self.init(
            id: UUID(uuidString: contract.id) ?? UUID(),
            resortSlug: contract.resortSlug,
            preferredBand: .mid,
            minSnow24hCm: contract.minSnow24hCm,
            minPowderScore: contract.minPowderScore,
            isEnabled: contract.isEnabled
        )
    }

    /// The contract form of this rule, or `nil` when it targets a band other than mid
    /// (the contract has no band, so such a rule cannot be represented faithfully).
    var contractRule: PowderAlertContractRule? {
        guard preferredBand == .mid else { return nil }
        return PowderAlertContractRule(
            id: id.uuidString,
            resortSlug: (resortSlug?.isEmpty ?? true) ? nil : resortSlug,
            minSnow24hCm: minSnow24hCm,
            minPowderScore: minPowderScore,
            isEnabled: isEnabled
        )
    }
}
