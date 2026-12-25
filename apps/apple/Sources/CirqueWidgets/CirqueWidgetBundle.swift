import SwiftUI
import WidgetKit

@main
struct CirqueWidgetBundle: WidgetBundle {
    var body: some Widget {
        CirqueSnowWidget()
        #if os(iOS)
        StormLiveActivityWidget()
        #endif
    }
}
