#if os(macOS)
import AppKit
import SwiftUI
import XCTest
@testable import CirqueUI

/// Hosts the real stack and resizes it, to check what the pure layout tests cannot.
@MainActor
final class AdaptiveCardStackTests: XCTestCase {
    private final class Probe {
        var frames: [String: CGRect] = [:]
        var identities: [String: Set<UUID>] = [:]
    }

    private struct Card: View {
        let name: String
        let probe: Probe
        @State private var identity = UUID()

        var body: some View {
            Color.clear
                .frame(height: 50)
                .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { frame in
                    probe.frames[name] = frame
                    probe.identities[name, default: []].insert(identity)
                }
        }
    }

    private func stack(_ probe: Probe) -> some View {
        AdaptiveCardStack(spacing: 20) {
            Card(name: "header", probe: probe)
            Card(name: "first", probe: probe).column(.leading)
            Card(name: "second", probe: probe).column(.trailing)
        }
        .frame(maxHeight: .infinity, alignment: .top)
    }

    private func resize(_ window: NSWindow, to width: CGFloat) {
        window.setContentSize(NSSize(width: width, height: 600))
        window.contentView?.layoutSubtreeIfNeeded()
        RunLoop.main.run(until: Date().addingTimeInterval(0.3))
    }

    private func host(_ view: some View) -> NSWindow {
        let window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 400, height: 600),
            styleMask: [.borderless],
            backing: .buffered,
            defer: false
        )
        window.isReleasedWhenClosed = false
        let hosting = NSHostingView(rootView: view)
        hosting.sizingOptions = []
        window.contentView = hosting
        return window
    }

    func testReflowsBothWaysAndKeepsCardState() throws {
        let probe = Probe()
        let window = host(stack(probe))
        defer { window.close() }

        resize(window, to: 400)
        XCTAssertEqual(probe.frames["first"]?.width, 400)
        XCTAssertEqual(probe.frames["second"]?.width, 400)

        resize(window, to: 700)
        let first = try XCTUnwrap(probe.frames["first"])
        let second = try XCTUnwrap(probe.frames["second"])
        XCTAssertEqual(probe.frames["header"]?.width, 700)
        XCTAssertEqual(first.width, 340)
        XCTAssertEqual(second.minX, 360)
        XCTAssertEqual(first.minY, second.minY)

        resize(window, to: 400)
        XCTAssertEqual(probe.frames["second"]?.width, 400)
        for (name, identities) in probe.identities {
            XCTAssertEqual(identities.count, 1, "\(name) should keep its state while the columns change")
        }
    }

    func testAccessibilityTextSizesKeepOneColumn() {
        let probe = Probe()
        let window = host(stack(probe).environment(\.dynamicTypeSize, .accessibility1))
        defer { window.close() }

        resize(window, to: 1400)
        XCTAssertEqual(probe.frames["first"]?.width, 1400)
        XCTAssertEqual(probe.frames["second"]?.width, 1400)
    }

    func testGridShrinksWithItsWindow() {
        let probe = Probe()
        let window = host(
            AdaptiveCardGrid(spacing: 20) {
                ForEach(["a", "b", "c"], id: \.self) { Card(name: $0, probe: probe) }
            }
            .frame(maxHeight: .infinity, alignment: .top)
        )
        defer { window.close() }

        resize(window, to: 900)
        XCTAssertEqual(probe.frames["c"]?.minX ?? 0, 613, accuracy: 1)
        resize(window, to: 400)
        XCTAssertEqual(probe.frames["c"]?.width, 400)
    }
}
#endif
