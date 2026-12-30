import SwiftUI
import XCTest
@testable import CirqueUI

@MainActor
final class WeatherAlertBannerTests: XCTestCase {
    private func makeAlert(
        id: String,
        event: String = "Winter Storm Warning",
        severityName: String = "Severe",
        tint: Color = .red,
        expiresLabel: String? = "Until Thu 5:00 PM"
    ) -> WeatherAlertRowData {
        WeatherAlertRowData(
            id: id,
            event: event,
            severityName: severityName,
            tint: tint,
            headline: "Heavy snow expected above 7,500 ft.",
            description: "Total snow accumulations 12 to 24 inches.",
            source: "NWS Salt Lake City",
            expiresLabel: expiresLabel
        )
    }

    func testEquatableIgnoresToggleClosureAndTracksAlertsAndExpansion() {
        let primary = makeAlert(id: "alert-1")
        let secondary = makeAlert(
            id: "alert-2",
            event: "Wind Advisory",
            severityName: "Moderate",
            tint: .orange,
            expiresLabel: nil
        )

        let collapsedA = WeatherAlertsBannerCard(alerts: [primary], isExpanded: false, onToggle: {})
        let collapsedB = WeatherAlertsBannerCard(alerts: [primary], isExpanded: false, onToggle: {})
        let expanded = WeatherAlertsBannerCard(alerts: [primary], isExpanded: true, onToggle: {})
        let multi = WeatherAlertsBannerCard(alerts: [primary, secondary], isExpanded: false, onToggle: {})

        XCTAssertEqual(collapsedA, collapsedB)
        XCTAssertNotEqual(collapsedA, expanded)
        XCTAssertNotEqual(collapsedA, multi)
        XCTAssertEqual(multi.alerts.count, 2)
    }
}
