import CirqueCore
import Foundation
import Testing

@Suite("Screenshot launch options")
struct ScreenshotLaunchOptionsTests {
    private func parse(_ args: [String]) -> ScreenshotLaunchOptions {
        ScreenshotLaunchOptions.parse(arguments: ["/Applications/Cirque.app/Contents/MacOS/Cirque"] + args)
    }

    @Test("Normal launch arguments are inactive")
    func inactiveByDefault() {
        #expect(parse([]) == .inactive)
        #expect(parse(["-NSDocumentRevisionsDebugMode", "YES"]) == .inactive)
        #expect(!parse(["-NSDocumentRevisionsDebugMode", "YES"]).isActive)
    }

    @Test("Other screenshot flags alone do not activate anything")
    func flagsWithoutTourAreIgnored() {
        let options = parse(["-CirqueScreenshotScreen", "map", "-CirqueScreenshotWindowSize", "1800x940",
                             "-CirqueScreenshotMarkerDir", "/x"])
        #expect(options == .inactive)
        #expect(options.windowSize == nil)
    }

    @Test("Defaults when only the tour is given")
    func defaults() {
        let options = parse(["-CirqueScreenshotTour", "all"])
        #expect(options.isActive)
        #expect(options.tour == [.forecast, .charts, .map, .compare, .accuracy])
        #expect(options.windowSize == nil)
        #expect(options.interval == 30)
        #expect(options.markerDirectory == nil)
        #expect(options.mapRegion == .wasatch)
    }

    @Test("Explicit order is kept, names are trimmed and case-folded, duplicates collapse")
    func order() {
        let options = parse(["-CirqueScreenshotTour", " Map, charts ,map,forecast"])
        #expect(options.tour == [.map, .charts, .forecast])
    }

    @Test("An unknown screen rejects the whole tour")
    func unknownScreen() {
        let options = parse(["-CirqueScreenshotTour", "forecast,dashbord,map"])
        #expect(!options.isActive)
        #expect(options.tour.isEmpty)
        #expect(options.diagnostics.first?.contains("dashbord") == true)
        #expect(!parse(["-CirqueScreenshotTour", "dashboard"]).isActive)
    }

    @Test("Window size parses and clamps")
    func windowSize() {
        #expect(parse(["-CirqueScreenshotTour", "map", "-CirqueScreenshotWindowSize", "1800x940"]).windowSize
            == .init(width: 1800, height: 940))
        let small = parse(["-CirqueScreenshotTour", "map", "-CirqueScreenshotWindowSize", "100x100"])
        #expect(small.windowSize == .init(width: 800, height: 600))
        let big = parse(["-CirqueScreenshotTour", "map", "-CirqueScreenshotWindowSize", "9000X9000"])
        #expect(big.windowSize == .init(width: 3840, height: 2400))
        let bad = parse(["-CirqueScreenshotTour", "map", "-CirqueScreenshotWindowSize", "wide"])
        #expect(bad.windowSize == nil)
        #expect(bad.isActive)
        #expect(!bad.diagnostics.isEmpty)
    }

    @Test("hold defaults to 3 seconds, clamps to 0...30 and ignores garbage")
    func hold() {
        #expect(parse(["-CirqueScreenshotTour", "map"]).hold == 3)
        #expect(parse(["-CirqueScreenshotTour", "map", "-CirqueScreenshotHold", "5"]).hold == 5)
        #expect(parse(["-CirqueScreenshotTour", "map", "-CirqueScreenshotHold", "0"]).hold == 0)
        #expect(parse(["-CirqueScreenshotTour", "map", "-CirqueScreenshotHold", "-4"]).hold == 0)
        #expect(parse(["-CirqueScreenshotTour", "map", "-CirqueScreenshotHold", "999"]).hold == 30)
        let bad = parse(["-CirqueScreenshotTour", "map", "-CirqueScreenshotHold", "long"])
        #expect(bad.hold == 3)
        #expect(bad.diagnostics.contains { $0.contains("malformed") })
        #expect(ScreenshotLaunchOptions.inactive.hold == 3)
    }

    @Test("Interval parses and clamps")
    func interval() {
        #expect(parse(["-CirqueScreenshotTour", "map", "-CirqueScreenshotInterval", "45"]).interval == 45)
        #expect(parse(["-CirqueScreenshotTour", "map", "-CirqueScreenshotInterval", "0"]).interval == 3)
        #expect(parse(["-CirqueScreenshotTour", "map", "-CirqueScreenshotInterval", "9999"]).interval == 120)
        #expect(parse(["-CirqueScreenshotTour", "map", "-CirqueScreenshotInterval", "soon"]).interval == 30)
    }

    @Test("Map span and center override the Wasatch default and are clamped")
    func mapCamera() {
        let options = parse(["-CirqueScreenshotTour", "map", "-CirqueScreenshotMapSpan", "0.2",
                             "-CirqueScreenshotMapCenter", "39.1,-106.4"])
        #expect(options.mapRegion == ScreenshotMapRegion(centerLatitude: 39.1, centerLongitude: -106.4, span: 0.2))
        #expect(parse(["-CirqueScreenshotTour", "map", "-CirqueScreenshotMapSpan", "0"]).mapSpan == 0.02)
        #expect(parse(["-CirqueScreenshotTour", "map", "-CirqueScreenshotMapSpan", "500"]).mapSpan == 60)
        #expect(parse(["-CirqueScreenshotTour", "map", "-CirqueScreenshotMapCenter", "99,0"]).mapCenter == nil)
    }

    @Test("Map region stays a valid MKCoordinateRegion")
    func regionValidated() {
        let polar = parse(["-CirqueScreenshotTour", "map", "-CirqueScreenshotMapSpan", "60",
                           "-CirqueScreenshotMapCenter", "85,10"]).mapRegion
        #expect(polar.span == 60)
        #expect(polar.centerLatitude + polar.span / 2 <= 90)
        let south = ScreenshotMapRegion(centerLatitude: -89, centerLongitude: 200, span: 500).validated()
        #expect(south.span == 60)
        #expect(south.centerLatitude - south.span / 2 >= -90)
        #expect(south.centerLongitude == 180)
        #expect(ScreenshotMapRegion.wasatch.validated() == .wasatch)
    }

    @Test("Empty, missing or all-blank tour values are inactive with a diagnostic")
    func emptyTour() {
        for args in [["-CirqueScreenshotTour"], ["-CirqueScreenshotTour", ""], ["-CirqueScreenshotTour", " , "]] {
            let options = parse(args)
            #expect(!options.isActive)
            #expect(!options.diagnostics.isEmpty)
        }
    }

    @Test("Marker directory pre-flight reports an unwritable path and accepts a writable one")
    func markerPreflight() {
        #expect(ScreenshotLaunchOptions.markerDirectoryProblem("/dev/null/cirque-markers")?.contains("not writable") == true)
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("cirque-pre-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: dir) }
        #expect(ScreenshotLaunchOptions.markerDirectoryProblem(dir.path) == nil)
    }

    @Test("Marker names follow tour order and are written with a timestamp")
    func markers() throws {
        let options = parse(["-CirqueScreenshotTour", "forecast,charts,map,compare,accuracy"])
        #expect(options.tour.map(ScreenshotLaunchOptions.markerFileName(for:))
            == ["forecast.ready", "charts.ready", "map.ready", "compare.ready", "accuracy.ready"])

        let base = FileManager.default.temporaryDirectory
            .appendingPathComponent("cirque-tour-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: base) }
        let dir = base.appendingPathComponent("nested").path
        let url = try ScreenshotLaunchOptions.writeMarker(for: .map, in: dir, at: Date(timeIntervalSince1970: 0))
        #expect(url.lastPathComponent == "map.ready")
        #expect(try String(contentsOf: url, encoding: .utf8) == "1970-01-01T00:00:00Z\n")
    }

    @Test("current is inactive when the test process has no tour flag")
    func currentInactive() {
        #expect(ScreenshotLaunchOptions.current == .inactive)
    }

    /// Projects the Wasatch resorts (coordinates from resorts.json) onto an assumed 1190x700 pt map
    /// (1440 pt window minus the sidebar) at the chosen span and checks that no pin chips overlap.
    /// The chip metrics below are copied from `ResortMapView.pinBadge` (inline padding and fonts,
    /// not shared constants, so they cannot be read from code); update both together.
    /// Non-compact chip (span < 1 deg): ~95x24 pt, the selected pin adds a ~23 pt name capsule above.
    @Test("Wasatch pins do not overlap at the tour's map span")
    func wasatchPinsDoNotOverlap() {
        let resorts: [(String, Double, Double)] = [
            ("alta", 40.5885, -111.638), ("snowbird", 40.5819, -111.6558),
            ("brighton", 40.598, -111.5832), ("solitude", 40.6199, -111.5919),
            ("park-city", 40.6514, -111.508), ("deer-valley", 40.6374, -111.4783),
        ]
        let region = ScreenshotMapRegion.wasatch
        let mapWidth = 1190.0, mapHeight = 700.0, chipWidth = 95.0, chipHeight = 24.0, nameHeight = 23.0
        let pointsPerLatDegree = mapHeight / region.span
        let pointsPerLonDegree = pointsPerLatDegree * cos(region.centerLatitude * .pi / 180)

        struct Rect { var x: Double, top: Double, bottom: Double }
        let rects = resorts.map { name, lat, lon -> (String, Rect) in
            let x = mapWidth / 2 + (lon - region.centerLongitude) * pointsPerLonDegree
            let y = mapHeight / 2 - (lat - region.centerLatitude) * pointsPerLatDegree
            let height = chipHeight + (name == "alta" ? nameHeight : 0) // Alta is the default selection
            return (name, Rect(x: x, top: y - height, bottom: y))
        }
        for (name, rect) in rects {
            #expect(rect.x - chipWidth / 2 > 0 && rect.x + chipWidth / 2 < mapWidth, "\(name) fits horizontally")
            #expect(rect.top > 0 && rect.bottom < mapHeight - 60, "\(name) fits vertically above the legend")
        }
        for (i, a) in rects.enumerated() {
            for b in rects[(i + 1)...] {
                let overlaps = abs(a.1.x - b.1.x) < chipWidth && a.1.top < b.1.bottom && b.1.top < a.1.bottom
                #expect(!overlaps, "\(a.0) and \(b.0) chips overlap")
            }
        }
    }
}
