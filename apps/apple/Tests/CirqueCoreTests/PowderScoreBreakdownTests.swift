import Foundation
import Testing
@testable import CirqueCore

@Suite("Powder score breakdown")
struct PowderScoreBreakdownTests {
    @Test("decodes the reason sent by the API")
    func decodesReason() throws {
        let json = """
        {"summary":"Next 24 hours: held back by strong wind.","factors":[{"key":"wind","label":"Wind","points":-1.5,"maxPoints":0}]}
        """
        let breakdown = try JSONDecoder().decode(PowderScoreBreakdown.self, from: Data(json.utf8))
        #expect(breakdown.summary == "Next 24 hours: held back by strong wind.")
        #expect(breakdown.factors.first?.points == -1.5)
    }
}
