package com.biermancollective.cirque.model

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable

@Serializable
enum class ElevationBandKey(val label: String) {
    @SerialName("base")
    BASE("Base"),

    @SerialName("mid")
    MID("Mid"),

    @SerialName("summit")
    SUMMIT("Summit"),
}

@Serializable
data class ElevationBand(
    val key: ElevationBandKey,
    val label: String,
    val elevationM: Double,
    val elevationFt: Double,
    val aspectDeg: Double? = null,
    val slopeDeg: Double? = null,
)

@Serializable
data class StationRef(
    val network: String,
    val stationId: String,
    val name: String,
    val elevationM: Double,
    val latitude: Double,
    val longitude: Double,
)

@Serializable
data class ResortBands(
    val base: ElevationBand,
    val mid: ElevationBand,
    val summit: ElevationBand,
)

@Serializable
data class Resort(
    val slug: String,
    val name: String,
    val region: String,
    val country: String,
    val timezone: String,
    val latitude: Double,
    val longitude: Double,
    val primaryAspect: String,
    val featured: Boolean = false,
    val bands: ResortBands,
    val stations: List<StationRef> = emptyList(),
    val nwsGridId: String? = null,
)

@Serializable
data class SearchLocationResult(
    val slug: String? = null,
    val name: String,
    val region: String,
    val country: String,
    val latitude: Double,
    val longitude: Double,
    val elevationM: Double,
    val timezone: String,
    val isCurated: Boolean = false,
)

@Serializable
enum class SnowQuality(val label: String) {
    @SerialName("blower")
    BLOWER("Blower Powder"),

    @SerialName("dry_powder")
    DRY_POWDER("Dry Powder"),

    @SerialName("packed_powder")
    PACKED_POWDER("Packed Powder"),

    @SerialName("wet_heavy")
    WET_HEAVY("Wet & Heavy"),

    @SerialName("wind_affected")
    WIND_AFFECTED("Wind-Affected"),

    @SerialName("mixed_rain_snow")
    MIXED_RAIN_SNOW("Mixed Rain/Snow"),

    @SerialName("dry")
    DRY("Dry"),
}

@Serializable
data class SnowRange(
    val p10Cm: Double,
    val p50Cm: Double,
    val p90Cm: Double,
)

@Serializable
data class HourlyPoint(
    val time: String,
    val tempC: Double,
    val apparentTempC: Double,
    val precipMm: Double,
    val snowfallCm: Double,
    val snowP10Cm: Double,
    val snowP90Cm: Double,
    val slr: Double,
    val windKph: Double,
    val windGustKph: Double,
    val windDirDeg: Double,
    val freezingLevelM: Double,
    val snowLineM: Double,
    val precipProbPct: Double,
    val cloudCoverPct: Double,
    val visibilityM: Double,
    val snowQuality: SnowQuality = SnowQuality.DRY,
)

@Serializable
data class DailySummary(
    val date: String,
    val dayName: String,
    val snow: SnowRange,
    val overnightSnowCm: Double,
    val daytimeSnowCm: Double,
    val precipMm: Double,
    val tempMinC: Double,
    val tempMaxC: Double,
    val windMaxKph: Double,
    val gustMaxKph: Double,
    val avgSlr: Double,
    val snowLineMinM: Double,
    val snowLineMaxM: Double,
    val snowQuality: SnowQuality = SnowQuality.DRY,
    val confidencePct: Double,
    val powderScore: Double,
    val summary: String,
)

@Serializable
data class ModelBreakdown(
    val modelId: String,
    val displayName: String,
    val provider: String,
    val resolutionKm: Double,
    val weight: Double,
    val snow24hCm: Double,
    val snow48hCm: Double,
    val snow7dCm: Double,
    val initializedAt: String,
)

@Serializable
data class StormBriefing(
    val headline: String,
    val powderDayAlert: Boolean,
    val bestWindow: String,
    val snowQualityNote: String,
    val windHoldRisk: String,
    val modelAgreementPct: Double,
)

@Serializable
data class Provenance(
    val generatedAt: String,
    val engineVersion: String,
    val mlModelVersion: String,
    val modelsUsed: List<String> = emptyList(),
    val dataSources: List<String> = emptyList(),
    val cacheStatus: String,
)

@Serializable
data class PowderScoreFactor(
    val key: String,
    val label: String,
    val points: Double,
    val maxPoints: Double,
)

@Serializable
data class PowderScoreBreakdown(
    val summary: String,
    val factors: List<PowderScoreFactor> = emptyList(),
)

@Serializable
data class BandForecast(
    val band: ElevationBandKey,
    val elevationM: Double,
    val elevationFt: Double,
    val snowOvernightCm: Double,
    val snow24h: SnowRange,
    val snow48h: SnowRange,
    val snow7d: SnowRange,
    val currentTempC: Double,
    val currentWindKph: Double,
    val avgSlr24h: Double,
    val snowQuality: SnowQuality = SnowQuality.DRY,
    val powderScore: Double,
    val hourly: List<HourlyPoint> = emptyList(),
    val daily: List<DailySummary> = emptyList(),
    val hourlyHighlights: HourlyHighlights? = null,
    val microclimateNote: String? = null,
    val summerMetrics: SummerMetrics? = null,
    val powderScoreBreakdown: PowderScoreBreakdown? = null,
)

@Serializable
data class ForecastBands(
    val base: BandForecast,
    val mid: BandForecast,
    val summit: BandForecast,
) {
    fun forKey(key: ElevationBandKey): BandForecast = when (key) {
        ElevationBandKey.BASE -> base
        ElevationBandKey.MID -> mid
        ElevationBandKey.SUMMIT -> summit
    }
}

@Serializable
data class ForecastResponse(
    val resortSlug: String,
    val resortName: String,
    val region: String,
    val timezone: String,
    val briefing: StormBriefing,
    val bands: ForecastBands,
    val models: List<ModelBreakdown> = emptyList(),
    val provenance: Provenance,
)

@Serializable
data class CompareResortItem(
    val slug: String,
    val name: String,
    val region: String,
    val country: String,
    val midElevationM: Double,
    val snow24h: SnowRange,
    val snow48h: SnowRange,
    val snow7d: SnowRange,
    val avgSlr24h: Double,
    val snowQuality: SnowQuality = SnowQuality.DRY,
    val powderScore: Double,
    val confidencePct: Double,
    val currentTempC: Double,
    val windHoldRisk: String,
    val generatedAt: String? = null,
    val stale: Boolean = false,
)

@Serializable
data class DashboardResponse(
    val generatedAt: String,
    val engineVersion: String,
    val mlModelVersion: String,
    val leaders: List<CompareResortItem> = emptyList(),
    val totalResortsTracked: Int,
    val activeStormCount: Int,
    val maxSnow7dCm: Double,
    val topResortSlug: String? = null,
    val summaryHeadline: String,
    /** Resorts left out of [leaders] because they have no current forecast. */
    val unavailableSlugs: List<String> = emptyList(),
)

@Serializable
data class SnotelObservation(
    val stationId: String,
    val stationName: String,
    val network: String,
    val elevationM: Double,
    val observedAt: String,
    val snowDepthCm: Double,
    val sweMm: Double,
    val snow24hCm: Double,
    val snow72hCm: Double,
    val tempC: Double,
    val densityPct: Double? = null,
    /** Names of the readings the station did not report. Their number is a placeholder. */
    val missing: List<String> = emptyList(),
)

@Serializable
data class UnavailableStation(
    val stationId: String,
    val stationName: String,
)

@Serializable
data class ObservationsResponse(
    val resortSlug: String,
    val resortName: String,
    val stations: List<SnotelObservation> = emptyList(),
    val updatedAt: String,
    val unavailableStations: List<UnavailableStation> = emptyList(),
)

@Serializable
data class ModelMetric(
    val modelId: String,
    val displayName: String,
    val category: String,
    val maeCm: Double,
    val rmseCm: Double,
    val biasCm: Double,
    val slrMae: Double,
    val brierScore15cm: Double,
    val skillScoreVsRaw: Double,
    val sampleCount: Int,
)

@Serializable
data class HorizonAccuracy(
    val horizonHours: Int,
    val cirqueMaeCm: Double,
    val rawNwpMaeCm: Double,
    val nwsMaeCm: Double,
    val improvementPct: Double,
)

@Serializable
data class AccuracyScorecard(
    val benchmarkName: String,
    val powderBenchCompatible: Boolean,
    val evaluationPeriod: String,
    val referenceStation: String,
    val region: String,
    val updatedAt: String,
    val models: List<ModelMetric> = emptyList(),
    val horizons: List<HorizonAccuracy> = emptyList(),
    val notes: List<String> = emptyList(),
)

@Serializable
data class LiveModelVerification(
    val modelId: String,
    val displayName: String,
    val sampleCount: Int,
    val maeCm: Double,
    val crpsCm: Double,
    val coverage80pct: Double? = null,
    val brier12in: Double,
)

@Serializable
data class LiveVerificationBreakdown(
    val key: String,
    val label: String,
    val sampleCount: Int,
    val maeCm: Double,
    val crpsCm: Double,
    val coverage80pct: Double? = null,
    val brier12in: Double,
)

@Serializable
data class LiveVerificationSummary(
    val sampleCount: Int,
    val lastVerifiedAt: String? = null,
    val source: String,
    val models: List<LiveModelVerification> = emptyList(),
    val regions: List<LiveVerificationBreakdown> = emptyList(),
    val edgeModels: List<LiveVerificationBreakdown> = emptyList(),
)

@Serializable
data class TravelCorridorObservation(
    val segment: String,
    val condition: String,
    val weather: String? = null,
    val restriction: String? = null,
    val updatedAt: String? = null,
)

@Serializable
data class TravelCorridorSource(
    val url: String,
    val updatedAt: String? = null,
)

@Serializable
data class TravelCorridorRoad(
    val status: String,
    val observations: List<TravelCorridorObservation> = emptyList(),
    val source: TravelCorridorSource,
    val reason: String? = null,
)

@Serializable
data class TravelPublishedOrder(
    val devicesRequired: Boolean,
    val type: String,
    val direction: String? = null,
)

@Serializable
data class TravelCheckpoint(
    val id: String,
    val name: String,
    val direction: String,
    val milepost: Double,
    val code: String,
    val updatedAt: String? = null,
    val statusChangedAt: String? = null,
    val fresh: Boolean = false,
)

@Serializable
data class TravelCorridorTraction(
    val status: String,
    val publishedOrder: TravelPublishedOrder? = null,
    val scope: String? = null,
    val checkpoints: List<TravelCheckpoint> = emptyList(),
    val source: TravelCorridorSource,
    val reason: String? = null,
)

@Serializable
data class TravelClosureEvent(
    val id: Int,
    val scope: String,
    val direction: String? = null,
    val updatedAt: String? = null,
)

@Serializable
data class TravelCorridorClosure(
    val status: String,
    val events: List<TravelClosureEvent> = emptyList(),
    val source: TravelCorridorSource,
    val reason: String? = null,
)

@Serializable
data class TravelAlertItem(
    val id: Int,
    val message: String,
    val updatedAt: String,
)

@Serializable
data class TravelCorridorAlerts(
    val status: String,
    val items: List<TravelAlertItem> = emptyList(),
    val source: TravelCorridorSource,
    val reason: String? = null,
)

@Serializable
data class TravelCorridorInfo(
    val id: String,
    val name: String,
    val provider: String,
    val roadway: String,
)

@Serializable
data class TravelCorridorResponse(
    val corridor: TravelCorridorInfo,
    val checkedAt: String,
    val road: TravelCorridorRoad,
    val traction: TravelCorridorTraction,
    val closure: TravelCorridorClosure,
    val alerts: TravelCorridorAlerts,
)

@Serializable
enum class SeasonMode(val key: String, val label: String) {
    @SerialName("winter")
    WINTER("winter", "Winter"),

    @SerialName("summer")
    SUMMER("summer", "Summer");

    companion object {
        fun fromKey(key: String?): SeasonMode =
            entries.firstOrNull { it.key == key } ?: WINTER
    }
}

@Serializable
enum class LightningRisk(val label: String) {
    @SerialName("low")
    LOW("Low"),

    @SerialName("moderate")
    MODERATE("Moderate"),

    @SerialName("high")
    HIGH("High"),

    @SerialName("unknown")
    UNKNOWN("Unknown"),
}

@Serializable
enum class TrailCondition(val label: String) {
    @SerialName("Dry Alpine")
    DRY_ALPINE("Dry Alpine"),

    @SerialName("Wet / Muddy")
    WET_MUDDY("Wet / Muddy"),

    @SerialName("High-Alpine Snowpack")
    HIGH_ALPINE_SNOWPACK("High-Alpine Snowpack"),

    @SerialName("Stormy")
    STORMY("Stormy"),

    @SerialName("unknown")
    UNKNOWN("Unknown"),
}

@Serializable
data class SummerMetrics(
    val trailScore: Double,
    val lightningRisk: LightningRisk = LightningRisk.UNKNOWN,
    val convectiveWindow: String,
    val trailCondition: TrailCondition = TrailCondition.UNKNOWN,
    val precip24hMm: Double,
    val peakGust24hKph: Double,
)

@Serializable
data class PeakSnowHour(
    val time: String,
    val snowfallCm: Double,
    val slr: Double,
)

@Serializable
data class PeakGustHour(
    val time: String,
    val windGustKph: Double,
    val windKph: Double,
)

@Serializable
data class HourlyHighlights(
    val peakSnowHour: PeakSnowHour? = null,
    val peakGustHour: PeakGustHour? = null,
    val minTempC: Double,
    val maxTempC: Double,
    val minSnowLineM: Double? = null,
    val maxSnowLineM: Double? = null,
    val total24hSnowCm: Double,
    val total72hSnowCm: Double,
    val total7dSnowCm: Double,
)

@Serializable
enum class AlertSeverity(val label: String) {
    @SerialName("extreme")
    EXTREME("Extreme"),

    @SerialName("severe")
    SEVERE("Severe"),

    @SerialName("moderate")
    MODERATE("Moderate"),

    @SerialName("minor")
    MINOR("Minor"),

    @SerialName("unknown")
    UNKNOWN("Advisory"),
}

@Serializable
data class WeatherAlert(
    val id: String,
    val event: String,
    val severity: AlertSeverity = AlertSeverity.UNKNOWN,
    val headline: String,
    val description: String,
    val startsAt: String,
    val expiresAt: String,
    val source: String,
)

@Serializable
enum class AlertsStatus {
    @SerialName("current")
    CURRENT,

    @SerialName("unavailable")
    UNAVAILABLE,

    @SerialName("not_covered")
    NOT_COVERED,

    /** Also stands for an API that does not send a status, which is not the same as current. */
    @SerialName("unknown")
    UNKNOWN,
}

@Serializable
data class AlertsResponse(
    val resortSlug: String,
    val resortName: String,
    val alerts: List<WeatherAlert> = emptyList(),
    val updatedAt: String,
    val status: AlertsStatus = AlertsStatus.UNKNOWN,
)

/** What past forecasts are compared with. Only [STATION] is a measurement. */
@Serializable
enum class TrackRecordTruth(val observedLabel: String) {
    @SerialName("station")
    STATION("Measured"),

    @SerialName("model_analysis")
    MODEL_ANALYSIS("Estimated"),

    @SerialName("unknown")
    UNKNOWN("Estimated"),
}

@Serializable
data class TrackRecordScore(
    val snowDays: Int,
    val inRange: Int,
)

@Serializable
data class TrackRecordDay(
    val date: String,
    val issuedAt: String,
    val p10Cm: Double,
    val p50Cm: Double,
    val p90Cm: Double,
    val observedCm: Double,
    val isInRange: Boolean,
    val isSnowDay: Boolean,
)

@Serializable
data class TrackRecordResponse(
    val resortSlug: String,
    val resortName: String,
    val timezone: String,
    val truth: TrackRecordTruth = TrackRecordTruth.UNKNOWN,
    val truthNote: String,
    val headline: String,
    val score: TrackRecordScore? = null,
    val days: List<TrackRecordDay> = emptyList(),
)
