import CirqueCore
import SwiftUI

@main
struct CirqueTVApp: App {
    @State private var store = ResortStore()

    var body: some Scene {
        WindowGroup {
            TVDashboardView(store: store)
                .task {
                    await store.loadInitialData()
                }
        }
    }
}
