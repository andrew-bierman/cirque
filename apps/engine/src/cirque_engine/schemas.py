"""Pydantic v2 contracts matching packages/contracts camelCase JSON schemas 1:1."""

from __future__ import annotations

from typing import Any, ClassVar, Literal

from pydantic import BaseModel, ConfigDict, Field, SerializerFunctionWrapHandler, model_serializer


def to_cirque_camel(snake: str) -> str:
    """Convert snake_case to camelCase while preserving lowercase unit suffixes after digits."""
    parts = snake.split("_")
    head = parts[0]
    tail = [part if part[0].isdigit() else part.capitalize() for part in parts[1:] if part]
    return head + "".join(tail)


class CamelModel(BaseModel):
    """Base model configured for camelCase JSON aliases with Pythonic snake_case attributes."""

    model_config = ConfigDict(
        alias_generator=to_cirque_camel,
        populate_by_name=True,
        extra="forbid",
    )

    _omit_none_fields: ClassVar[frozenset[str]] = frozenset()

    @model_serializer(mode="wrap")
    def _serialize_model(
        self,
        handler: SerializerFunctionWrapHandler,
    ) -> dict[str, Any]:
        data = handler(self)
        if self._omit_none_fields and isinstance(data, dict):
            for snake_name in self._omit_none_fields:
                camel_name = to_cirque_camel(snake_name)
                if data.get(snake_name) is None:
                    data.pop(snake_name, None)
                if data.get(camel_name) is None:
                    data.pop(camel_name, None)
        return data


SeasonMode = Literal["winter", "summer"]
LightningRisk = Literal["low", "moderate", "high"]
TrailCondition = Literal["Dry Alpine", "Wet / Muddy", "High-Alpine Snowpack", "Stormy"]
ElevationBandKey = Literal["base", "mid", "summit"]
StationNetwork = Literal["SNOTEL", "MESOWEST", "GHCN", "SLF", "OTHER"]
SnowQuality = Literal[
    "blower",
    "dry_powder",
    "packed_powder",
    "wet_heavy",
    "wind_affected",
    "mixed_rain_snow",
    "dry",
]
WindHoldRisk = Literal["low", "moderate", "high"]
CacheStatus = Literal["live", "hit", "stale", "fallback"]
ModelCategory = Literal["cirque_ml", "nwp_global", "nwp_regional", "nws_blend", "baseline"]
LiveVerificationSource = Literal["d1", "empty"]
StationReadingField = Literal["sweMm", "snow24hCm", "snow72hCm", "tempC"]
AlertsStatus = Literal["current", "unavailable", "not_covered"]
AlertSeverity = Literal["extreme", "severe", "moderate", "minor", "unknown"]


class ElevationBand(CamelModel):
    _omit_none_fields: ClassVar[frozenset[str]] = frozenset({"aspect_deg", "slope_deg"})

    key: ElevationBandKey
    label: str
    elevation_m: float
    elevation_ft: float
    aspect_deg: float | None = Field(default=None, ge=0, le=360)
    slope_deg: float | None = Field(default=None, ge=0, le=90)


class StationRef(CamelModel):
    network: StationNetwork
    station_id: str
    name: str
    elevation_m: float
    latitude: float
    longitude: float


class ResortBands(CamelModel):
    base: ElevationBand
    mid: ElevationBand
    summit: ElevationBand


class Resort(CamelModel):
    _omit_none_fields: ClassVar[frozenset[str]] = frozenset({"nws_grid_id"})

    slug: str
    name: str
    region: str
    country: str
    timezone: str
    latitude: float
    longitude: float
    primary_aspect: str
    featured: bool = False
    bands: ResortBands
    stations: list[StationRef]
    nws_grid_id: str | None = None


class SnowRange(CamelModel):
    p10_cm: float = Field(ge=0)
    p50_cm: float = Field(ge=0)
    p90_cm: float = Field(ge=0)


class HourlyPoint(CamelModel):
    time: str
    temp_c: float
    apparent_temp_c: float
    precip_mm: float = Field(ge=0)
    snowfall_cm: float = Field(ge=0)
    snow_p10_cm: float = Field(ge=0)
    snow_p90_cm: float = Field(ge=0)
    slr: float = Field(ge=0)
    wind_kph: float = Field(ge=0)
    wind_gust_kph: float = Field(ge=0)
    wind_dir_deg: float = Field(ge=0, le=360)
    freezing_level_m: float
    snow_line_m: float
    precip_prob_pct: float = Field(ge=0, le=100)
    cloud_cover_pct: float = Field(ge=0, le=100)
    visibility_m: float = Field(ge=0)
    snow_quality: SnowQuality


class DailySummary(CamelModel):
    date: str
    day_name: str
    snow: SnowRange
    overnight_snow_cm: float = Field(ge=0)
    daytime_snow_cm: float = Field(ge=0)
    precip_mm: float = Field(ge=0)
    temp_min_c: float
    temp_max_c: float
    wind_max_kph: float = Field(ge=0)
    gust_max_kph: float = Field(ge=0)
    avg_slr: float = Field(ge=0)
    snow_line_min_m: float
    snow_line_max_m: float
    snow_quality: SnowQuality
    confidence_pct: float = Field(ge=0, le=100)
    powder_score: float = Field(ge=0, le=10)
    summary: str


class ModelBreakdown(CamelModel):
    model_id: str
    display_name: str
    provider: str
    resolution_km: float
    weight: float = Field(ge=0, le=1)
    snow_24h_cm: float = Field(ge=0)
    snow_48h_cm: float = Field(ge=0)
    snow_7d_cm: float = Field(ge=0)
    initialized_at: str


class StormBriefing(CamelModel):
    headline: str
    powder_day_alert: bool
    best_window: str
    snow_quality_note: str
    wind_hold_risk: WindHoldRisk
    model_agreement_pct: float = Field(ge=0, le=100)


class Provenance(CamelModel):
    generated_at: str
    engine_version: str
    ml_model_version: str
    models_used: list[str]
    data_sources: list[str]
    cache_status: CacheStatus


class SummerMetrics(CamelModel):
    trail_score: float = Field(ge=0, le=10)
    lightning_risk: LightningRisk
    convective_window: str
    trail_condition: TrailCondition
    precip_24h_mm: float = Field(ge=0)
    peak_gust_24h_kph: float = Field(ge=0)


class PeakSnowHour(CamelModel):
    time: str
    snowfall_cm: float = Field(ge=0)
    slr: float = Field(ge=0)


class PeakGustHour(CamelModel):
    time: str
    wind_gust_kph: float = Field(ge=0)
    wind_kph: float = Field(ge=0)


class HourlyHighlights(CamelModel):
    peak_snow_hour: PeakSnowHour | None
    peak_gust_hour: PeakGustHour | None
    min_temp_c: float
    max_temp_c: float
    min_snow_line_m: float | None
    max_snow_line_m: float | None
    total_24h_snow_cm: float = Field(ge=0)
    total_72h_snow_cm: float = Field(ge=0)
    total_7d_snow_cm: float = Field(ge=0)


class BandForecast(CamelModel):
    _omit_none_fields: ClassVar[frozenset[str]] = frozenset(
        {"hourly_highlights", "microclimate_note", "summer_metrics"}
    )

    band: ElevationBandKey
    elevation_m: float
    elevation_ft: float
    snow_overnight_cm: float = Field(ge=0)
    snow_24h: SnowRange
    snow_48h: SnowRange
    snow_7d: SnowRange
    current_temp_c: float
    current_wind_kph: float = Field(ge=0)
    avg_slr_24h: float = Field(ge=0)
    snow_quality: SnowQuality
    powder_score: float = Field(ge=0, le=10)
    hourly: list[HourlyPoint]
    daily: list[DailySummary]
    hourly_highlights: HourlyHighlights | None = None
    microclimate_note: str | None = None
    summer_metrics: SummerMetrics | None = None


class ForecastBands(CamelModel):
    base: BandForecast
    mid: BandForecast
    summit: BandForecast


class ForecastResponse(CamelModel):
    resort_slug: str
    resort_name: str
    region: str
    timezone: str
    briefing: StormBriefing
    bands: ForecastBands
    models: list[ModelBreakdown]
    provenance: Provenance


class CompareResortItem(CamelModel):
    _omit_none_fields: ClassVar[frozenset[str]] = frozenset({"generated_at", "stale"})

    slug: str
    name: str
    region: str
    country: str
    mid_elevation_m: float
    snow_24h: SnowRange
    snow_48h: SnowRange
    snow_7d: SnowRange
    avg_slr_24h: float
    snow_quality: SnowQuality
    powder_score: float
    confidence_pct: float
    current_temp_c: float
    wind_hold_risk: WindHoldRisk
    generated_at: str | None = None
    stale: bool | None = None


class DashboardResponse(CamelModel):
    _omit_none_fields: ClassVar[frozenset[str]] = frozenset({"unavailable_slugs"})

    generated_at: str
    engine_version: str
    ml_model_version: str
    leaders: list[CompareResortItem]
    total_resorts_tracked: int = Field(ge=0)
    active_storm_count: int = Field(ge=0)
    max_snow_7d_cm: float = Field(ge=0)
    top_resort_slug: str | None
    summary_headline: str
    unavailable_slugs: list[str] | None = None


class SnotelObservation(CamelModel):
    _omit_none_fields: ClassVar[frozenset[str]] = frozenset({"density_pct", "missing"})

    station_id: str
    station_name: str
    network: str
    elevation_m: float
    observed_at: str
    snow_depth_cm: float = Field(ge=0)
    swe_mm: float = Field(ge=0)
    snow_24h_cm: float = Field(ge=0)
    snow_72h_cm: float = Field(ge=0)
    temp_c: float
    density_pct: float | None = Field(default=None, ge=0, le=100)
    missing: list[StationReadingField] | None = None


class UnavailableStation(CamelModel):
    station_id: str
    station_name: str


class ObservationsResponse(CamelModel):
    _omit_none_fields: ClassVar[frozenset[str]] = frozenset({"unavailable_stations"})

    resort_slug: str
    resort_name: str
    stations: list[SnotelObservation]
    updated_at: str
    unavailable_stations: list[UnavailableStation] | None = None


class ModelMetric(CamelModel):
    model_id: str
    display_name: str
    category: ModelCategory
    mae_cm: float = Field(ge=0)
    rmse_cm: float = Field(ge=0)
    bias_cm: float
    slr_mae: float = Field(ge=0)
    brier_score_15cm: float = Field(ge=0, le=1)
    skill_score_vs_raw: float
    sample_count: int = Field(ge=0)


class HorizonAccuracy(CamelModel):
    horizon_hours: int = Field(gt=0)
    cirque_mae_cm: float = Field(ge=0)
    raw_nwp_mae_cm: float = Field(ge=0)
    nws_mae_cm: float = Field(ge=0)
    improvement_pct: float


class AccuracyScorecard(CamelModel):
    benchmark_name: str
    powder_bench_compatible: bool
    evaluation_period: str
    reference_station: str
    region: str
    updated_at: str
    models: list[ModelMetric]
    horizons: list[HorizonAccuracy]
    notes: list[str]


class LiveModelVerification(CamelModel):
    model_id: str
    display_name: str
    sample_count: int = Field(ge=0)
    mae_cm: float = Field(ge=0)
    crps_cm: float = Field(ge=0)
    coverage_80pct: float | None = Field(ge=0, le=1)
    brier_12in: float = Field(ge=0, le=1)


class LiveVerificationBreakdown(CamelModel):
    key: str
    label: str
    sample_count: int = Field(ge=0)
    mae_cm: float = Field(ge=0)
    crps_cm: float = Field(ge=0)
    coverage_80pct: float | None = Field(ge=0, le=1)
    brier_12in: float = Field(ge=0, le=1)


class LiveVerificationSummary(CamelModel):
    _omit_none_fields: ClassVar[frozenset[str]] = frozenset({"regions", "edge_models"})

    sample_count: int = Field(ge=0)
    last_verified_at: str | None
    source: LiveVerificationSource
    models: list[LiveModelVerification]
    regions: list[LiveVerificationBreakdown] | None = None
    edge_models: list[LiveVerificationBreakdown] | None = None


class WeatherAlert(CamelModel):
    id: str
    event: str
    severity: AlertSeverity
    headline: str
    description: str
    starts_at: str
    expires_at: str
    source: str


class AlertsResponse(CamelModel):
    _omit_none_fields: ClassVar[frozenset[str]] = frozenset({"status"})

    resort_slug: str
    resort_name: str
    alerts: list[WeatherAlert]
    updated_at: str
    status: AlertsStatus | None = None


class SearchLocationResult(CamelModel):
    _omit_none_fields: ClassVar[frozenset[str]] = frozenset({"slug"})

    slug: str | None = None
    name: str
    region: str
    country: str
    latitude: float
    longitude: float
    elevation_m: float
    timezone: str
    is_curated: bool
