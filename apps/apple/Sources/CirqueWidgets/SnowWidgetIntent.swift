import AppIntents
import CirqueCore
import WidgetKit

struct SnowWidgetResortEntity: AppEntity {
    static var typeDisplayRepresentation: TypeDisplayRepresentation {
        TypeDisplayRepresentation(name: "Resort")
    }

    static let defaultQuery = SnowWidgetResortQuery()

    let id: String
    let name: String
    let region: String

    var displayRepresentation: DisplayRepresentation {
        DisplayRepresentation(title: "\(name)", subtitle: "\(region)")
    }

    init(_ resort: SnowWidgetResort) {
        id = resort.slug
        name = resort.name
        region = resort.region
    }

    var resort: SnowWidgetResort {
        SnowWidgetResort(slug: id, name: name, region: region)
    }
}

struct SnowWidgetResortQuery: EntityStringQuery {
    private static let catalog = SnowWidgetCatalog()

    func entities(for identifiers: [String]) async throws -> [SnowWidgetResortEntity] {
        await Self.catalog.resorts(for: identifiers).map(SnowWidgetResortEntity.init)
    }

    func entities(matching string: String) async throws -> [SnowWidgetResortEntity] {
        await Self.catalog.resorts(matching: string).map(SnowWidgetResortEntity.init)
    }

    func suggestedEntities() async throws -> [SnowWidgetResortEntity] {
        await Self.catalog.resorts().map(SnowWidgetResortEntity.init)
    }

    func defaultResult() async -> SnowWidgetResortEntity? {
        SnowWidgetResortEntity(.fallback)
    }
}

enum SnowWidgetBandOption: String, AppEnum {
    case base
    case mid
    case summit

    static var typeDisplayRepresentation: TypeDisplayRepresentation {
        TypeDisplayRepresentation(name: "Elevation")
    }

    static let caseDisplayRepresentations: [SnowWidgetBandOption: DisplayRepresentation] = [
        .base: "Base",
        .mid: "Mid",
        .summit: "Summit"
    ]

    var key: ElevationBandKey {
        switch self {
        case .base: .base
        case .mid: .mid
        case .summit: .summit
        }
    }
}

enum SnowWidgetUnitsOption: String, AppEnum {
    case automatic
    case imperial
    case metric

    static var typeDisplayRepresentation: TypeDisplayRepresentation {
        TypeDisplayRepresentation(name: "Units")
    }

    static let caseDisplayRepresentations: [SnowWidgetUnitsOption: DisplayRepresentation] = [
        .automatic: "Automatic",
        .imperial: "Imperial",
        .metric: "Metric"
    ]

    var units: SnowWidgetUnits {
        switch self {
        case .automatic: .automatic
        case .imperial: .imperial
        case .metric: .metric
        }
    }
}

struct SnowWidgetConfigurationIntent: WidgetConfigurationIntent {
    static var title: LocalizedStringResource { "Snow Report" }
    static var description: IntentDescription { "Choose the resort, elevation and units to show." }

    /// Nil for widgets installed before the widget was configurable.
    @Parameter(title: "Resort")
    var resort: SnowWidgetResortEntity?

    @Parameter(title: "Elevation", default: .mid)
    var band: SnowWidgetBandOption

    @Parameter(title: "Units", default: .automatic)
    var units: SnowWidgetUnitsOption

    init() {}

    init(resort: SnowWidgetResort) {
        self.resort = SnowWidgetResortEntity(resort)
    }

    var request: SnowWidgetRequest {
        SnowWidgetRequest(
            resort: resort?.resort ?? .fallback,
            band: band.key,
            unitSystem: units.units.resolved()
        )
    }
}
