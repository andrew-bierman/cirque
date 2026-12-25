"""Async NOAA api.weather.gov client for US NWS point forecast baselines."""

from __future__ import annotations

import math
import re
from dataclasses import dataclass
from typing import Any

import httpx

from cirque_engine import __version__
from cirque_engine.ingest._http import get_json
from cirque_engine.schemas import Resort

NWS_API_BASE = "https://api.weather.gov"
DEFAULT_USER_AGENT = f"(cirque-engine/{__version__}, weather@cirque.local)"


@dataclass(frozen=True, slots=True)
class NwsHourlyPoint:
    time: str
    temp_c: float
    wind_kph: float
    precip_prob_pct: float
    short_forecast: str


def _f_to_c(val: float) -> float:
    return (val - 32.0) * 5.0 / 9.0


def _parse_wind_kph(wind_speed_str: str) -> float:
    nums = [float(x) for x in re.findall(r"\d+(?:\.\d+)?", wind_speed_str)]
    if not nums:
        return 0.0
    val = sum(nums) / len(nums)
    if not math.isfinite(val):
        return 0.0
    lower = wind_speed_str.lower()
    if re.search(r"(?<![a-z])(?:km/h|kmh|kph)(?![a-z])", lower):
        kph = val
    elif re.search(r"(?<![a-z])(?:kts?|knots?)(?![a-z])", lower):
        kph = val * 1.852
    elif re.search(r"(?<![a-z])m/s(?![a-z])", lower):
        kph = val * 3.6
    else:
        kph = val * 1.60934
    return round(max(0.0, kph), 1)


class NwsClient:
    """Async client for NOAA api.weather.gov hourly point baselines."""

    def __init__(
        self,
        client: httpx.AsyncClient | None = None,
        base_url: str = NWS_API_BASE,
        user_agent: str = DEFAULT_USER_AGENT,
        timeout_s: float = 20.0,
        retries: int = 1,
    ) -> None:
        self._external_client = client
        self._base_url = base_url.rstrip("/")
        self._headers = {
            "User-Agent": user_agent,
            "Accept": "application/geo+json",
        }
        self._timeout_s = timeout_s
        self._retries = retries

    async def resolve_grid_hourly_url(self, resort: Resort) -> str | None:
        if resort.country != "US":
            return None
        if resort.nws_grid_id:
            return f"{self._base_url}/gridpoints/{resort.nws_grid_id}/forecast/hourly"

        owns_client = self._external_client is None
        client = self._external_client or httpx.AsyncClient(
            timeout=self._timeout_s, headers=self._headers
        )
        try:
            url = f"{self._base_url}/points/{resort.latitude:.4f},{resort.longitude:.4f}"
            payload = await get_json(client, url, headers=self._headers, retries=self._retries)
            raw_props = payload.get("properties") if isinstance(payload, dict) else None
            props: dict[str, Any] = raw_props if isinstance(raw_props, dict) else {}
            hourly_url = props.get("forecastHourly")
            return str(hourly_url) if hourly_url else None
        finally:
            if owns_client:
                await client.aclose()

    async def fetch_hourly_baseline(self, resort: Resort) -> list[NwsHourlyPoint]:
        if resort.country != "US":
            return []
        hourly_url = await self.resolve_grid_hourly_url(resort)
        if not hourly_url:
            return []

        owns_client = self._external_client is None
        client = self._external_client or httpx.AsyncClient(
            timeout=self._timeout_s, headers=self._headers
        )
        try:
            payload = await get_json(
                client, hourly_url, headers=self._headers, retries=self._retries
            )
        finally:
            if owns_client:
                await client.aclose()

        raw_props = payload.get("properties") if isinstance(payload, dict) else None
        raw_periods = raw_props.get("periods") if isinstance(raw_props, dict) else None
        periods = raw_periods if isinstance(raw_periods, list) else []

        points: list[NwsHourlyPoint] = []
        for p in periods:
            if not isinstance(p, dict):
                continue
            raw_temp_val = p.get("temperature")
            unit = str(p.get("temperatureUnit") or "F").upper()
            if raw_temp_val is None or isinstance(raw_temp_val, bool):
                temp_c = 0.0
            else:
                try:
                    raw_temp = float(raw_temp_val)
                except (TypeError, ValueError):
                    temp_c = 0.0
                else:
                    if not math.isfinite(raw_temp):
                        temp_c = 0.0
                    else:
                        temp_c = _f_to_c(raw_temp) if unit == "F" else raw_temp

            raw_pop = p.get("probabilityOfPrecipitation")
            prob_val = raw_pop.get("value") if isinstance(raw_pop, dict) else raw_pop
            if prob_val is None or isinstance(prob_val, bool):
                prob_pct = 0.0
            else:
                try:
                    parsed_prob = float(prob_val)
                except (TypeError, ValueError):
                    prob_pct = 0.0
                else:
                    prob_pct = parsed_prob if math.isfinite(parsed_prob) else 0.0

            points.append(
                NwsHourlyPoint(
                    time=str(p.get("startTime") or ""),
                    temp_c=round(temp_c, 2),
                    wind_kph=_parse_wind_kph(str(p.get("windSpeed") or "0 mph")),
                    precip_prob_pct=max(0.0, min(100.0, prob_pct)),
                    short_forecast=str(p.get("shortForecast") or ""),
                )
            )
        return points
