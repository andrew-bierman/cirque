"""Async USDA NRCS AWDB REST API client for live SNOTEL observations."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Any

import httpx

from cirque_engine.schemas import ObservationsResponse, Resort, SnotelObservation, StationRef

AWDB_DATA_URL = "https://wcc.sc.egov.usda.gov/awdbRestApi/services/v1/data"


def _inches_to_cm(val: float) -> float:
    return val * 2.54


def _inches_to_mm(val: float) -> float:
    return val * 25.4


def _f_to_c(val: float) -> float:
    return (val - 32.0) * 5.0 / 9.0


def _parse_snotel_ts(ts: str) -> datetime | None:
    try:
        dt = datetime.fromisoformat(ts.strip().replace(" ", "T"))
        return dt if dt.tzinfo is not None else dt.replace(tzinfo=UTC)
    except ValueError:
        return None


def _value_near_offset(
    series: list[tuple[str, float]],
    hours_back: int,
) -> float | None:
    if len(series) < 2:
        return None
    dated: list[tuple[datetime, float]] = []
    for ts, val in series:
        dt = _parse_snotel_ts(ts)
        if dt is not None:
            dated.append((dt, val))
    if len(dated) >= 2:
        dated.sort(key=lambda pair: pair[0])
        target_dt = dated[-1][0] - timedelta(hours=hours_back)
        closest_dt, closest_val = min(
            dated[:-1],
            key=lambda pair: abs((pair[0] - target_dt).total_seconds()),
        )
        _ = closest_dt
        return closest_val
    fallback_idx = max(0, len(series) - (hours_back + 1))
    return series[fallback_idx][1]


def _extract_element_series(
    station_payload: dict[str, Any], element_code: str
) -> list[tuple[str, float]]:
    for data_entry in station_payload.get("data", []):
        elem = data_entry.get("stationElement", {})
        if elem.get("elementCode") == element_code:
            pairs: list[tuple[str, float]] = []
            for row in data_entry.get("values", []):
                v = row.get("value")
                d = row.get("date")
                if v is not None and d is not None:
                    pairs.append((str(d), float(v)))
            return pairs
    return []


class SnotelClient:
    """Async client for USDA NRCS AWDB SNOTEL telemetry."""

    def __init__(
        self,
        client: httpx.AsyncClient | None = None,
        base_url: str = AWDB_DATA_URL,
        timeout_s: float = 20.0,
    ) -> None:
        self._external_client = client
        self._base_url = base_url
        self._timeout_s = timeout_s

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
            resp = await client.get(self._base_url, params=params)
            resp.raise_for_status()
            payload = resp.json()
            return payload if isinstance(payload, list) else []
        finally:
            if owns_client:
                await client.aclose()

    def parse_observations(
        self,
        stations: list[StationRef],
        raw_payload: list[dict[str, Any]],
    ) -> list[SnotelObservation]:
        by_triplet = {str(item.get("stationTriplet")): item for item in raw_payload}
        results: list[SnotelObservation] = []

        for ref in stations:
            if ref.network != "SNOTEL":
                continue
            item = by_triplet.get(ref.station_id)
            if not item:
                continue

            snwd = _extract_element_series(item, "SNWD")
            wteq = _extract_element_series(item, "WTEQ")
            tobs = _extract_element_series(item, "TOBS")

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

            snow_24h_cm = 0.0
            snow_72h_cm = 0.0
            if len(snwd) >= 2:
                val_24 = _value_near_offset(snwd, 24)
                val_72 = _value_near_offset(snwd, 72)
                if val_24 is not None:
                    snow_24h_cm = max(0.0, depth_cm - max(0.0, _inches_to_cm(val_24)))
                if val_72 is not None:
                    snow_72h_cm = max(0.0, depth_cm - max(0.0, _inches_to_cm(val_72)))

            density_pct: float | None = None
            if depth_cm > 5.0 and swe_mm > 0.0:
                density_pct = round(min(100.0, max(0.0, (swe_mm / (depth_cm * 10.0)) * 100.0)), 1)

            results.append(
                SnotelObservation(
                    station_id=ref.station_id,
                    station_name=ref.name,
                    network=ref.network,
                    elevation_m=ref.elevation_m,
                    observed_at=latest_ts,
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
