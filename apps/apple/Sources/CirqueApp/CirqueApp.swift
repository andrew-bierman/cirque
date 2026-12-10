import CirqueCore
import CirqueUI
import SwiftUI

@main
struct CirqueApp: App {
    var body: some Scene {
        WindowGroup {
            CirqueRootView()
        }
        #if os(macOS)
        .defaultSize(width: 1100, height: 760)
        #endif
    }
}
