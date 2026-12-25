"""End-to-end mountain forecast assembly combining ingest, physics downscaling, and ML."""

from __future__ import annotations

import json
import math
from collections import defaultdict
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

from cirque_engine import __version__
from cirque_engine.ingest.nws import NwsClient
from cirque_engine.ingest.open_meteo import (
    OpenMeteoClient,
    OpenMeteoHourlyPoint,
    OpenMeteoModelRun,
    select_models_for_resort,
)
from cirque_engine.ingest.snotel import SnotelClient
from cirque_engine.ml.bias_blend import (
    BiasBlendConfig,
    blend_model_precip,
    calibrate_snow_quantiles,
    default_bias_blend_config,
)
from cirque_engine.ml.features import StormFeatureInput
from cirque_engine.ml.slr_model import SlrEnsembleModel
from cirque_engine.ml.train import default_weights_path
from cirque_engine.physics.elevation import downscale_band_meteorology
from cirque_engine.physics.snow_quality import (
    classify_snow_quality,
    compute_powder_score,
    compute_wind_hold_risk,
    kuchera_slr,
)
from cirque_engine.schemas import (
    BandForecast,
    CacheStatus,
    DailySummary,
    ElevationBand,
    ForecastBands,
    ForecastResponse,
    HourlyPoint,
    ModelBreakdown,
    Provenance,
    Resort,
    SnowQuality,
    SnowRange,
    StormBriefing,
)


class WeightsLoadError(ValueError):
    """Raised when a model_weights.json artifact exists but cannot be used."""


SUPPORTED_WEIGHTS_SCHEMA_VERSIONS: frozenset[int] = frozenset({1})


def _first_non_finite_path(node: object, path: str = "$") -> str | None:
    """Return the JSON path of the first NaN/Infinity number in ``node``, if any."""
    if isinstance(node, bool):
        return None
    if isinstance(node, float):
        return None if math.isfinite(node) else path
    if isinstance(node, dict):
        for key, val in node.items():
            hit = _first_non_finite_path(val, f"{path}.{key}")
            if hit is not None:
                return hit
    elif isinstance(node, list):
        for idx, val in enumerate(node):
            hit = _first_non_finite_path(val, f"{path}[{idx}]")
            if hit is not None:
                return hit
    return None


def load_ml_artifacts(
    weights_path: Path | str | None = None,
) -> tuple[SlrEnsembleModel, BiasBlendConfig]:
    """Load trained JSON model weights, validating the artifact before use.

    Fallback contract:

    * ``weights_path=None`` and the packaged default artifact is absent -> physics/prior
      models (``SlrEnsembleModel()`` + ``default_bias_blend_config()``).
    * An explicit ``weights_path`` that does not exist -> ``FileNotFoundError`` (a typo must
      not silently downgrade the forecast to priors).
    * A file that exists but is unreadable, not JSON, not a weights object, an unsupported
      ``schemaVersion``, or contains NaN/Infinity -> ``WeightsLoadError`` naming the path.
    """
    explicit = weights_path is not None
    target = Path(weights_path) if weights_path is not None else default_weights_path()
    if not target.exists():
        if explicit:
            raise FileNotFoundError(f"Model weights file not found: {target}")
        return SlrEnsembleModel(), default_bias_blend_config()
    if not target.is_file():
        raise WeightsLoadError(f"Model weights path is not a file: {target}")

    try:
        raw = json.loads(target.read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise WeightsLoadError(f"Model weights file {target} is not readable JSON: {exc}") from exc

    if not isinstance(raw, dict):
        raise WeightsLoadError(
            f"Model weights file {target} must contain a JSON object, got {type(raw).__name__}"
        )
    if "slrModel" not in raw and "biasBlend" not in raw:
        raise WeightsLoadError(
            f"Model weights file {target} has neither 'slrModel' nor 'biasBlend'; "
            "is this a cirque-engine model_weights.json artifact?"
        )
    version = raw.get("schemaVersion")
    if version is not None and (
        isinstance(version, bool)
        or not isinstance(version, int)
        or version not in SUPPORTED_WEIGHTS_SCHEMA_VERSIONS
    ):
        raise WeightsLoadError(
            f"Model weights file {target} has unsupported schemaVersion {version!r} "
            f"(supported: {sorted(SUPPORTED_WEIGHTS_SCHEMA_VERSIONS)})"
        )
    for key in ("slrModel", "biasBlend"):
        if key in raw and not isinstance(raw[key], dict):
            raise WeightsLoadError(f"Model weights file {target}: '{key}' must be a JSON object")
    bad_path = _first_non_finite_path(raw)
    if bad_path is not None:
        raise WeightsLoadError(
            f"Model weights file {target} contains a non-finite number at {bad_path}"
        )

    try:
        slr_model = SlrEnsembleModel.from_dict(raw.get("slrModel", {}))
        bias_cfg = BiasBlendConfig.from_dict(raw.get("biasBlend", {}))
    except (ValueError, TypeError, AttributeError, KeyError, IndexError) as exc:
        raise WeightsLoadError(f"Model weights file {target} is invalid: {exc}") from exc
    return slr_model, bias_cfg


def weights_data_source(weights_path: Path | str | None = None) -> str | None:
    """Return the ``dataSource`` provenance tag of a weights artifact, if it has one.

    ``train_pipeline`` stamps every export with ``csv:<file>`` or the synthetic-benchmark
    tag. Artifacts written before that tag existed, a missing default artifact, and files
    that cannot be parsed all return ``None``; ``load_ml_artifacts`` is what reports a
    damaged file.
    """
    target = Path(weights_path) if weights_path is not None else default_weights_path()
    try:
        raw = json.loads(target.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    source = raw.get("dataSource") if isinstance(raw, dict) else None
    return source if isinstance(source, str) else None


def _resolve_now(now: datetime | None, tz: ZoneInfo) -> datetime:
    if now is None:
        return datetime.now(tz)
    return now.replace(tzinfo=tz) if now.tzinfo is None else now.astimezone(tz)


def build_offline_model_runs(
    resort: Resort,
    hours: int = 360,
    now: datetime | None = None,
) -> list[OpenMeteoModelRun]:
    """Deterministic synthetic NWP runs when offline or upstream APIs are unavailable.

    These are NOT weather data: the output is a fixed storm-shaped waveform that only depends
    on the resort and the start hour (``now``, default wall-clock). Forecasts built from it
    are marked ``cacheStatus="fallback"`` with data source "Cirque Offline NWP Fallback".
    """
    tz = ZoneInfo(resort.timezone)
    now_local = _resolve_now(now, tz)
    start = now_local.replace(minute=0, second=0, microsecond=0)
    init_ts = (
        now_local.astimezone(UTC)
        .replace(minute=0, second=0, microsecond=0)
        .isoformat()
        .replace("+00:00", "Z")
    )
    specs = select_models_for_resort(resort.latitude, resort.longitude, country=resort.country)
    runs: list[OpenMeteoModelRun] = []

    for m_idx, spec in enumerate(specs):
        hourly: list[OpenMeteoHourlyPoint] = []
        model_bias = 0.94 + 0.03 * ((m_idx % 4) - 1)
        for h in range(hours):
            t_dt = start + timedelta(hours=h)
            diurnal = math.sin((t_dt.hour - 5) * math.pi / 12.0)
            storm_wave = max(0.0, math.sin((h + 6) * math.pi / 24.0)) if h < 72 else 0.2
            raw_p = 1.6 * storm_wave * model_bias if storm_wave > 0.25 else 0.0
            precip = round(max(0.0, raw_p), 2)
            temp = round(-5.5 + 2.2 * diurnal - 1.5 * storm_wave, 2)
            rh = 90.0 if precip > 0 else 72.0
            wind = round(16.0 + 12.0 * storm_wave + (m_idx % 3) * 2.0, 1)
            slr_est = kuchera_slr(temp, rh, wind)
            hourly.append(
                OpenMeteoHourlyPoint(
                    time=t_dt.isoformat(),
                    temp_c=temp,
                    rh_pct=rh,
                    apparent_temp_c=round(temp - 4.0, 1),
                    precip_mm=precip,
                    raw_snowfall_cm=round((precip * slr_est) / 10.0, 2),
                    precip_prob_pct=85.0 if precip > 0.2 else 20.0,
                    cloud_cover_pct=92.0 if precip > 0 else 35.0,
                    visibility_m=900.0 if precip > 0.5 else 16000.0,
                    wind_kph=wind,
                    wind_gust_kph=round(wind * 1.55, 1),
                    wind_dir_deg=300.0,
                    freezing_level_m=round(resort.bands.base.elevation_m - 650.0, 1),
                    temp_500hpa_c=round(temp - 17.5, 1),
                )
            )
        runs.append(
            OpenMeteoModelRun(
                model_id=spec.model_id,
                open_meteo_id=spec.open_meteo_id,
                display_name=spec.display_name,
                provider=spec.provider,
                resolution_km=spec.resolution_km,
                elevation_m=resort.bands.base.elevation_m,
                initialized_at=init_ts,
                hourly=hourly,
            )
        )
    return runs


def _dominant_quality(qualities: list[SnowQuality]) -> SnowQuality:
    if not qualities:
        return "dry"
    counts: dict[SnowQuality, int] = defaultdict(int)
    for q in qualities:
        counts[q] += 1
    # Prefer active snow descriptors over 'dry' if snow occurred
    non_dry = {k: v for k, v in counts.items() if k != "dry"}
    pool = non_dry or counts
    return max(pool.items(), key=lambda item: item[1])[0]


def _summarize_day(snow_cm: float, quality: SnowQuality, wind_max_kph: float) -> str:
    label = quality.replace("_", " ")
    if snow_cm >= 15.0:
        return f"Significant {label} accumulation; peak wind {wind_max_kph:.0f} kph."
    if snow_cm >= 4.0:
        return f"Light-to-moderate {label} showers with mountain winds to {wind_max_kph:.0f} kph."
    if wind_max_kph >= 45.0:
        return f"Mostly dry with brisk ridge winds peaking near {wind_max_kph:.0f} kph."
    return "Quiet mountain weather with seasonal alpine temperatures."


def _parse_iso_sort_key(ts: str) -> tuple[int, float, str]:
    try:
        dt = datetime.fromisoformat(ts.replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=UTC)
        return (0, dt.timestamp(), ts)
    except ValueError:
        return (1, 0.0, ts)


def anchor_runs_to_now(
    runs: list[OpenMeteoModelRun],
    timezone: str,
    now: datetime | None = None,
) -> list[OpenMeteoModelRun]:
    """Drop hourly points that are already in the past so hour 0 is the current hour.

    Open-Meteo returns each forecast day from local midnight, so without anchoring the
    "next 24h" window, ``current_temp_c`` and the best-window pick would cover hours that
    have already happened. Mirrors ``findAnchorHourIndex`` in packages/weather-core
    (30-minute grace; keep the untrimmed series if fewer than 24 future hours remain).
    Naive timestamps are interpreted in the resort ``timezone``.
    """
    tz = ZoneInfo(timezone)
    cutoff = _resolve_now(now, tz) - timedelta(minutes=30)

    def _is_current(ts: str) -> bool:
        try:
            dt = datetime.fromisoformat(ts.replace("Z", "+00:00"))
        except ValueError:
            return True
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=tz)
        return dt >= cutoff

    anchored: list[OpenMeteoModelRun] = []
    for run in runs:
        kept = [pt for pt in run.hourly if _is_current(pt.time)]
        if kept:
            anchored.append(replace(run, hourly=kept))
    if max((len(r.hourly) for r in anchored), default=0) < 24:
        return runs
    return anchored


def drop_unusable_hours(runs: list[OpenMeteoModelRun]) -> list[OpenMeteoModelRun]:
    """Remove hours a model did not really forecast (NaN temperature or precipitation).

    The model sits those hours out of the consensus instead of voting "0 mm" or "0.0 C";
    a run with no usable hour left is dropped, exactly as if its request had failed.
    """
    usable: list[OpenMeteoModelRun] = []
    for run in runs:
        kept = [
            pt for pt in run.hourly if math.isfinite(pt.temp_c) and math.isfinite(pt.precip_mm)
        ]
        if len(kept) == len(run.hourly):
            usable.append(run)
        elif kept:
            usable.append(replace(run, hourly=kept))
    return usable


def _circular_mean_deg(angles_deg: list[float]) -> float:
    if not angles_deg:
        return 0.0
    sin_sum = sum(math.sin(math.radians(a)) for a in angles_deg)
    cos_sum = sum(math.cos(math.radians(a)) for a in angles_deg)
    if abs(sin_sum) < 1e-12 and abs(cos_sum) < 1e-12:
        return angles_deg[0] % 360.0
    return math.degrees(math.atan2(sin_sum, cos_sum)) % 360.0


def _build_band_forecast(
    band: ElevationBand,
    runs: list[OpenMeteoModelRun],
    slr_model: SlrEnsembleModel,
    bias_cfg: BiasBlendConfig,
    agreement_pct: float,
) -> BandForecast:
    non_empty_runs = drop_unusable_hours(runs)
    if not non_empty_runs:
        raise ValueError("Cannot build band forecast: no hourly model points available")

    run_points: list[tuple[OpenMeteoModelRun, dict[str, OpenMeteoHourlyPoint]]] = [
        (r, {pt.time: pt for pt in r.hourly}) for r in non_empty_runs
    ]
    all_times = sorted(
        {ts for _, pt_map in run_points for ts in pt_map},
        key=_parse_iso_sort_key,
    )
    if not all_times:
        raise ValueError("Cannot build band forecast: no hourly model points available")

    hourly_points: list[HourlyPoint] = []
    by_day: dict[str, list[HourlyPoint]] = defaultdict(list)

    for idx, time_str in enumerate(all_times):
        active_pairs = [(r, pt_map[time_str]) for r, pt_map in run_points if time_str in pt_map]

        # Downscale each model's precip & temp to this elevation band
        band_precips: dict[str, float] = {}
        band_temps: list[float] = []
        band_rhs: list[float] = []
        band_winds: list[float] = []
        band_gusts: list[float] = []
        band_wdirs: list[float] = []
        band_frz: list[float] = []
        band_snow_lines: list[float] = []
        band_lapses: list[float] = []
        t500_vals: list[float] = []
        probs: list[float] = []
        clouds: list[float] = []
        vis_vals: list[float] = []
        app_temps: list[float] = []

        for r, pt in active_pairs:
            ds = downscale_band_meteorology(
                band=band,
                ref_elevation_m=r.elevation_m,
                ref_temp_c=pt.temp_c,
                ref_precip_mm=pt.precip_mm,
                rh_pct=pt.rh_pct,
                wind_kph=pt.wind_kph,
                wind_gust_kph=pt.wind_gust_kph,
                wind_dir_deg=pt.wind_dir_deg,
                nwp_freezing_level_m=pt.freezing_level_m,
            )
            band_precips[r.model_id] = ds.precip_mm
            band_temps.append(ds.temp_c)
            band_rhs.append(pt.rh_pct)
            band_winds.append(ds.wind_kph)
            band_gusts.append(ds.wind_gust_kph)
            band_wdirs.append(pt.wind_dir_deg)
            band_frz.append(ds.freezing_level_m)
            band_snow_lines.append(ds.snow_line_m)
            band_lapses.append(ds.lapse_rate_c_per_km)
            app_temps.append(ds.apparent_temp_c)
            probs.append(pt.precip_prob_pct)
            clouds.append(pt.cloud_cover_pct)
            vis_vals.append(pt.visibility_m)
            if pt.temp_500hpa_c is not None:
                t500_vals.append(pt.temp_500hpa_c)

        p10_mm, p50_mm, p90_mm, _ = blend_model_precip(
            band_precips,
            bias_cfg,
            horizon_hours=float(idx + 1),
        )
        mean_temp = sum(band_temps) / len(band_temps)
        mean_rh = sum(band_rhs) / len(band_rhs)
        mean_wind = sum(band_winds) / len(band_winds)
        mean_gust = sum(band_gusts) / len(band_gusts)
        mean_wdir = _circular_mean_deg(band_wdirs)
        mean_frz = sum(band_frz) / len(band_frz)
        mean_snow_line = sum(band_snow_lines) / len(band_snow_lines)
        mean_lapse = sum(band_lapses) / len(band_lapses)
        mean_t500 = (sum(t500_vals) / len(t500_vals)) if t500_vals else None

        feat = StormFeatureInput(
            temp_c=mean_temp,
            rh_pct=mean_rh,
            wind_kph=mean_wind,
            precip_mm=p50_mm,
            lapse_rate=mean_lapse,
            elevation_m=band.elevation_m,
            aspect_deg=0.0 if band.aspect_deg is None else band.aspect_deg,
            slope_deg=20.0 if band.slope_deg is None else band.slope_deg,
            temp_500hpa_proxy=mean_t500,
        )
        slr = slr_model.predict_sample(feat)
        # Not calibrated per hour: the trained snow calibration (scale + offset) is fitted on
        # whole-storm totals, and how it should reach hourly values is an open modelling question.
        snow_p10, snow_p50, snow_p90 = calibrate_snow_quantiles(p10_mm, p50_mm, p90_mm, slr=slr)
        quality = classify_snow_quality(
            temp_c=mean_temp,
            slr=slr,
            wind_kph=mean_wind,
            precip_mm=p50_mm,
            snowfall_cm=snow_p50,
            elevation_m=band.elevation_m,
            snow_line_m=mean_snow_line,
        )

        hp = HourlyPoint(
            time=time_str,
            temp_c=round(mean_temp, 1),
            apparent_temp_c=round(sum(app_temps) / len(app_temps), 1),
            precip_mm=round(p50_mm, 2),
            snowfall_cm=snow_p50,
            snow_p10_cm=snow_p10,
            snow_p90_cm=snow_p90,
            slr=round(slr, 1),
            wind_kph=round(mean_wind, 1),
            wind_gust_kph=round(mean_gust, 1),
            wind_dir_deg=round(mean_wdir, 0) % 360.0,
            freezing_level_m=round(mean_frz, 0),
            snow_line_m=round(mean_snow_line, 0),
            precip_prob_pct=round(sum(probs) / len(probs), 0),
            cloud_cover_pct=round(sum(clouds) / len(clouds), 0),
            visibility_m=round(sum(vis_vals) / len(vis_vals), 0),
            snow_quality=quality,
        )
        hourly_points.append(hp)
        by_day[time_str[:10]].append(hp)

    def _window_range(hours_slice: list[HourlyPoint]) -> SnowRange:
        return SnowRange(
            p10_cm=round(sum(h.snow_p10_cm for h in hours_slice), 1),
            p50_cm=round(sum(h.snowfall_cm for h in hours_slice), 1),
            p90_cm=round(sum(h.snow_p90_cm for h in hours_slice), 1),
        )

    h24 = hourly_points[:24]
    h48 = hourly_points[:48]
    h168 = hourly_points[:168]
    overnight_24 = [
        h for h in h24 if int(h.time[11:13]) < 7 or int(h.time[11:13]) >= 19
    ]
    snow_overnight = round(sum(h.snowfall_cm for h in overnight_24), 1)
    snow_24h = _window_range(h24)
    snow_48h = _window_range(h48)
    snow_7d = _window_range(h168)

    wet_slrs = [h.slr for h in h24 if h.snowfall_cm > 0.05]
    avg_slr_24h = round(sum(wet_slrs) / len(wet_slrs), 1) if wet_slrs else round(
        sum(h.slr for h in h24) / max(1, len(h24)), 1
    )
    band_quality = _dominant_quality([h.snow_quality for h in h24])
    cur = hourly_points[0]
    band_powder_score = compute_powder_score(
        snow_24h_cm=snow_24h.p50_cm,
        avg_slr=avg_slr_24h,
        wind_kph=max((h.wind_kph for h in h24), default=cur.wind_kph),
        snow_quality=band_quality,
    )

    daily_summaries: list[DailySummary] = []
    for day_str in sorted(by_day.keys())[:15]:
        pts = by_day[day_str]
        dt_day = datetime.fromisoformat(day_str)
        day_range = _window_range(pts)
        overnight_pts = [p for p in pts if int(p.time[11:13]) < 7 or int(p.time[11:13]) >= 19]
        daytime_pts = [p for p in pts if 7 <= int(p.time[11:13]) < 19]
        day_wet_slrs = [p.slr for p in pts if p.snowfall_cm > 0.05]
        day_avg_slr = round(sum(day_wet_slrs) / len(day_wet_slrs), 1) if day_wet_slrs else round(
            sum(p.slr for p in pts) / max(1, len(pts)), 1
        )
        day_q = _dominant_quality([p.snow_quality for p in pts])
        wind_max = max(p.wind_kph for p in pts)
        gust_max = max(p.wind_gust_kph for p in pts)
        daily_summaries.append(
            DailySummary(
                date=day_str,
                day_name=dt_day.strftime("%a"),
                snow=day_range,
                overnight_snow_cm=round(sum(p.snowfall_cm for p in overnight_pts), 1),
                daytime_snow_cm=round(sum(p.snowfall_cm for p in daytime_pts), 1),
                precip_mm=round(sum(p.precip_mm for p in pts), 1),
                temp_min_c=round(min(p.temp_c for p in pts), 1),
                temp_max_c=round(max(p.temp_c for p in pts), 1),
                wind_max_kph=round(wind_max, 1),
                gust_max_kph=round(gust_max, 1),
                avg_slr=day_avg_slr,
                snow_line_min_m=round(min(p.snow_line_m for p in pts), 0),
                snow_line_max_m=round(max(p.snow_line_m for p in pts), 0),
                snow_quality=day_q,
                confidence_pct=round(agreement_pct, 0),
                powder_score=compute_powder_score(day_range.p50_cm, day_avg_slr, wind_max, day_q),
                summary=_summarize_day(day_range.p50_cm, day_q, wind_max),
            )
        )

    return BandForecast(
        band=band.key,
        elevation_m=band.elevation_m,
        elevation_ft=band.elevation_ft,
        snow_overnight_cm=snow_overnight,
        snow_24h=snow_24h,
        snow_48h=snow_48h,
        snow_7d=snow_7d,
        current_temp_c=cur.temp_c,
        current_wind_kph=cur.wind_kph,
        avg_slr_24h=avg_slr_24h,
        snow_quality=band_quality,
        powder_score=band_powder_score,
        hourly=hourly_points,
        daily=daily_summaries,
    )


async def generate_resort_forecast(
    resort: Resort,
    offline: bool = False,
    weights_path: Path | str | None = None,
    now: datetime | None = None,
) -> ForecastResponse:
    """Ingest live (or offline fallback) NWP runs and build a complete ForecastResponse.

    Degraded paths:

    * Weights: see ``load_ml_artifacts`` (missing default artifact -> priors; an explicit
      missing or corrupt ``weights_path`` raises before any network call).
    * Open-Meteo unavailable (HTTP error, timeout, malformed JSON, no usable hours) or
      ``offline=True`` -> synthetic ``build_offline_model_runs`` waveform, flagged with
      ``provenance.cache_status == "fallback"`` and data source "Cirque Offline NWP Fallback".
      Callers that publish forecasts must check that flag.
    * SNOTEL / NWS failures are non-fatal; they only affect ``provenance.data_sources``.

    ``now`` pins the forecast anchor hour (and ``generated_at``) for reproducible runs.
    """
    slr_model, bias_cfg = load_ml_artifacts(weights_path)
    data_sources = ["Open-Meteo"]
    cache_status: CacheStatus = "live"

    runs: list[OpenMeteoModelRun] = []
    if not offline:
        om_client = OpenMeteoClient()
        try:
            runs = await om_client.fetch_multi_model(
                latitude=resort.latitude,
                longitude=resort.longitude,
                timezone=resort.timezone,
                forecast_days=15,
                elevation_m=resort.bands.base.elevation_m,
                country=resort.country,
            )
        except Exception:
            runs = []
        runs = drop_unusable_hours(runs)
        if runs:
            runs = anchor_runs_to_now(runs, resort.timezone, now)

        if resort.stations:
            try:
                obs = await SnotelClient().fetch_resort_observations(resort)
                if obs.stations:
                    data_sources.append("USDA NRCS SNOTEL")
            except Exception:
                pass
        if resort.country == "US":
            try:
                nws_pts = await NwsClient().fetch_hourly_baseline(resort)
                if nws_pts:
                    data_sources.append("NOAA NWS")
            except Exception:
                pass

    if not runs:
        runs = build_offline_model_runs(resort, now=now)
        cache_status = "fallback"
        data_sources = ["Cirque Offline NWP Fallback"]

    # Compute model breakdown at mid-mountain elevation
    mid_24_totals: list[float] = []
    model_breakdowns: list[ModelBreakdown] = []
    _, _, _, norm_weights = blend_model_precip(
        {r.model_id: 1.0 for r in runs},
        bias_cfg,
        horizon_hours=24.0,
    )
    for r in runs:
        s24 = sum(p.raw_snowfall_cm for p in r.hourly[:24])
        s48 = sum(p.raw_snowfall_cm for p in r.hourly[:48])
        s7d = sum(p.raw_snowfall_cm for p in r.hourly[:168])
        mid_24_totals.append(s24)
        model_breakdowns.append(
            ModelBreakdown(
                model_id=r.model_id,
                display_name=r.display_name,
                provider=r.provider,
                resolution_km=r.resolution_km,
                weight=round(norm_weights.get(r.model_id, 1.0 / len(runs)), 3),
                snow_24h_cm=round(s24, 1),
                snow_48h_cm=round(s48, 1),
                snow_7d_cm=round(s7d, 1),
                initialized_at=r.initialized_at,
            )
        )

    mean_24 = sum(mid_24_totals) / max(1, len(mid_24_totals))
    spread_24 = (
        math.sqrt(sum((x - mean_24) ** 2 for x in mid_24_totals) / len(mid_24_totals))
        if mid_24_totals
        else 0.0
    )
    agreement_pct = round(max(45.0, min(96.0, 94.0 - (spread_24 / max(2.0, mean_24)) * 45.0)), 0)

    base_fc = _build_band_forecast(resort.bands.base, runs, slr_model, bias_cfg, agreement_pct)
    mid_fc = _build_band_forecast(resort.bands.mid, runs, slr_model, bias_cfg, agreement_pct)
    summit_fc = _build_band_forecast(resort.bands.summit, runs, slr_model, bias_cfg, agreement_pct)

    summit_wind_max = max(
        (h.wind_kph for h in summit_fc.hourly[:24]),
        default=summit_fc.current_wind_kph,
    )
    summit_gust_max = max(
        (h.wind_gust_kph for h in summit_fc.hourly[:24]),
        default=summit_wind_max * 1.4,
    )
    wind_risk = compute_wind_hold_risk(summit_wind_max, summit_gust_max)
    powder_alert = mid_fc.snow_24h.p50_cm >= 15.0 or mid_fc.snow_overnight_cm >= 12.0

    best_hour = max(mid_fc.hourly[:48], key=lambda h: h.snowfall_cm) if mid_fc.hourly else None
    best_window = (
        f"{datetime.fromisoformat(best_hour.time).strftime('%a %H:%M')} peak"
        if best_hour
        else "Next 24h"
    )
    headline = (
        f"{mid_fc.snow_24h.p50_cm:.0f} cm of {mid_fc.snow_quality.replace('_', ' ')} "
        f"targeting {resort.bands.mid.label} over the next 24h."
    )
    snow_note = (
        f"{mid_fc.avg_slr_24h:.0f}:1 SLR {mid_fc.snow_quality.replace('_', ' ')} "
        f"at {resort.bands.mid.elevation_m:.0f} m; {wind_risk} ridge wind risk."
    )

    return ForecastResponse(
        resort_slug=resort.slug,
        resort_name=resort.name,
        region=resort.region,
        timezone=resort.timezone,
        briefing=StormBriefing(
            headline=headline,
            powder_day_alert=powder_alert,
            best_window=best_window,
            snow_quality_note=snow_note,
            wind_hold_risk=wind_risk,
            model_agreement_pct=agreement_pct,
        ),
        bands=ForecastBands(base=base_fc, mid=mid_fc, summit=summit_fc),
        models=model_breakdowns,
        provenance=Provenance(
            generated_at=_resolve_now(now, ZoneInfo(resort.timezone))
            .astimezone(UTC)
            .isoformat()
            .replace("+00:00", "Z"),
            engine_version=__version__,
            ml_model_version=slr_model.version,
            models_used=[r.model_id for r in runs],
            data_sources=data_sources,
            cache_status=cache_status,
        ),
    )
