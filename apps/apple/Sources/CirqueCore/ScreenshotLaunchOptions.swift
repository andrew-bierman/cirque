import Foundation

/// The five Mac App Store pictures, in store order (`docs/app-store/screenshots/macos/01..05`).
public enum ScreenshotScreen: String, CaseIterable, Sendable {
    case forecast
    case charts
    case map
    case compare
    case accuracy
}

/// A map camera for the tour's map step (degrees).
public struct ScreenshotMapRegion: Equatable, Sendable {
    public let centerLatitude: Double
    public let centerLongitude: Double
    public let span: Double

    public init(centerLatitude: Double, centerLongitude: Double, span: Double) {
        self.centerLatitude = centerLatitude
        self.centerLongitude = centerLongitude
        self.span = span
    }

    /// A region that is always a valid `MKCoordinateRegion`: span within the sane range, and the
    /// latitude clamped so `center +- span / 2` stays inside +-90.
    public func validated() -> ScreenshotMapRegion {
        let span = min(max(span, ScreenshotLaunchOptions.mapSpanRange.lowerBound), ScreenshotLaunchOptions.mapSpanRange.upperBound)
        let limit = 90 - span / 2
        return ScreenshotMapRegion(
            centerLatitude: min(max(centerLatitude, -limit), limit),
            centerLongitude: min(max(centerLongitude, -180), 180),
            span: span
        )
    }

    /// Wasatch (Alta, Snowbird, Brighton, Solitude, Park City, Deer Valley). At 0.12 degrees of
    /// latitude on a ~1190x700 pt map the six pins are all in view and no two chips overlap
    /// (see `ScreenshotLaunchOptionsTests.wasatchPinsDoNotOverlap`). Past ~0.2 degrees Alta and
    /// Snowbird collide.
    public static let wasatch = ScreenshotMapRegion(centerLatitude: 40.61, centerLongitude: -111.58, span: 0.12)
}

/// Screenshot-only launch options, parsed from launch arguments.
///
/// Inactive unless `-CirqueScreenshotTour` is present and valid. Every other flag is ignored
/// without it, so normal argv (`-NSDocumentRevisionsDebugMode YES`, ...) yields `.inactive`.
public struct ScreenshotLaunchOptions: Equatable, Sendable {
    public static let tourFlag = "-CirqueScreenshotTour"
    public static let windowSizeFlag = "-CirqueScreenshotWindowSize"
    public static let intervalFlag = "-CirqueScreenshotInterval"
    public static let markerDirFlag = "-CirqueScreenshotMarkerDir"
    public static let mapSpanFlag = "-CirqueScreenshotMapSpan"
    public static let mapCenterFlag = "-CirqueScreenshotMapCenter"
    public static let holdFlag = "-CirqueScreenshotHold"

    public static let defaultInterval: TimeInterval = 30
    public static let intervalRange: ClosedRange<TimeInterval> = 3...120
    /// Seconds the app keeps a screen up after writing its marker, so a capture taken right after
    /// the marker can never see the next screen.
    public static let defaultHold: TimeInterval = 3
    public static let holdRange: ClosedRange<TimeInterval> = 0...30
    public static let windowWidthRange: ClosedRange<Int> = 800...3840
    public static let windowHeightRange: ClosedRange<Int> = 600...2400
    public static let mapSpanRange: ClosedRange<Double> = 0.02...60

    public struct WindowSize: Equatable, Sendable {
        public let width: Int
        public let height: Int

        public init(width: Int, height: Int) {
            self.width = width
            self.height = height
        }
    }

    public let tour: [ScreenshotScreen]
    public let windowSize: WindowSize?
    public let interval: TimeInterval
    public let markerDirectory: String?
    public let hold: TimeInterval
    public let mapSpan: Double?
    public let mapCenter: (latitude: Double, longitude: Double)?
    /// Human-readable reasons something was rejected or clamped, for stderr.
    public let diagnostics: [String]

    public init(
        tour: [ScreenshotScreen], windowSize: WindowSize?, interval: TimeInterval, markerDirectory: String?,
        hold: TimeInterval = ScreenshotLaunchOptions.defaultHold,
        mapSpan: Double?, mapCenter: (latitude: Double, longitude: Double)?, diagnostics: [String]
    ) {
        self.tour = tour
        self.windowSize = windowSize
        self.interval = interval
        self.markerDirectory = markerDirectory
        self.hold = hold
        self.mapSpan = mapSpan
        self.mapCenter = mapCenter
        self.diagnostics = diagnostics
    }

    public var isActive: Bool { !tour.isEmpty }

    public static let inactive = ScreenshotLaunchOptions(
        tour: [], windowSize: nil, interval: defaultInterval, markerDirectory: nil,
        mapSpan: nil, mapCenter: nil, diagnostics: []
    )

    /// Camera for the map step: flags override the Wasatch default.
    public var mapRegion: ScreenshotMapRegion {
        let base = ScreenshotMapRegion.wasatch
        return ScreenshotMapRegion(
            centerLatitude: mapCenter?.latitude ?? base.centerLatitude,
            centerLongitude: mapCenter?.longitude ?? base.centerLongitude,
            span: mapSpan ?? base.span
        ).validated()
    }

    /// Pre-flight for the marker directory: nil when writable, else a message. A signed Debug
    /// build is sandboxed and cannot write outside its container, which would leave a runner
    /// waiting forever for `<screen>.ready`.
    public static func markerDirectoryProblem(_ directory: String) -> String? {
        let dir = URL(fileURLWithPath: directory, isDirectory: true)
        let probe = dir.appendingPathComponent(".cirque-tour-probe")
        do {
            try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            try Data().write(to: probe)
            try? FileManager.default.removeItem(at: probe)
            return nil
        } catch {
            return "marker directory \(directory) is not writable (\(error.localizedDescription)); "
                + "use an unsigned Debug build (CODE_SIGNING_ALLOWED=NO) or a directory inside the app container"
        }
    }

    /// Marker file for a screen, e.g. `map.ready`.
    public static func markerFileName(for screen: ScreenshotScreen) -> String {
        "\(screen.rawValue).ready"
    }

    /// Writes `<dir>/<screen>.ready` containing an ISO-8601 timestamp. Creates the directory.
    @discardableResult
    public static func writeMarker(for screen: ScreenshotScreen, in directory: String, at date: Date = Date()) throws -> URL {
        let dir = URL(fileURLWithPath: directory, isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let url = dir.appendingPathComponent(markerFileName(for: screen))
        let stamp = ISO8601DateFormatter().string(from: date) + "\n"
        try stamp.write(to: url, atomically: true, encoding: .utf8)
        return url
    }

    /// The options for this process. Compiled in only for macOS Debug builds (the build the
    /// repo's screenshot tooling uses); Release and other platforms always get `.inactive`.
    public static var current: ScreenshotLaunchOptions {
        #if DEBUG && os(macOS)
        return parse(arguments: ProcessInfo.processInfo.arguments)
        #else
        return .inactive
        #endif
    }

    private static func inactive(diagnostic: String) -> ScreenshotLaunchOptions {
        ScreenshotLaunchOptions(
            tour: [], windowSize: nil, interval: defaultInterval, markerDirectory: nil,
            mapSpan: nil, mapCenter: nil, diagnostics: [diagnostic]
        )
    }

    public static func parse(arguments: [String]) -> ScreenshotLaunchOptions {
        func value(_ flag: String) -> String? {
            guard let idx = arguments.firstIndex(of: flag), arguments.indices.contains(idx + 1) else { return nil }
            return arguments[idx + 1]
        }

        guard arguments.contains(tourFlag) else { return .inactive }
        guard let rawTour = value(tourFlag) else {
            return inactive(diagnostic: "\(tourFlag) given without a value")
        }
        var notes: [String] = []

        let names = rawTour.split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces).lowercased() }
        var tour: [ScreenshotScreen] = []
        for name in names where !name.isEmpty {
            if name == "all" {
                tour.append(contentsOf: ScreenshotScreen.allCases)
            } else if let screen = ScreenshotScreen(rawValue: name) {
                tour.append(screen)
            } else {
                // One bad name rejects the whole tour: a typo must not silently drop a picture.
                return inactive(diagnostic: "unknown screen '\(name)' in \(tourFlag); expected \(ScreenshotScreen.allCases.map(\.rawValue).joined(separator: ","))")
            }
        }
        var seen = Set<ScreenshotScreen>()
        tour = tour.filter { seen.insert($0).inserted }
        guard !tour.isEmpty else { return inactive(diagnostic: "\(tourFlag) '\(rawTour)' names no screens") }

        var windowSize: WindowSize?
        if let raw = value(windowSizeFlag) {
            let parts = raw.lowercased().split(separator: "x").map { Int($0.trimmingCharacters(in: .whitespaces)) }
            if parts.count == 2, let w = parts[0], let h = parts[1] {
                let cw = min(max(w, windowWidthRange.lowerBound), windowWidthRange.upperBound)
                let ch = min(max(h, windowHeightRange.lowerBound), windowHeightRange.upperBound)
                if cw != w || ch != h { notes.append("window size \(raw) clamped to \(cw)x\(ch)") }
                windowSize = WindowSize(width: cw, height: ch)
            } else {
                notes.append("ignored malformed \(windowSizeFlag) '\(raw)' (expected WxH)")
            }
        }

        var interval = defaultInterval
        if let raw = value(intervalFlag) {
            if let seconds = Double(raw), seconds.isFinite {
                interval = min(max(seconds, intervalRange.lowerBound), intervalRange.upperBound)
                if interval != seconds { notes.append("interval \(raw) clamped to \(interval)") }
            } else {
                notes.append("ignored malformed \(intervalFlag) '\(raw)'")
            }
        }

        var hold = defaultHold
        if let raw = value(holdFlag) {
            if let seconds = Double(raw), seconds.isFinite {
                hold = min(max(seconds, holdRange.lowerBound), holdRange.upperBound)
                if hold != seconds { notes.append("hold \(raw) clamped to \(hold)") }
            } else {
                notes.append("ignored malformed \(holdFlag) '\(raw)'")
            }
        }

        var mapSpan: Double?
        if let raw = value(mapSpanFlag) {
            if let degrees = Double(raw), degrees.isFinite {
                mapSpan = min(max(degrees, mapSpanRange.lowerBound), mapSpanRange.upperBound)
            } else {
                notes.append("ignored malformed \(mapSpanFlag) '\(raw)'")
            }
        }

        var mapCenter: (latitude: Double, longitude: Double)?
        if let raw = value(mapCenterFlag) {
            let parts = raw.split(separator: ",").map { Double($0.trimmingCharacters(in: .whitespaces)) }
            if parts.count == 2, let lat = parts[0], let lon = parts[1],
               (-85.0...85.0).contains(lat), (-180.0...180.0).contains(lon) {
                mapCenter = (lat, lon)
            } else {
                notes.append("ignored malformed \(mapCenterFlag) '\(raw)' (expected lat,lon)")
            }
        }

        let dir = value(markerDirFlag).flatMap { $0.isEmpty ? nil : $0 }
        return ScreenshotLaunchOptions(
            tour: tour, windowSize: windowSize, interval: interval, markerDirectory: dir,
            hold: hold, mapSpan: mapSpan, mapCenter: mapCenter, diagnostics: notes
        )
    }

    public static func == (lhs: ScreenshotLaunchOptions, rhs: ScreenshotLaunchOptions) -> Bool {
        lhs.tour == rhs.tour && lhs.windowSize == rhs.windowSize && lhs.interval == rhs.interval && lhs.hold == rhs.hold
            && lhs.markerDirectory == rhs.markerDirectory && lhs.mapSpan == rhs.mapSpan
            && lhs.mapCenter?.latitude == rhs.mapCenter?.latitude
            && lhs.mapCenter?.longitude == rhs.mapCenter?.longitude
            && lhs.diagnostics == rhs.diagnostics
    }
}
