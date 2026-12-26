"""Async USDA NRCS AWDB REST API client for live SNOTEL observations."""

from __future__ import annotations

import math
from datetime import UTC, datetime, timedelta, timezone
from typing import Any

import httpx

from cirque_engine.ingest._http import get_json
from cirque_engine.schemas import ObservationsResponse, Resort, SnotelObservation, StationRef

AWDB_DATA_URL = "https://wcc.sc.egov.usda.gov/awdbRestApi/services/v1/data"

# AWDB reports missing/failed sensor readings as large negative sentinels (-99.9, -9999).
# Depth/SWE/precip (inches) can dip slightly below zero from sensor noise; air temperature
# (deg F) has never legitimately been below -90 F or above 140 F at a SNOTEL site.
MIN_VALID_DEPTH_IN = -5.0
MIN_VALID_TOBS_F = -90.0
MAX_VALID_TOBS_F = 140.0


def _inches_to_cm(val: float) -> float:
    return val * 2.54


def _inches_to_mm(val: float) -> float:
    return val * 25.4


def _f_to_c(val: float) -> float:
    return (val - 32.0) * 5.0 / 9.0


def _parse_snotel_timestamp(raw: str) -> datetime | None:
    text = raw.strip()
    if not text:
        return None
    try:
        dt = datetime.fromisoformat(text.replace("Z", "+00:00"))
    except ValueError:
        return None
    return dt if dt.tzinfo is not None else dt.replace(tzinfo=UTC)


def _observed_at_utc(raw: str, station_id: str) -> str:
    """Convert an AWDB timestamp to UTC ISO-8601; unparseable text is returned unchanged.

    AWDB reports SNOTEL data in station standard time without an offset: Alaska UTC-9,
    elsewhere UTC-8. Mirrors ``awdbUtcOffset`` in packages/weather-core.
    """
    try:
        dt = datetime.fromisoformat(raw.strip().replace("Z", "+00:00"))
    except ValueError:
        return raw
    if dt.tzinfo is None:
        parts = station_id.upper().split(":")
        is_alaska = len(parts) > 1 and parts[1] == "AK"
        dt = dt.replace(tzinfo=timezone(timedelta(hours=-9 if is_alaska else -8)))
    return dt.astimezone(UTC).isoformat().replace("+00:00", "Z")


def _extract_element_series(
    station_payload: dict[str, Any],
    element_code: str,
    *,
    min_valid: float | None = None,
    max_valid: float | None = None,
) -> list[tuple[str, float]]:
    """Return ``(date, value)`` pairs for one element, dropping nulls, blanks and sentinels."""
    if not isinstance(station_payload, dict):
        return []
    data_entries = station_payload.get("data")
    for data_entry in data_entries if isinstance(data_entries, list) else []:
        if not isinstance(data_entry, dict):
            continue
        elem = data_entry.get("stationElement")
        if isinstance(elem, dict) and elem.get("elementCode") == element_code:
            pairs: list[tuple[str, float]] = []
            values = data_entry.get("values")
            for row in values if isinstance(values, list) else []:
                if not isinstance(row, dict):
                    continue
                v = row.get("value")
                d = row.get("date")
                if v is None or d is None or isinstance(v, bool):
                    continue
                try:
                    parsed = float(v)
                except (TypeError, ValueError):
                    continue
                if not math.isfinite(parsed):
                    continue
                if min_valid is not None and parsed < min_valid:
                    continue
                if max_valid is not None and parsed > max_valid:
                    continue
                pairs.append((str(d), parsed))
            return pairs
    return []


def _snow_delta_cm(
    snwd: list[tuple[str, float]],
    hours: int,
    *,
    tolerance_hours: float = 6.0,
) -> float:
    """Compute snowfall depth delta over ``hours`` using timestamps closest to latest - hours."""
    if len(snwd) < 2:
        return 0.0

    latest_ts_str, latest_in = snwd[-1]
    latest_cm = max(0.0, _inches_to_cm(latest_in))
    latest_dt = _parse_snotel_timestamp(latest_ts_str)

    if latest_dt is not None:
        parsed_prior: list[tuple[datetime, float]] = []
        for ts_str, val_in in snwd[:-1]:
            dt = _parse_snotel_timestamp(ts_str)
            if dt is not None and dt < latest_dt:
                parsed_prior.append((dt, val_in))
        if not parsed_prior:
            return 0.0
        target_dt = latest_dt - timedelta(hours=hours)
        tol_s = tolerance_hours * 3600.0
        best_dt_diff: float | None = None
        best_val_in: float | None = None
        for dt, val_in in parsed_prior:
            diff_s = abs((dt - target_dt).total_seconds())
            if diff_s <= tol_s and (best_dt_diff is None or diff_s < best_dt_diff):
                best_dt_diff = diff_s
                best_val_in = val_in
        if best_val_in is None:
            return 0.0
        baseline_cm = max(0.0, _inches_to_cm(best_val_in))
        return max(0.0, latest_cm - baseline_cm)

    # Sensible index fallback when timestamps are unparseable
    idx = max(0, len(snwd) - (hours + 1))
    baseline_cm = max(0.0, _inches_to_cm(snwd[idx][1]))
    return max(0.0, latest_cm - baseline_cm)


class SnotelClient:
    """Async client for USDA NRCS AWDB SNOTEL telemetry."""

    def __init__(
        self,
        client: httpx.AsyncClient | None = None,
        base_url: str = AWDB_DATA_URL,
        timeout_s: float = 20.0,
        retries: int = 1,
    ) -> None:
        self._external_client = client
        self._base_url = base_url
        self._timeout_s = timeout_s
        self._retries = retries

    async def fetch_station_data(
        self,
        station_triplets: list[str],
        days_back: int = 4,
    ) -> list[dict[str, Any]]:
        if not station_triplets:
            return []

        end_dt = datetime.now(UTC)
        begin_dt = end_dt - timedelta(days=days_back)
        params = {
            "stationTriplets": ",".join(station_triplets),
            "elements": "SNWD,WTEQ,TOBS",
            "duration": "HOURLY",
            "beginDate": begin_dt.strftime("%Y-%m-%d %H:00"),
            "endDate": end_dt.strftime("%Y-%m-%d %H:00"),
        }
        owns_client = self._external_client is None
        client = self._external_client or httpx.AsyncClient(timeout=self._timeout_s)
        try:
            payload = await get_json(
                client, self._base_url, params=params, retries=self._retries
            )
            return payload if isinstance(payload, list) else []
        finally:
            if owns_client:
                await client.aclose()

    def parse_observations(
        self,
        stations: list[StationRef],
        raw_payload: list[dict[str, Any]],
    ) -> list[SnotelObservation]:
        by_triplet = {
            str(item.get("stationTriplet")): item for item in raw_payload if isinstance(item, dict)
        }
        results: list[SnotelObservation] = []

        for ref in stations:
            if ref.network != "SNOTEL":
                continue
            item = by_triplet.get(ref.station_id)
            if not item:
                continue

            snwd = _extract_element_series(item, "SNWD", min_valid=MIN_VALID_DEPTH_IN)
            wteq = _extract_element_series(item, "WTEQ", min_valid=MIN_VALID_DEPTH_IN)
            tobs = _extract_element_series(
                item, "TOBS", min_valid=MIN_VALID_TOBS_F, max_valid=MAX_VALID_TOBS_F
            )

            if not snwd and not wteq and not tobs:
                continue

            latest_ts = (
                snwd[-1][0]
                if snwd
                else (wteq[-1][0] if wteq else tobs[-1][0])
            )
            depth_cm = max(0.0, _inches_to_cm(snwd[-1][1])) if snwd else 0.0
            swe_mm = max(0.0, _inches_to_mm(wteq[-1][1])) if wteq else 0.0
            temp_c = _f_to_c(tobs[-1][1]) if tobs else 0.0

            snow_24h_cm = _snow_delta_cm(snwd, hours=24)
            snow_72h_cm = _snow_delta_cm(snwd, hours=72)

            density_pct: float | None = None
            if depth_cm > 5.0 and swe_mm > 0.0:
                density_pct = round(min(100.0, max(0.0, (swe_mm / (depth_cm * 10.0)) * 100.0)), 1)

            results.append(
                SnotelObservation(
                    station_id=ref.station_id,
                    station_name=ref.name,
                    network=ref.network,
                    elevation_m=ref.elevation_m,
                    observed_at=_observed_at_utc(latest_ts, ref.station_id),
                    snow_depth_cm=round(depth_cm, 1),
                    swe_mm=round(swe_mm, 1),
                    snow_24h_cm=round(snow_24h_cm, 1),
                    snow_72h_cm=round(snow_72h_cm, 1),
                    temp_c=round(temp_c, 1),
                    density_pct=density_pct,
                )
            )
        return results

    async def fetch_resort_observations(self, resort: Resort) -> ObservationsResponse:
        snotel_refs = [s for s in resort.stations if s.network == "SNOTEL"]
        triplets = [s.station_id for s in snotel_refs]
        raw = await self.fetch_station_data(triplets)
        obs = self.parse_observations(snotel_refs, raw)
        return ObservationsResponse(
            resort_slug=resort.slug,
            resort_name=resort.name,
            stations=obs,
            updated_at=datetime.now(UTC).isoformat().replace("+00:00", "Z"),
        )
