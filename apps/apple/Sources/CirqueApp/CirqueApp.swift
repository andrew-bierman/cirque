import CirqueCore
import CirqueUI
import SwiftUI

@main
struct CirqueApp: App {
    #if os(macOS)
    /// Screenshot tour only (macOS Debug + `-CirqueScreenshotTour`); `nil` in normal use.
    private let screenshotWindowSize = ScreenshotLaunchOptions.current.windowSize
    #endif

    var body: some Scene {
        WindowGroup {
            #if os(macOS)
            if let size = screenshotWindowSize {
                CirqueRootView().frame(width: CGFloat(size.width), height: CGFloat(size.height))
            } else {
                CirqueRootView()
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
        #endif
    }
}
