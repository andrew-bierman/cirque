"""Station-coordinate lookup helper shared by gridded-baseline benchmark scripts."""

from __future__ import annotations

import math
from collections.abc import Mapping, Sequence

import numpy as np


def stations_with_coords(
    station_ids: Sequence[str],
    station_latlon: Mapping[str, tuple[float, float]],
) -> tuple[list[str], np.ndarray]:
    """Keep only stations with known, finite coordinates; return them with an (N, 2) array.

    Stations without coordinates are dropped from a gridded-baseline match rather than being
    sampled at a placeholder location: scoring a baseline (e.g. NOAA NBM) at the wrong grid
    point would be charged to that baseline as forecast error.
    """
    kept: list[str] = []
    coords: list[tuple[float, float]] = []
    for sid in station_ids:
        latlon = station_latlon.get(sid)
        if latlon is None:
            continue
        lat, lon = float(latlon[0]), float(latlon[1])
        if not (math.isfinite(lat) and math.isfinite(lon)):
            continue
        if not (-90.0 <= lat <= 90.0 and -180.0 <= lon <= 360.0):
            continue
        kept.append(sid)
        coords.append((lat, lon))
    return kept, np.asarray(coords, dtype=np.float64).reshape(-1, 2)
