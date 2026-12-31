import Foundation

// MARK: - Resorts & Elevation Bands

public enum ElevationBandKey: String, Codable, Sendable, Equatable, Hashable, CaseIterable, Identifiable {
    case base
    case mid
    case summit

    public var id: String { rawValue }

    public var title: String {
        switch self {
        case .base: "Base"
        case .mid: "Mid"
        case .summit: "Summit"
        }
    }
}

public struct ElevationBand: Codable, Sendable, Equatable, Hashable {
    public let key: ElevationBandKey
    public let label: String
    public let elevationM: Double
    public let elevationFt: Double
    public let aspectDeg: Double?
    public let slopeDeg: Double?

    public init(
        key: ElevationBandKey,
        label: String,
        elevationM: Double,
        elevationFt: Double,
        aspectDeg: Double? = nil,
        slopeDeg: Double? = nil
    ) {
        self.key = key
        self.label = label
        self.elevationM = elevationM
        self.elevationFt = elevationFt
        self.aspectDeg = aspectDeg
        self.slopeDeg = slopeDeg
    }
}

public enum StationNetwork: String, Codable, Sendable, Equatable, Hashable, CaseIterable {
    case snotel = "SNOTEL"
    case mesowest = "MESOWEST"
    case ghcn = "GHCN"
    case slf = "SLF"
    case other = "OTHER"
}

public struct StationRef: Codable, Sendable, Equatable, Hashable, Identifiable {
    public let network: StationNetwork
    public let stationId: String
    public let name: String
    public let elevationM: Double
    public let latitude: Double
    public let longitude: Double

    public var id: String { stationId }

    public init(
        network: StationNetwork,
        stationId: String,
        name: String,
        elevationM: Double,
        latitude: Double,
        longitude: Double
    ) {
        self.network = network
        self.stationId = stationId
        self.name = name
        self.elevationM = elevationM
        self.latitude = latitude
        self.longitude = longitude
    }
}

public struct ResortBands: Codable, Sendable, Equatable, Hashable {
    public let base: ElevationBand
    public let mid: ElevationBand
    public let summit: ElevationBand

    public init(base: ElevationBand, mid: ElevationBand, summit: ElevationBand) {
        self.base = base
        self.mid = mid
        self.summit = summit
    }

    public subscript(key: ElevationBandKey) -> ElevationBand {
        switch key {
        case .base: base
        case .mid: mid
        case .summit: summit
        }
    }
}

public struct Resort: Codable, Sendable, Equatable, Hashable, Identifiable {
    public let slug: String
    public let name: String
    public let region: String
    public let country: String
    public let timezone: String
    public let latitude: Double
    public let longitude: Double
    public let primaryAspect: String
    public let featured: Bool
    public let bands: ResortBands
    public let stations: [StationRef]
    public let nwsGridId: String?

    public var id: String { slug }

    public init(
        slug: String,
        name: String,
        region: String,
        country: String,
        timezone: String,
        latitude: Double,
        longitude: Double,
        primaryAspect: String,
        featured: Bool = false,
        bands: ResortBands,
        stations: [StationRef],
        nwsGridId: String? = nil
    ) {
        self.slug = slug
        self.name = name
        self.region = region
        self.country = country
        self.timezone = timezone
        self.latitude = latitude
        self.longitude = longitude
        self.primaryAspect = primaryAspect
        self.featured = featured
        self.bands = bands
        self.stations = stations
        self.nwsGridId = nwsGridId
    }

    private enum CodingKeys: String, CodingKey {
        case slug, name, region, country, timezone, latitude, longitude
        case primaryAspect, featured, bands, stations, nwsGridId
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        slug = try container.decode(String.self, forKey: .slug)
        name = try container.decode(String.self, forKey: .name)
        region = try container.decode(String.self, forKey: .region)
        country = try container.decode(String.self, forKey: .country)
        timezone = try container.decode(String.self, forKey: .timezone)
        latitude = try container.decode(Double.self, forKey: .latitude)
        longitude = try container.decode(Double.self, forKey: .longitude)
        primaryAspect = try container.decode(String.self, forKey: .primaryAspect)
        featured = try container.decodeIfPresent(Bool.self, forKey: .featured) ?? false
        bands = try container.decode(ResortBands.self, forKey: .bands)
        stations = try container.decode([StationRef].self, forKey: .stations)
        nwsGridId = try container.decodeIfPresent(String.self, forKey: .nwsGridId)
    }
}

// MARK: - Forecast Models

public enum SnowQuality: String, Codable, Sendable, Equatable, Hashable, CaseIterable {
    case blower
    case dryPowder = "dry_powder"
    case packedPowder = "packed_powder"
    case wetHeavy = "wet_heavy"
    case windAffected = "wind_affected"
    case mixedRainSnow = "mixed_rain_snow"
    case dry

    public var displayName: String {
        switch self {
        case .blower: "Blower Powder"
        case .dryPowder: "Dry Powder"
        case .packedPowder: "Packed Powder"
        case .wetHeavy: "Wet / Heavy"
        case .windAffected: "Wind Affected"
        case .mixedRainSnow: "Mixed Rain/Snow"
        case .dry: "Dry"
        }
    }
}

public struct SnowRange: Codable, Sendable, Equatable, Hashable {
    public let p10Cm: Double
    public let p50Cm: Double
    public let p90Cm: Double

    public init(p10Cm: Double, p50Cm: Double, p90Cm: Double) {
        self.p10Cm = p10Cm
        self.p50Cm = p50Cm
        self.p90Cm = p90Cm
    }
}

public struct HourlyPoint: Codable, Sendable, Equatable, Hashable, Identifiable {
    public let time: String
    public let tempC: Double
    public let apparentTempC: Double
    public let precipMm: Double
    public let snowfallCm: Double
    public let snowP10Cm: Double
    public let snowP90Cm: Double
    public let slr: Double
    public let windKph: Double
    public let windGustKph: Double
    public let windDirDeg: Double
    public let freezingLevelM: Double
    public let snowLineM: Double
    public let precipProbPct: Double
    public let cloudCoverPct: Double
    public let visibilityM: Double
    public let snowQuality: SnowQuality

    public var id: String { time }

    public var parsedDate: Date? {
        CirqueTime.hourlyDate(from: time)
    }

    public init(
        time: String,
        tempC: Double,
        apparentTempC: Double,
        precipMm: Double,
        snowfallCm: Double,
        snowP10Cm: Double,
        snowP90Cm: Double,
        slr: Double,
        windKph: Double,
        windGustKph: Double,
        windDirDeg: Double,
        freezingLevelM: Double,
        snowLineM: Double,
        precipProbPct: Double,
        cloudCoverPct: Double,
        visibilityM: Double,
        snowQuality: SnowQuality
    ) {
        self.time = time
        self.tempC = tempC
        self.apparentTempC = apparentTempC
        self.precipMm = precipMm
        self.snowfallCm = snowfallCm
        self.snowP10Cm = snowP10Cm
        self.snowP90Cm = snowP90Cm
        self.slr = slr
        self.windKph = windKph
        self.windGustKph = windGustKph
        self.windDirDeg = windDirDeg
        self.freezingLevelM = freezingLevelM
        self.snowLineM = snowLineM
        self.precipProbPct = precipProbPct
        self.cloudCoverPct = cloudCoverPct
        self.visibilityM = visibilityM
        self.snowQuality = snowQuality
    }
}

public struct DailySummary: Codable, Sendable, Equatable, Hashable, Identifiable {
    public let date: String
    public let dayName: String
    public let snow: SnowRange
    public let overnightSnowCm: Double
    public let daytimeSnowCm: Double
    public let precipMm: Double
    public let tempMinC: Double
    public let tempMaxC: Double
    public let windMaxKph: Double
    public let gustMaxKph: Double
    public let avgSlr: Double
    public let snowLineMinM: Double
    public let snowLineMaxM: Double
    public let snowQuality: SnowQuality
    public let confidencePct: Double
    public let powderScore: Double
    public let summary: String

    public var id: String { date }

    public init(
        date: String,
        dayName: String,
        snow: SnowRange,
        overnightSnowCm: Double,
        daytimeSnowCm: Double,
        precipMm: Double,
        tempMinC: Double,
        tempMaxC: Double,
        windMaxKph: Double,
        gustMaxKph: Double,
        avgSlr: Double,
        snowLineMinM: Double,
        snowLineMaxM: Double,
        snowQuality: SnowQuality,
        confidencePct: Double,
        powderScore: Double,
        summary: String
    ) {
        self.date = date
        self.dayName = dayName
        self.snow = snow
        self.overnightSnowCm = overnightSnowCm
        self.daytimeSnowCm = daytimeSnowCm
        self.precipMm = precipMm
        self.tempMinC = tempMinC
        self.tempMaxC = tempMaxC
        self.windMaxKph = windMaxKph
        self.gustMaxKph = gustMaxKph
        self.avgSlr = avgSlr
        self.snowLineMinM = snowLineMinM
        self.snowLineMaxM = snowLineMaxM
        self.snowQuality = snowQuality
        self.confidencePct = confidencePct
        self.powderScore = powderScore
        self.summary = summary
    }
}

public struct ModelBreakdown: Codable, Sendable, Equatable, Hashable, Identifiable {
    public let modelId: String
    public let displayName: String
    public let provider: String
    public let resolutionKm: Double
    public let weight: Double
    public let snow24hCm: Double
    public let snow48hCm: Double
    public let snow7dCm: Double
    public let initializedAt: String

    public var id: String { modelId }

    public init(
        modelId: String,
        displayName: String,
        provider: String,
        resolutionKm: Double,
        weight: Double,
        snow24hCm: Double,
        snow48hCm: Double,
        snow7dCm: Double,
        initializedAt: String
    ) {
        self.modelId = modelId
        self.displayName = displayName
        self.provider = provider
        self.resolutionKm = resolutionKm
        self.weight = weight
        self.snow24hCm = snow24hCm
        self.snow48hCm = snow48hCm
        self.snow7dCm = snow7dCm
        self.initializedAt = initializedAt
    }
}

public enum WindHoldRisk: String, Codable, Sendable, Equatable, Hashable, CaseIterable {
    case low
    case moderate
    case high

    public var displayName: String {
        switch self {
        case .low: "Low"
        case .moderate: "Moderate"
        case .high: "High"
        }
    }
}

public enum CacheStatus: String, Codable, Sendable, Equatable, Hashable {
    case live
    case hit
    case stale
    case fallback
}

public struct StormBriefing: Codable, Sendable, Equatable, Hashable {
    public let headline: String
    public let powderDayAlert: Bool
    public let bestWindow: String
    public let snowQualityNote: String
    public let windHoldRisk: WindHoldRisk
    public let modelAgreementPct: Double

    public init(
        headline: String,
        powderDayAlert: Bool,
        bestWindow: String,
        snowQualityNote: String,
        windHoldRisk: WindHoldRisk,
        modelAgreementPct: Double
    ) {
        self.headline = headline
        self.powderDayAlert = powderDayAlert
        self.bestWindow = bestWindow
        self.snowQualityNote = snowQualityNote
        self.windHoldRisk = windHoldRisk
        self.modelAgreementPct = modelAgreementPct
    }
}

public struct Provenance: Codable, Sendable, Equatable, Hashable {
    public let generatedAt: String
    public let engineVersion: String
    public let mlModelVersion: String
    public let modelsUsed: [String]
    public let dataSources: [String]
    public let cacheStatus: CacheStatus

    public init(
        generatedAt: String,
        engineVersion: String,
        mlModelVersion: String,
        modelsUsed: [String],
        dataSources: [String],
        cacheStatus: CacheStatus
    ) {
        self.generatedAt = generatedAt
        self.engineVersion = engineVersion
        self.mlModelVersion = mlModelVersion
        self.modelsUsed = modelsUsed
        self.dataSources = dataSources
        self.cacheStatus = cacheStatus
    }
}

public struct PeakSnowHour: Codable, Sendable, Equatable, Hashable {
    public let time: String
    public let snowfallCm: Double
    public let slr: Double

    public init(time: String, snowfallCm: Double, slr: Double) {
        self.time = time
        self.snowfallCm = snowfallCm
        self.slr = slr
    }
}

public struct PeakGustHour: Codable, Sendable, Equatable, Hashable {
    public let time: String
    public let windGustKph: Double
    public let windKph: Double

    public init(time: String, windGustKph: Double, windKph: Double) {
        self.time = time
        self.windGustKph = windGustKph
        self.windKph = windKph
    }
}

public struct HourlyHighlights: Codable, Sendable, Equatable, Hashable {
    public let peakSnowHour: PeakSnowHour?
    public let peakGustHour: PeakGustHour?
    public let minTempC: Double
    public let maxTempC: Double
    public let minSnowLineM: Double?
    public let maxSnowLineM: Double?
    public let total24hSnowCm: Double
    public let total72hSnowCm: Double
    public let total7dSnowCm: Double

    public init(
        peakSnowHour: PeakSnowHour? = nil,
        peakGustHour: PeakGustHour? = nil,
        minTempC: Double,
        maxTempC: Double,
        minSnowLineM: Double? = nil,
        maxSnowLineM: Double? = nil,
        total24hSnowCm: Double,
        total72hSnowCm: Double,
        total7dSnowCm: Double
    ) {
        self.peakSnowHour = peakSnowHour
        self.peakGustHour = peakGustHour
        self.minTempC = minTempC
        self.maxTempC = maxTempC
        self.minSnowLineM = minSnowLineM
        self.maxSnowLineM = maxSnowLineM
        self.total24hSnowCm = total24hSnowCm
        self.total72hSnowCm = total72hSnowCm
        self.total7dSnowCm = total7dSnowCm
    }
}

public enum LightningRisk: String, Codable, Sendable, Equatable, Hashable {
    case low
    case moderate
    case high
}

public enum TrailCondition: String, Codable, Sendable, Equatable, Hashable {
    case dryAlpine = "Dry Alpine"
    case wetMuddy = "Wet / Muddy"
    case highAlpineSnowpack = "High-Alpine Snowpack"
    case stormy = "Stormy"
}

public struct SummerMetrics: Codable, Sendable, Equatable, Hashable {
    public let trailScore: Double
    public let lightningRisk: LightningRisk
    public let convectiveWindow: String
    public let trailCondition: TrailCondition
    public let precip24hMm: Double
    public let peakGust24hKph: Double

    public init(
        trailScore: Double,
        lightningRisk: LightningRisk,
        convectiveWindow: String,
        trailCondition: TrailCondition,
        precip24hMm: Double,
        peakGust24hKph: Double
    ) {
        self.trailScore = trailScore
        self.lightningRisk = lightningRisk
        self.convectiveWindow = convectiveWindow
        self.trailCondition = trailCondition
        self.precip24hMm = precip24hMm
        self.peakGust24hKph = peakGust24hKph
    }
}

public struct PowderScoreFactor: Codable, Sendable, Equatable, Hashable, Identifiable {
    public let key: String
    public let label: String
    public let points: Double
    public let maxPoints: Double

    public var id: String { key }
}

public struct PowderScoreBreakdown: Codable, Sendable, Equatable, Hashable {
    public let summary: String
    public let factors: [PowderScoreFactor]
}

public struct BandForecast: Codable, Sendable, Equatable, Hashable {
    public let band: ElevationBandKey
    public let elevationM: Double
    public let elevationFt: Double
    public let snowOvernightCm: Double
    public let snow24h: SnowRange
    public let snow48h: SnowRange
    public let snow7d: SnowRange
    public let currentTempC: Double
    public let currentWindKph: Double
    public let avgSlr24h: Double
    public let snowQuality: SnowQuality
    public let powderScore: Double
    /// Why the score is what it is. Nil for forecasts from older API versions.
    public let powderScoreBreakdown: PowderScoreBreakdown?
    public let hourly: [HourlyPoint]
    public let daily: [DailySummary]
    public let hourlyHighlights: HourlyHighlights?
    public let microclimateNote: String?
    public let summerMetrics: SummerMetrics?

    public init(
        band: ElevationBandKey,
        elevationM: Double,
        elevationFt: Double,
        snowOvernightCm: Double,
        snow24h: SnowRange,
        snow48h: SnowRange,
        snow7d: SnowRange,
        currentTempC: Double,
        currentWindKph: Double,
        avgSlr24h: Double,
        snowQuality: SnowQuality,
        powderScore: Double,
        hourly: [HourlyPoint],
        daily: [DailySummary],
        hourlyHighlights: HourlyHighlights? = nil,
        microclimateNote: String? = nil,
        summerMetrics: SummerMetrics? = nil,
        powderScoreBreakdown: PowderScoreBreakdown? = nil
    ) {
        self.band = band
        self.elevationM = elevationM
        self.elevationFt = elevationFt
        self.snowOvernightCm = snowOvernightCm
        self.snow24h = snow24h
        self.snow48h = snow48h
        self.snow7d = snow7d
        self.currentTempC = currentTempC
        self.currentWindKph = currentWindKph
        self.avgSlr24h = avgSlr24h
        self.snowQuality = snowQuality
        self.powderScore = powderScore
        self.powderScoreBreakdown = powderScoreBreakdown
        self.hourly = hourly
        self.daily = daily
        self.hourlyHighlights = hourlyHighlights
        self.microclimateNote = microclimateNote
        self.summerMetrics = summerMetrics
    }
}

public struct ForecastBands: Codable, Sendable, Equatable, Hashable {
    public let base: BandForecast
    public let mid: BandForecast
    public let summit: BandForecast

    public init(base: BandForecast, mid: BandForecast, summit: BandForecast) {
        self.base = base
        self.mid = mid
        self.summit = summit
    }

    public subscript(key: ElevationBandKey) -> BandForecast {
        switch key {
        case .base: base
        case .mid: mid
        case .summit: summit
        }
    }
}

public struct ForecastResponse: Codable, Sendable, Equatable, Hashable, Identifiable {
    public let resortSlug: String
    public let resortName: String
    public let region: String
    public let timezone: String
    public let briefing: StormBriefing
    public let bands: ForecastBands
    public let models: [ModelBreakdown]
    public let provenance: Provenance

    public var id: String { resortSlug }

    public init(
        resortSlug: String,
        resortName: String,
        region: String,
        timezone: String,
        briefing: StormBriefing,
        bands: ForecastBands,
        models: [ModelBreakdown],
        provenance: Provenance
    ) {
        self.resortSlug = resortSlug
        self.resortName = resortName
        self.region = region
        self.timezone = timezone
        self.briefing = briefing
        self.bands = bands
        self.models = models
        self.provenance = provenance
    }
}

public struct CompareResortItem: Codable, Sendable, Equatable, Hashable, Identifiable {
    public let slug: String
    public let name: String
    public let region: String
    public let country: String
    public let midElevationM: Double
    public let snow24h: SnowRange
    public let snow48h: SnowRange
    public let snow7d: SnowRange
    public let avgSlr24h: Double
    public let snowQuality: SnowQuality
    public let powderScore: Double
    public let confidencePct: Double
    public let currentTempC: Double
    public let windHoldRisk: WindHoldRisk
    /// When this row's forecast was made. Nil from an API that does not say.
    public let generatedAt: String?
    /// True when the weather models could not be reached and this is the last real forecast.
    public let stale: Bool?

    public var id: String { slug }

    public init(
        slug: String,
        name: String,
        region: String,
        country: String,
        midElevationM: Double,
        snow24h: SnowRange,
        snow48h: SnowRange,
        snow7d: SnowRange,
        avgSlr24h: Double,
        snowQuality: SnowQuality,
        powderScore: Double,
        confidencePct: Double,
        currentTempC: Double,
        windHoldRisk: WindHoldRisk,
        generatedAt: String? = nil,
        stale: Bool? = nil
    ) {
        self.slug = slug
        self.name = name
        self.region = region
        self.country = country
        self.midElevationM = midElevationM
        self.snow24h = snow24h
        self.snow48h = snow48h
        self.snow7d = snow7d
        self.avgSlr24h = avgSlr24h
        self.snowQuality = snowQuality
        self.powderScore = powderScore
        self.confidencePct = confidencePct
        self.currentTempC = currentTempC
        self.windHoldRisk = windHoldRisk
        self.generatedAt = generatedAt
        self.stale = stale
    }
}

public struct DashboardResponse: Codable, Sendable, Equatable, Hashable {
    public let generatedAt: String
    public let engineVersion: String
    public let mlModelVersion: String
    public let leaders: [CompareResortItem]
    public let totalResortsTracked: Int
    public let activeStormCount: Int
    public let maxSnow7dCm: Double
    public let topResortSlug: String?
    public let summaryHeadline: String
    /// Resorts with no current forecast. They are left out of `leaders`, which does not mean no snow.
    public let unavailableSlugs: [String]?

    public init(
        generatedAt: String,
        engineVersion: String,
        mlModelVersion: String,
        leaders: [CompareResortItem],
        totalResortsTracked: Int,
        activeStormCount: Int,
        maxSnow7dCm: Double,
        topResortSlug: String?,
        summaryHeadline: String,
        unavailableSlugs: [String]? = nil
    ) {
        self.generatedAt = generatedAt
        self.engineVersion = engineVersion
        self.mlModelVersion = mlModelVersion
        self.leaders = leaders
        self.totalResortsTracked = totalResortsTracked
        self.activeStormCount = activeStormCount
        self.maxSnow7dCm = maxSnow7dCm
        self.topResortSlug = topResortSlug
        self.summaryHeadline = summaryHeadline
        self.unavailableSlugs = unavailableSlugs
    }
}

// MARK: - Observations

/// A station value that can be missing on its own.
public enum StationReading: String, Sendable, CaseIterable {
    case sweMm
    case snow24hCm
    case snow72hCm
    case tempC
}

public struct UnavailableStation: Codable, Sendable, Equatable, Hashable, Identifiable {
    public let stationId: String
    public let stationName: String

    public var id: String { stationId }

    public init(stationId: String, stationName: String) {
        self.stationId = stationId
        self.stationName = stationName
    }
}

public struct SnotelObservation: Codable, Sendable, Equatable, Hashable, Identifiable {
    public let stationId: String
    public let stationName: String
    public let network: String
    public let elevationM: Double
    public let observedAt: String
    public let snowDepthCm: Double
    public let sweMm: Double
    public let snow24hCm: Double
    public let snow72hCm: Double
    public let tempC: Double
    public let densityPct: Double?
    /// Names of the values the station did not report. Each of them holds 0, which is not a reading.
    public let missing: [String]?

    public var id: String { stationId }

    public init(
        stationId: String,
        stationName: String,
        network: String,
        elevationM: Double,
        observedAt: String,
        snowDepthCm: Double,
        sweMm: Double,
        snow24hCm: Double,
        snow72hCm: Double,
        tempC: Double,
        densityPct: Double? = nil,
        missing: [String]? = nil
    ) {
        self.stationId = stationId
        self.stationName = stationName
        self.network = network
        self.elevationM = elevationM
        self.observedAt = observedAt
        self.snowDepthCm = snowDepthCm
        self.sweMm = sweMm
        self.snow24hCm = snow24hCm
        self.snow72hCm = snow72hCm
        self.tempC = tempC
        self.densityPct = densityPct
        self.missing = missing
    }

    public func isMissing(_ reading: StationReading) -> Bool {
        missing?.contains(reading.rawValue) ?? false
    }
}

public struct ObservationsResponse: Codable, Sendable, Equatable, Hashable {
    public let resortSlug: String
    public let resortName: String
    public let stations: [SnotelObservation]
    public let updatedAt: String
    /// Linked stations with no recent reading, so they are not in `stations`.
    public let unavailableStations: [UnavailableStation]?

    public init(
        resortSlug: String,
        resortName: String,
        stations: [SnotelObservation],
        updatedAt: String,
        unavailableStations: [UnavailableStation]? = nil
    ) {
        self.resortSlug = resortSlug
        self.resortName = resortName
        self.stations = stations
        self.updatedAt = updatedAt
        self.unavailableStations = unavailableStations
    }
}

// MARK: - Accuracy Scorecard

public enum ModelCategory: String, Codable, Sendable, Equatable, Hashable {
    case cirqueML = "cirque_ml"
    case nwpGlobal = "nwp_global"
    case nwpRegional = "nwp_regional"
    case nwsBlend = "nws_blend"
    case baseline

    public var displayName: String {
        switch self {
        case .cirqueML: "Cirque ML"
        case .nwpGlobal: "Global NWP"
        case .nwpRegional: "Regional NWP"
        case .nwsBlend: "NWS Blend"
        case .baseline: "Baseline"
        }
    }
}

public struct ModelMetric: Codable, Sendable, Equatable, Hashable, Identifiable {
    public let modelId: String
    public let displayName: String
    public let category: ModelCategory
    public let maeCm: Double
    public let rmseCm: Double
    public let biasCm: Double
    public let slrMae: Double
    public let brierScore15cm: Double
    public let skillScoreVsRaw: Double
    public let sampleCount: Int

    public var id: String { modelId }

    public init(
        modelId: String,
        displayName: String,
        category: ModelCategory,
        maeCm: Double,
        rmseCm: Double,
        biasCm: Double,
        slrMae: Double,
        brierScore15cm: Double,
        skillScoreVsRaw: Double,
        sampleCount: Int
    ) {
        self.modelId = modelId
        self.displayName = displayName
        self.category = category
        self.maeCm = maeCm
        self.rmseCm = rmseCm
        self.biasCm = biasCm
        self.slrMae = slrMae
        self.brierScore15cm = brierScore15cm
        self.skillScoreVsRaw = skillScoreVsRaw
        self.sampleCount = sampleCount
    }
}

public struct HorizonAccuracy: Codable, Sendable, Equatable, Hashable, Identifiable {
    public let horizonHours: Int
    public let cirqueMaeCm: Double
    public let rawNwpMaeCm: Double
    public let nwsMaeCm: Double
    public let improvementPct: Double

    public var id: Int { horizonHours }

    public init(
        horizonHours: Int,
        cirqueMaeCm: Double,
        rawNwpMaeCm: Double,
        nwsMaeCm: Double,
        improvementPct: Double
    ) {
        self.horizonHours = horizonHours
        self.cirqueMaeCm = cirqueMaeCm
        self.rawNwpMaeCm = rawNwpMaeCm
        self.nwsMaeCm = nwsMaeCm
        self.improvementPct = improvementPct
    }
}

public struct AccuracyScorecard: Codable, Sendable, Equatable, Hashable {
    public let benchmarkName: String
    public let powderBenchCompatible: Bool
    public let evaluationPeriod: String
    public let referenceStation: String
    public let region: String
    public let updatedAt: String
    public let models: [ModelMetric]
    public let horizons: [HorizonAccuracy]
    public let notes: [String]

    public init(
        benchmarkName: String,
        powderBenchCompatible: Bool,
        evaluationPeriod: String,
        referenceStation: String,
        region: String,
        updatedAt: String,
        models: [ModelMetric],
        horizons: [HorizonAccuracy],
        notes: [String]
    ) {
        self.benchmarkName = benchmarkName
        self.powderBenchCompatible = powderBenchCompatible
        self.evaluationPeriod = evaluationPeriod
        self.referenceStation = referenceStation
        self.region = region
        self.updatedAt = updatedAt
        self.models = models
        self.horizons = horizons
        self.notes = notes
    }
}

public enum LiveVerificationSource: String, Codable, Sendable, Equatable, Hashable {
    case d1
    case empty
}

public struct LiveModelVerification: Codable, Sendable, Equatable, Hashable, Identifiable {
    public let modelId: String
    public let displayName: String
    public let sampleCount: Int
    public let maeCm: Double
    public let crpsCm: Double
    public let coverage80pct: Double?
    public let brier12in: Double

    public var id: String { modelId }

    public init(
        modelId: String,
        displayName: String,
        sampleCount: Int,
        maeCm: Double,
        crpsCm: Double,
        coverage80pct: Double?,
        brier12in: Double
    ) {
        self.modelId = modelId
        self.displayName = displayName
        self.sampleCount = sampleCount
        self.maeCm = maeCm
        self.crpsCm = crpsCm
        self.coverage80pct = coverage80pct
        self.brier12in = brier12in
    }
}

public struct LiveVerificationBreakdown: Codable, Sendable, Equatable, Hashable, Identifiable {
    public let key: String
    public let label: String
    public let sampleCount: Int
    public let maeCm: Double
    public let crpsCm: Double
    public let coverage80pct: Double?
    public let brier12in: Double

    public var id: String { key }

    public init(
        key: String,
        label: String,
        sampleCount: Int,
        maeCm: Double,
        crpsCm: Double,
        coverage80pct: Double?,
        brier12in: Double
    ) {
        self.key = key
        self.label = label
        self.sampleCount = sampleCount
        self.maeCm = maeCm
        self.crpsCm = crpsCm
        self.coverage80pct = coverage80pct
        self.brier12in = brier12in
    }
}

public struct LiveVerificationSummary: Codable, Sendable, Equatable, Hashable {
    public let sampleCount: Int
    public let lastVerifiedAt: String?
    public let source: LiveVerificationSource
    public let models: [LiveModelVerification]
    public let regions: [LiveVerificationBreakdown]?
    public let edgeModels: [LiveVerificationBreakdown]?

    public init(
        sampleCount: Int,
        lastVerifiedAt: String?,
        source: LiveVerificationSource,
        models: [LiveModelVerification],
        regions: [LiveVerificationBreakdown]? = nil,
        edgeModels: [LiveVerificationBreakdown]? = nil
    ) {
        self.sampleCount = sampleCount
        self.lastVerifiedAt = lastVerifiedAt
        self.source = source
        self.models = models
        self.regions = regions
        self.edgeModels = edgeModels
    }
}

// MARK: - Weather Alerts & Global Search

public enum AlertSeverity: String, Codable, Sendable, Equatable, Hashable, CaseIterable {
    case extreme
    case severe
    case moderate
    case minor
    case unknown

    public var displayName: String {
        switch self {
        case .extreme: "Extreme"
        case .severe: "Severe"
        case .moderate: "Moderate"
        case .minor: "Minor"
        case .unknown: "Unknown"
        }
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        let raw = try container.decode(String.self)
        self = AlertSeverity(rawValue: raw.lowercased()) ?? .unknown
    }
}

public struct WeatherAlert: Codable, Sendable, Equatable, Hashable, Identifiable {
    public let id: String
    public let event: String
    public let severity: AlertSeverity
    public let headline: String
    public let description: String
    public let startsAt: String
    public let expiresAt: String
    public let source: String

    public init(
        id: String,
        event: String,
        severity: AlertSeverity,
        headline: String,
        description: String,
        startsAt: String,
        expiresAt: String,
        source: String
    ) {
        self.id = id
        self.event = event
        self.severity = severity
        self.headline = headline
        self.description = description
        self.startsAt = startsAt
        self.expiresAt = expiresAt
        self.source = source
    }
}

/// Whether an alerts answer can be read as complete. Only `current` with no alerts means "none".
public enum AlertsStatus: String, Codable, Sendable, Equatable, Hashable {
    case current
    case unavailable
    case notCovered = "not_covered"
    case unknown

    public init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        self = AlertsStatus(rawValue: try container.decode(String.self)) ?? .unknown
    }
}

public struct AlertsResponse: Codable, Sendable, Equatable, Hashable, Identifiable {
    public let resortSlug: String
    public let resortName: String
    public let alerts: [WeatherAlert]
    public let updatedAt: String
    /// Nil from an API that does not say, which is not the same as current.
    public let status: AlertsStatus?

    public var id: String { resortSlug }

    public init(
        resortSlug: String,
        resortName: String,
        alerts: [WeatherAlert],
        updatedAt: String,
        status: AlertsStatus? = nil
    ) {
        self.resortSlug = resortSlug
        self.resortName = resortName
        self.alerts = alerts
        self.updatedAt = updatedAt
        self.status = status
    }
}

// MARK: - Track Record

/// What past forecasts are compared with. Only `station` is a measurement.
public enum TrackRecordTruth: String, Codable, Sendable, Equatable, Hashable {
    case station
    case modelAnalysis = "model_analysis"
    case unknown

    public init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        self = TrackRecordTruth(rawValue: try container.decode(String.self)) ?? .unknown
    }
}

public struct TrackRecordScore: Codable, Sendable, Equatable, Hashable {
    public let snowDays: Int
    public let inRange: Int

    public init(snowDays: Int, inRange: Int) {
        self.snowDays = snowDays
        self.inRange = inRange
    }
}

/// One 24-hour forecast made near 6 AM resort time, beside the snow that then fell.
public struct TrackRecordDay: Codable, Sendable, Equatable, Hashable, Identifiable {
    /// Resort-local day the forecast was made, `YYYY-MM-DD`.
    public let date: String
    public let issuedAt: String
    public let p10Cm: Double
    public let p50Cm: Double
    public let p90Cm: Double
    public let observedCm: Double
    public let isInRange: Bool
    public let isSnowDay: Bool

    public var id: String { date }

    public init(
        date: String,
        issuedAt: String,
        p10Cm: Double,
        p50Cm: Double,
        p90Cm: Double,
        observedCm: Double,
        isInRange: Bool,
        isSnowDay: Bool
    ) {
        self.date = date
        self.issuedAt = issuedAt
        self.p10Cm = p10Cm
        self.p50Cm = p50Cm
        self.p90Cm = p90Cm
        self.observedCm = observedCm
        self.isInRange = isInRange
        self.isSnowDay = isSnowDay
    }
}

public struct TrackRecordResponse: Codable, Sendable, Equatable, Hashable {
    public let resortSlug: String
    public let resortName: String
    public let timezone: String
    public let truth: TrackRecordTruth
    /// Says in plain words what the forecasts are compared with. Always show it with the numbers.
    public let truthNote: String
    /// The result in one sentence.
    public let headline: String
    /// Nil until enough days are checked, or when none of them was a snow day.
    public let score: TrackRecordScore?
    /// Up to 14 checked days, newest first.
    public let days: [TrackRecordDay]

    public init(
        resortSlug: String,
        resortName: String,
        timezone: String,
        truth: TrackRecordTruth,
        truthNote: String,
        headline: String,
        score: TrackRecordScore?,
        days: [TrackRecordDay]
    ) {
        self.resortSlug = resortSlug
        self.resortName = resortName
        self.timezone = timezone
        self.truth = truth
        self.truthNote = truthNote
        self.headline = headline
        self.score = score
        self.days = days
    }
}

public struct SearchLocationResult: Codable, Sendable, Equatable, Hashable, Identifiable {
    public let slug: String?
    public let name: String
    public let region: String
    public let country: String
    public let latitude: Double
    public let longitude: Double
    public let elevationM: Double
    public let timezone: String
    public let isCurated: Bool

    public var id: String {
        slug ?? "\(name)-\(latitude)-\(longitude)"
    }

    public init(
        slug: String? = nil,
        name: String,
        region: String,
        country: String,
        latitude: Double,
        longitude: Double,
        elevationM: Double,
        timezone: String,
        isCurated: Bool
    ) {
        self.slug = slug
        self.name = name
        self.region = region
        self.country = country
        self.latitude = latitude
        self.longitude = longitude
        self.elevationM = elevationM
        self.timezone = timezone
        self.isCurated = isCurated
    }
}

// MARK: - Bundled Fixtures & Offline Fallback

public enum CirqueFixtureError: Error, Sendable {
    case missingResource(String)
}

public enum CirqueFixtures: Sendable {
    public static func loadData(named name: String) throws -> Data {
        let url = Bundle.module.url(forResource: name, withExtension: "json")
            ?? Bundle.module.url(forResource: name, withExtension: "json", subdirectory: "Resources")
        guard let url else {
            throw CirqueFixtureError.missingResource("\(name).json")
        }
        return try Data(contentsOf: url)
    }

    private static let decoderLock = NSLock()
    nonisolated(unsafe) private static let decoder = JSONDecoder()

    private static func decodeFixture<T: Decodable>(_ type: T.Type, named name: String) throws -> T {
        let data = try loadData(named: name)
        return try decoderLock.withLock {
            try decoder.decode(type, from: data)
        }
    }

    private static let cachedResorts: Result<[Resort], any Error> = Result {
        try decodeFixture([Resort].self, named: "resorts")
    }
    private static let cachedAltaForecast: Result<ForecastResponse, any Error> = Result {
        try decodeFixture(ForecastResponse.self, named: "forecast-alta")
    }
    private static let cachedEnrichedAltaForecast: Result<ForecastResponse, any Error> = Result {
        try decodeFixture(ForecastResponse.self, named: "forecast-alta-enriched")
    }
    private static let cachedAccuracyScorecard: Result<AccuracyScorecard, any Error> = Result {
        try decodeFixture(AccuracyScorecard.self, named: "accuracy-scorecard")
    }
    private static let cachedDashboard: Result<DashboardResponse, any Error> = Result {
        try decodeFixture(DashboardResponse.self, named: "dashboard")
    }
    private static let cachedTrackRecord: Result<TrackRecordResponse, any Error> = Result {
        try decodeFixture(TrackRecordResponse.self, named: "track-record-alta")
    }
    private static let cachedLiveVerificationSummary: Result<LiveVerificationSummary, any Error> = Result {
        try decodeFixture(LiveVerificationSummary.self, named: "live-verification-summary")
    }

    public static func loadResorts() throws -> [Resort] {
        try cachedResorts.get()
    }

    public static func loadAltaForecast() throws -> ForecastResponse {
        try cachedAltaForecast.get()
    }

    public static func loadEnrichedAltaForecast() throws -> ForecastResponse {
        try cachedEnrichedAltaForecast.get()
    }

    public static func loadAccuracyScorecard() throws -> AccuracyScorecard {
        try cachedAccuracyScorecard.get()
    }

    public static func loadDashboard() throws -> DashboardResponse {
        try cachedDashboard.get()
    }

    public static func loadTrackRecord() throws -> TrackRecordResponse {
        try cachedTrackRecord.get()
    }

    public static func loadLiveVerificationSummary() throws -> LiveVerificationSummary {
        try cachedLiveVerificationSummary.get()
    }

    public static func sampleObservations(for resort: Resort) -> ObservationsResponse {
        let stations = resort.stations.map { station in
            SnotelObservation(
                stationId: station.stationId,
                stationName: station.name,
                network: station.network.rawValue,
                elevationM: station.elevationM,
                observedAt: "2026-12-10T03:00:00Z",
                snowDepthCm: 148,
                sweMm: 274,
                snow24hCm: 14.5,
                snow72hCm: 34.0,
                tempC: -8.2,
                densityPct: 7.4
            )
        }
        return ObservationsResponse(
            resortSlug: resort.slug,
            resortName: resort.name,
            stations: stations,
            updatedAt: "2026-12-10T03:00:00Z"
        )
    }

    public static func sampleCompareItems(resorts: [Resort], altaForecast: ForecastResponse) -> [CompareResortItem] {
        resorts.enumerated().map { index, resort in
            if resort.slug == altaForecast.resortSlug {
                let mid = altaForecast.bands.mid
                return CompareResortItem(
                    slug: resort.slug,
                    name: resort.name,
                    region: resort.region,
                    country: resort.country,
                    midElevationM: resort.bands.mid.elevationM,
                    snow24h: mid.snow24h,
                    snow48h: mid.snow48h,
                    snow7d: mid.snow7d,
                    avgSlr24h: mid.avgSlr24h,
                    snowQuality: mid.snowQuality,
                    powderScore: mid.powderScore,
                    confidencePct: altaForecast.briefing.modelAgreementPct,
                    currentTempC: mid.currentTempC,
                    windHoldRisk: altaForecast.briefing.windHoldRisk
                )
            }
            let scale = max(0.35, 1.0 - Double(index) * 0.05)
            let p50_24 = (16.0 * scale * 10).rounded() / 10
            return CompareResortItem(
                slug: resort.slug,
                name: resort.name,
                region: resort.region,
                country: resort.country,
                midElevationM: resort.bands.mid.elevationM,
                snow24h: SnowRange(p10Cm: (p50_24 * 0.68).rounded(), p50Cm: p50_24, p90Cm: (p50_24 * 1.38).rounded()),
                snow48h: SnowRange(p10Cm: (p50_24 * 1.1).rounded(), p50Cm: (p50_24 * 1.55).rounded(), p90Cm: (p50_24 * 2.1).rounded()),
                snow7d: SnowRange(p10Cm: (p50_24 * 1.9).rounded(), p50Cm: (p50_24 * 2.75).rounded(), p90Cm: (p50_24 * 3.8).rounded()),
                avgSlr24h: resort.country == "JP" ? 15.8 : 12.6,
                snowQuality: scale > 0.7 ? .dryPowder : .packedPowder,
                powderScore: min(9.5, max(5.2, 8.8 * scale + 1.0)),
                confidencePct: 82,
                currentTempC: -6.5,
                windHoldRisk: index % 5 == 0 ? .moderate : .low
            )
        }
    }

    public static func sampleDashboard(from items: [CompareResortItem]) -> DashboardResponse {
        let sorted = items.sorted { lhs, rhs in
            if lhs.snow7d.p50Cm != rhs.snow7d.p50Cm {
                return lhs.snow7d.p50Cm > rhs.snow7d.p50Cm
            }
            return lhs.powderScore > rhs.powderScore
        }
        let top = sorted.first
        let activeCount = sorted.filter { $0.snow7d.p50Cm >= 15.0 }.count
        let max7d = top?.snow7d.p50Cm ?? 0
        let headline = if let top {
            "\(activeCount) active storms across \(sorted.count) tracked resorts; \(top.name) leads with \(CirqueUnits.formatSnow(max7d, unit: .metric, decimals: 0)) 7d."
        } else {
            "No active storm systems tracked."
        }
        return DashboardResponse(
            generatedAt: "2026-12-10T05:00:00Z",
            engineVersion: "cirque-offline",
            mlModelVersion: "bundled-v1",
            leaders: Array(sorted.prefix(12)),
            totalResortsTracked: sorted.count,
            activeStormCount: activeCount,
            maxSnow7dCm: max7d,
            topResortSlug: top?.slug,
            summaryHeadline: headline
        )
    }
}
