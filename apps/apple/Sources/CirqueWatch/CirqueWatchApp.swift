import CirqueCore
import SwiftUI

@main
struct CirqueWatchApp: App {
    @State private var store = ResortStore()

    var body: some Scene {
        WindowGroup {
            WatchDashboardView(store: store)
                .task {
                    await store.loadInitialData()
                }
        }
    }
}
