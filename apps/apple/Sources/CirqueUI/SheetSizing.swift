import SwiftUI

extension View {
    /// Sizes a sheet as a form on iPad and unfolded iPhone Duo, so it floats at a readable width
    /// instead of stretching across the whole display. On compact iPhone sheets are unchanged,
    /// and macOS sheets keep their explicit frame.
    func cirqueFormSheet() -> some View {
        #if os(iOS)
        presentationSizing(.form)
        #else
        self
        #endif
    }
}
