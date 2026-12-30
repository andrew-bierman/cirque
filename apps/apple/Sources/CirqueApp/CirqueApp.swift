import CirqueCore
import CirqueUI
import SwiftUI

@main
struct CirqueApp: App {
    #if os(macOS)
    /// Screenshot tour only (macOS Debug + `-CirqueScreenshotTour`); `nil` in normal use.
    private let screenshotWindowSize = ScreenshotLaunchOptions.current.windowSize
    @State private var commandRouter = CirqueCommandRouter()
    #endif

    var body: some Scene {
        WindowGroup {
            #if os(macOS)
            if let size = screenshotWindowSize {
                CirqueRootView(router: commandRouter)
                    .frame(width: CGFloat(size.width), height: CGFloat(size.height))
            } else {
                CirqueRootView(router: commandRouter)
            }
            #else
            CirqueRootView()
            #endif
        }
        #if os(macOS)
        .defaultSize(
            width: screenshotWindowSize.map { CGFloat($0.width) } ?? 1100,
            height: screenshotWindowSize.map { CGFloat($0.height) } ?? 760
        )
        .windowResizability(screenshotWindowSize == nil ? .automatic : .contentSize)
        .commands {
            CirqueMacCommands(router: commandRouter)
        }
        #endif
    }
}

#if os(macOS)
private struct CirqueMacCommands: Commands {
    let router: CirqueCommandRouter

    var body: some Commands {
        CommandMenu("Navigate") {
            Button("Storm Dashboard") {
                router.send(.selectSection(.dashboard))
            }
            .keyboardShortcut("1", modifiers: .command)

            Button("Resort Forecast") {
                router.send(.selectSection(.forecast))
            }
            .keyboardShortcut("2", modifiers: .command)

            Button("Resort Map") {
                router.send(.selectSection(.map))
            }
            .keyboardShortcut("3", modifiers: .command)

            Button("Resort Compare") {
                router.send(.selectSection(.compare))
            }
            .keyboardShortcut("4", modifiers: .command)

            Divider()

            Button("Powder Alerts") {
                router.send(.openAlerts)
            }
            .keyboardShortcut("a", modifiers: [.command, .shift])

            Button("Verification & Accuracy") {
                router.send(.openAccuracy)
            }
            .keyboardShortcut("v", modifiers: [.command, .shift])

            Divider()

            Button("Switch Units (US / SI)") {
                router.send(.toggleUnits)
            }
            .keyboardShortcut("u", modifiers: [.command, .shift])

            Button("Refresh All Data") {
                router.send(.refresh)
            }
            .keyboardShortcut("r", modifiers: [.command, .shift])
        }
    }
}
#endif
