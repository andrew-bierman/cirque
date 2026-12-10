"""Async weather and snow observation ingestion clients."""

from cirque_engine.ingest.nws import NwsClient, NwsHourlyPoint
from cirque_engine.ingest.open_meteo import (
    MODEL_CATALOG,
    MODEL_SPECS,
    OpenMeteoClient,
    OpenMeteoHourlyPoint,
    OpenMeteoModelRun,
    is_in_conus,
    read_openmeteo_om_s3,
    select_models_for_resort,
)
from cirque_engine.ingest.snotel import SnotelClient

__all__ = [
    "MODEL_CATALOG",
    "MODEL_SPECS",
    "NwsClient",
    "NwsHourlyPoint",
    "OpenMeteoClient",
    "OpenMeteoHourlyPoint",
    "OpenMeteoModelRun",
    "SnotelClient",
    "is_in_conus",
    "read_openmeteo_om_s3",
    "select_models_for_resort",
]
