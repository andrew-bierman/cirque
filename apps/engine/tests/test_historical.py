"""Tests for historical SNOTEL + Open-Meteo ERA5 ingestion, CSV roundtrip, and chronological ML."""

from __future__ import annotations

import csv
import json
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from typing import Any

import httpx
import pytest
from typer.testing import CliRunner

from cirque_engine.cli import app
from cirque_engine.eval.backtest import run_chronological_backtest
from cirque_engine.ingest.historical import (
    CSV_COLUMNS,
    WASATCH_STATIONS,
    HistoricalDataClient,
    build_storm_rows,
    default_real_csv_path,
    fetch_and_write_historical_storms,
    write_storm_csv,
)
from cirque_engine.ml.train import (
    REAL_TEST_START,
    REAL_VAL_START,
    chronological_split,
    load_storm_csv,
    train_and_export,
    train_pipeline,
)
from cirque_engine.schemas import AccuracyScorecard


def _make_mock_transport(
    seen_requests: list[httpx.Request] | None = None,
) -> httpx.MockTransport:
    """Create a deterministic MockTransport serving SNOTEL AWDB + Open-Meteo Archive responses."""
    # Days covering Oct 31 -> Nov 6 across 2023-2024 season for testing filters & joins:
    # - 2023-10-31: baseline (Oct, outside cool season)
    # - 2023-11-01: valid storm (+0.40 in SWE = 10.16 mm, +5.0 in SNWD = 12.7 cm -> SLR 12.5)
    # - 2023-11-02: tiny SWE (+0.05 in = 1.27 mm < 2.0 mm) -> filtered out
    # - 2023-11-03: tiny SNWD (+0.30 in SWE, +0.3 in SNWD = 0.76 cm < 1.5 cm) -> filtered out
    # - 2023-11-04: extreme SLR (+0.10 in SWE = 2.54 mm, +4.0 in SNWD = 10.16 cm -> SLR 40 > 30)
    # - 2023-11-05: baseline reset
    # - 2023-11-06: valid storm (+0.60 in SWE = 15.24 mm, +9.0 in SNWD = 22.86 cm -> SLR 15.0)
    # - 2023-05-15 (warm season): valid deltas but May -> filtered out
    snotel_dates = [
        "2023-05-14",
        "2023-05-15",
        "2023-10-31",
        "2023-11-01",
        "2023-11-02",
        "2023-11-03",
        "2023-11-04",
        "2023-11-05",
        "2023-11-06",
    ]
    wteq_vals = [10.0, 10.5, 1.0, 1.40, 1.45, 1.75, 1.85, 1.85, 2.45]
    snwd_vals = [30.0, 35.0, 4.0, 9.0, 9.5, 9.8, 13.8, 13.8, 22.8]
    prec_vals = [20.0, 20.5, 1.2, 1.65, 1.70, 2.00, 2.10, 2.10, 2.75]
    tobs_vals = [34.0, 28.0, 25.0, 16.0, 22.0, 24.0, 12.0, 18.0, 14.0]

    def handler(request: httpx.Request) -> httpx.Response:
        if seen_requests is not None:
            seen_requests.append(request)

        url = str(request.url)
        if "awdbRestApi" in url:
            payload = []
            for st in WASATCH_STATIONS[:2]:
                payload.append(
                    {
                        "stationTriplet": st.station_id,
                        "data": [
                            {
                                "stationElement": {"elementCode": "SNWD"},
                                "values": [
                                    {"date": d, "value": v}
                                    for d, v in zip(snotel_dates, snwd_vals, strict=True)
                                ],
                            },
                            {
                                "stationElement": {"elementCode": "WTEQ"},
                                "values": [
                                    {"date": d, "value": v}
                                    for d, v in zip(snotel_dates, wteq_vals, strict=True)
                                ],
                            },
                            {
                                "stationElement": {"elementCode": "PREC"},
                                "values": [
                                    {"date": d, "value": v}
                                    for d, v in zip(snotel_dates, prec_vals, strict=True)
                                ],
                            },
                            {
                                "stationElement": {"elementCode": "TOBS"},
                                "values": [
                                    {"date": d, "value": v}
                                    for d, v in zip(snotel_dates, tobs_vals, strict=True)
                                ],
                            },
                        ],
                    }
                )
            return httpx.Response(200, json=payload)

        if "archive-api.open-meteo.com" in url:
            return httpx.Response(
                200,
                json={
                    "elevation": 2650.0,
                    "daily": {
                        "time": snotel_dates,
                        "temperature_2m_mean": [
                            -1.0, -2.0, -3.5, -9.5, -5.0, -4.0, -11.0, -7.0, -10.5
                        ],
                        "relative_humidity_2m_mean": [75, 88, 70, 92, 82, 85, 88, 78, 94],
                        "wind_speed_10m_max": [18, 22, 14, 24, 16, 20, 28, 15, 22],
                        "precipitation_sum": [1.0, 12.0, 0.0, 9.2, 1.0, 6.5, 2.2, 0.0, 14.1],
                        "snowfall_sum": [0.5, 10.0, 0.0, 9.0, 0.8, 5.0, 2.5, 0.0, 14.5],
                    },
                },
            )

        return httpx.Response(404, json={"error": f"Unexpected URL: {url}"})

    return httpx.MockTransport(handler)


def _generate_multi_season_real_csv(
    csv_path: Path,
    seasons: tuple[int, ...] = (2020, 2021, 2022, 2023, 2024, 2025),
    days_per_season: int = 12,
) -> Path:
    """Build a synthetic SNOTEL+ERA5 joined CSV through `build_storm_rows` across seasons."""
    stations = WASATCH_STATIONS[:3]
    snotel_payload: list[dict[str, Any]] = []
    archive_by_station: dict[str, dict[str, Any]] = {}

    for st_idx, st in enumerate(stations):
        snwd_entries: list[dict[str, Any]] = []
        wteq_entries: list[dict[str, Any]] = []
        prec_entries: list[dict[str, Any]] = []
        tobs_entries: list[dict[str, Any]] = []

        om_times: list[str] = []
        om_temps: list[float] = []
        om_rhs: list[float] = []
        om_winds: list[float] = []
        om_precips: list[float] = []
        om_snows: list[float] = []

        for season in seasons:
            base_day = date(season - 1, 11, 5)
            cum_swe_in = 2.0
            cum_depth_in = 10.0
            cum_prec_in = 3.0
            for idx in range(days_per_season + 1):
                day = base_day + timedelta(days=idx)
                d_str = day.isoformat()
                if idx > 0:
                    # Storm increments: 0.35-0.75 in SWE, 4.5-10.5 in snow -> ~10-16 SLR
                    swe_inc_in = 0.35 + 0.08 * ((idx + st_idx) % 5)
                    slr = 10.5 + 1.2 * ((idx + st_idx) % 6)
                    depth_inc_in = (swe_inc_in * slr)
                    cum_swe_in += swe_inc_in
                    cum_depth_in += depth_inc_in
                    cum_prec_in += swe_inc_in * 1.05
                    era5_p = round(swe_inc_in * 25.4 * 0.90, 2)
                    era5_t = round(-3.5 - 1.6 * ((idx + st_idx) % 6), 2)
                else:
                    era5_p = 0.0
                    era5_t = -2.0

                snwd_entries.append({"date": d_str, "value": round(cum_depth_in, 3)})
                wteq_entries.append({"date": d_str, "value": round(cum_swe_in, 3)})
                prec_entries.append({"date": d_str, "value": round(cum_prec_in, 3)})
                tobs_entries.append({"date": d_str, "value": round(era5_t * 9.0 / 5.0 + 32.0, 2)})

                om_times.append(d_str)
                om_temps.append(era5_t)
                om_rhs.append(88.0 + ((idx + st_idx) % 8))
                om_winds.append(16.0 + 3.0 * ((idx + st_idx) % 5))
                om_precips.append(era5_p)
                om_snows.append(round(era5_p * 0.95, 2))

        snotel_payload.append(
            {
                "stationTriplet": st.station_id,
                "data": [
                    {"stationElement": {"elementCode": "SNWD"}, "values": snwd_entries},
                    {"stationElement": {"elementCode": "WTEQ"}, "values": wteq_entries},
                    {"stationElement": {"elementCode": "PREC"}, "values": prec_entries},
                    {"stationElement": {"elementCode": "TOBS"}, "values": tobs_entries},
                ],
            }
        )
        archive_by_station[st.station_id] = {
            "elevation": st.elevation_m,
            "daily": {
                "time": om_times,
                "temperature_2m_mean": om_temps,
                "relative_humidity_2m_mean": om_rhs,
                "wind_speed_10m_max": om_winds,
                "precipitation_sum": om_precips,
                "snowfall_sum": om_snows,
            },
        }

    rows = build_storm_rows(
        stations=stations,
        snotel_payload=snotel_payload,
        archive_by_station=archive_by_station,
        start_season=min(seasons),
        end_season=max(seasons),
    )
    return write_storm_csv(rows, csv_path)


def test_default_real_csv_path(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("CIRQUE_REAL_CSV_PATH", raising=False)
    default_path = default_real_csv_path()
    assert default_path.name == "wasatch_real_storms.csv"
    assert default_path.parts[-3:] == (".cache", "cirque", "data") or str(default_path).endswith(
        ".cache/cirque/data/wasatch_real_storms.csv"
    )

    monkeypatch.setenv("CIRQUE_REAL_CSV_PATH", "/home/andrew-bierman/.cache/cirque/custom.csv")
    assert default_real_csv_path() == Path("/home/andrew-bierman/.cache/cirque/custom.csv")


@pytest.mark.asyncio
async def test_historical_fetch_join_filter_and_csv_roundtrip(tmp_path: Path) -> None:
    seen: list[httpx.Request] = []
    transport = _make_mock_transport(seen_requests=seen)
    out_csv = tmp_path / "wasatch_real_storms.csv"

    async with httpx.AsyncClient(transport=transport) as client:
        written_path, count = await fetch_and_write_historical_storms(
            output_path=out_csv,
            start_season=2023,
            end_season=2024,
            stations=WASATCH_STATIONS[:2],
            client=client,
        )

    assert written_path == out_csv
    assert out_csv.exists()
    # 2 valid storm days (2023-11-01 and 2023-11-06) * 2 stations = 4 rows
    assert count == 4

    # Verify upstream query parameters
    snotel_reqs = [r for r in seen if "awdbRestApi" in str(r.url)]
    om_reqs = [r for r in seen if "archive-api.open-meteo.com" in str(r.url)]
    assert len(snotel_reqs) == 1
    assert snotel_reqs[0].url.params["duration"] == "DAILY"
    assert snotel_reqs[0].url.params["elements"] == "SNWD,WTEQ,PREC,TOBS"
    assert "1308:UT:SNTL" in snotel_reqs[0].url.params["stationTriplets"]
    assert len(om_reqs) == 2
    assert "temperature_2m_mean" in om_reqs[0].url.params["daily"]
    assert "snowfall_sum" in om_reqs[0].url.params["daily"]

    # Verify CSV columns & values
    with out_csv.open("r", encoding="utf-8", newline="") as f:
        raw_rows = list(csv.DictReader(f))
    assert len(raw_rows) == 4
    assert tuple(raw_rows[0].keys()) == CSV_COLUMNS
    assert {r["date"][:10] for r in raw_rows} == {"2023-11-01", "2023-11-06"}

    # Verify load_storm_csv round-trip preserves real observations and NWP model perturbations
    records = load_storm_csv(out_csv)
    assert len(records) == 4
    nov1 = [r for r in records if r.timestamp.date() == date(2023, 11, 1)]
    assert len(nov1) == 2
    assert nov1[0].season == 2024
    assert nov1[0].observed_precip_mm == pytest.approx(10.16, abs=0.05)
    assert nov1[0].observed_snow_cm == pytest.approx(12.7, abs=0.05)
    assert nov1[0].observed_slr == pytest.approx(12.5, abs=0.05)
    assert {"ecmwf_ifs", "noaa_hrrr", "noaa_nbm", "ecmwf_aifs", "noaa_gfs", "dwd_icon"} <= set(
        nov1[0].model_precips_mm.keys()
    )
    assert nov1[0].model_slrs["ecmwf_ifs"] != 11.5


def test_real_csv_seasonal_chronological_split_zero_leakage(tmp_path: Path) -> None:
    csv_path = _generate_multi_season_real_csv(tmp_path / "multi_season.csv")
    records = load_storm_csv(csv_path)
    split = chronological_split(records, val_start=REAL_VAL_START, test_start=REAL_TEST_START)

    assert all(r.timestamp < datetime(2023, 10, 1, tzinfo=UTC) for r in split.train)
    assert all(
        datetime(2023, 10, 1, tzinfo=UTC) <= r.timestamp < datetime(2024, 10, 1, tzinfo=UTC)
        for r in split.val
    )
    assert all(r.timestamp >= datetime(2024, 10, 1, tzinfo=UTC) for r in split.test)
    assert max(r.timestamp for r in split.train) < min(r.timestamp for r in split.val)
    assert max(r.timestamp for r in split.val) < min(r.timestamp for r in split.test)
    assert len(split.train) + len(split.val) + len(split.test) == len(records)


def test_fewer_seasons_falls_back_to_60_15_25_split(tmp_path: Path) -> None:
    # Only 2024-2025 season: seasonal cutoffs lack earlier seasons, so fall back to 60/15/25
    csv_path = _generate_multi_season_real_csv(
        tmp_path / "single_season.csv",
        seasons=(2025,),
        days_per_season=15,
    )
    records = load_storm_csv(csv_path)
    split = chronological_split(
        records,
        train_frac=0.60,
        val_frac=0.15,
        val_start=REAL_VAL_START,
        test_start=REAL_TEST_START,
    )
    assert split.train and split.val and split.test
    assert max(r.timestamp for r in split.train) < min(r.timestamp for r in split.val)
    assert max(r.timestamp for r in split.val) < min(r.timestamp for r in split.test)


def test_train_and_evaluate_real_csv_scorecard_parity(tmp_path: Path) -> None:
    csv_path = _generate_multi_season_real_csv(tmp_path / "real_storms.csv")
    weights_path = tmp_path / "model_weights.json"
    scorecard_path = tmp_path / "accuracy-scorecard.json"

    train_res = train_and_export(real_csv=csv_path, weights_out=weights_path)
    assert weights_path.exists()
    assert train_res.split.val[0].timestamp >= REAL_VAL_START
    assert train_res.split.test[0].timestamp >= REAL_TEST_START

    scorecard = run_chronological_backtest(
        csv_path=csv_path,
        weights_out=weights_path,
        output_path=scorecard_path,
    )
    assert scorecard_path.exists()
    raw = json.loads(scorecard_path.read_text(encoding="utf-8"))
    validated = AccuracyScorecard.model_validate(raw)
    assert validated == scorecard
    assert validated.powder_bench_compatible is True
    assert [m.model_id for m in validated.models] == [
        "cirque_ml_v1",
        "ecmwf_ifs",
        "noaa_hrrr",
        "noaa_nbm",
        "noaa_gfs",
    ]
    assert [h.horizon_hours for h in validated.horizons] == [24, 48, 72, 120]

    # Compare exact camelCase JSON key structure against contracts fixture
    contracts_fixture = (
        Path(__file__).resolve().parents[3]
        / "packages"
        / "contracts"
        / "fixtures"
        / "accuracy-scorecard.json"
    )
    fixture_raw = json.loads(contracts_fixture.read_text(encoding="utf-8"))
    assert set(raw.keys()) == set(fixture_raw.keys())
    assert set(raw["models"][0].keys()) == set(fixture_raw["models"][0].keys())
    assert set(raw["horizons"][0].keys()) == set(fixture_raw["horizons"][0].keys())


def test_cli_fetch_history_train_and_evaluate_real(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    runner = CliRunner()
    real_csv = tmp_path / "wasatch_real_storms.csv"
    weights_path = tmp_path / "model_weights.json"
    scorecard_path = tmp_path / "scorecard.json"

    # Mock HistoricalDataClient inside fetch_and_write_historical_storms for CLI fetch-history
    transport = _make_mock_transport()
    orig_init = HistoricalDataClient.__init__

    def _patched_init(self: HistoricalDataClient, *args: Any, **kwargs: Any) -> None:
        kwargs["client"] = httpx.AsyncClient(transport=transport)
        orig_init(self, *args, **kwargs)

    monkeypatch.setattr(HistoricalDataClient, "__init__", _patched_init)
    fetch_res = runner.invoke(
        app,
        [
            "fetch-history",
            "--output",
            str(real_csv),
            "--start-season",
            "2023",
            "--end-season",
            "2024",
        ],
    )
    assert fetch_res.exit_code == 0, fetch_res.output
    fetch_json = json.loads(fetch_res.output)
    assert fetch_json["stormRows"] > 0
    assert real_csv.exists()

    # Populate multi-season CSV at CIRQUE_REAL_CSV_PATH and exercise `--real` on train + evaluate
    _generate_multi_season_real_csv(real_csv)
    monkeypatch.setenv("CIRQUE_REAL_CSV_PATH", str(real_csv))

    train_cli_res = runner.invoke(
        app,
        ["train", "--real", "--weights-out", str(weights_path)],
    )
    assert train_cli_res.exit_code == 0, train_cli_res.output
    train_json = json.loads(train_cli_res.output)
    assert train_json["weightsPath"] == str(weights_path)
    assert train_json["trainSamples"] > 0

    eval_cli_res = runner.invoke(
        app,
        [
            "evaluate",
            "--real",
            "--weights-out",
            str(weights_path),
            "--output",
            str(scorecard_path),
        ],
    )
    assert eval_cli_res.exit_code == 0, eval_cli_res.output
    assert scorecard_path.exists()
    validated = AccuracyScorecard.model_validate(
        json.loads(scorecard_path.read_text(encoding="utf-8"))
    )
    assert validated.powder_bench_compatible is True

    # Verify --csv flag works on train & evaluate without overwriting default weights
    from cirque_engine.ml.train import default_weights_path

    default_before = default_weights_path().read_bytes()
    eval_csv_res = runner.invoke(
        app,
        ["evaluate", "--csv", str(real_csv), "--output", str(tmp_path / "scorecard2.json")],
    )
    assert eval_csv_res.exit_code == 0, eval_csv_res.output
    assert (tmp_path / "scorecard2.json").exists()
    assert default_weights_path().read_bytes() == default_before

    # Verify train_pipeline without weights_out does not write default weights
    no_write_res = train_pipeline(real_csv=real_csv)
    assert no_write_res.weights_path is None
    assert default_weights_path().read_bytes() == default_before

    # A requested-but-missing real_csv must fail loudly, never silently train (and export
    # weights) on the synthetic benchmark dataset.
    with pytest.raises(FileNotFoundError, match="does_not_exist.csv"):
        train_pipeline(
            real_csv=tmp_path / "does_not_exist.csv",
            weights_out=tmp_path / "fallback_weights.json",
        )
    assert not (tmp_path / "fallback_weights.json").exists()

    # Verify sparse optional NWP columns (e.g. ecmwf_aifs_precip_mm present on only some rows)
    sparse_csv = tmp_path / "sparse_real_storms.csv"
    lines = real_csv.read_text(encoding="utf-8").splitlines()
    sparse_lines = [lines[0] + ",ecmwf_aifs_precip_mm"]
    for idx, line in enumerate(lines[1:]):
        sparse_lines.append(line + (",8.5" if idx == 0 else ","))
    sparse_csv.write_text("\n".join(sparse_lines) + "\n", encoding="utf-8")
    sparse_res = train_pipeline(real_csv=sparse_csv)
    assert sparse_res.weights_path is None
    assert sparse_res.test_snow_mae_cm >= 0.0


def test_storm_row_features_never_see_the_observed_swe_when_era5_is_dry() -> None:
    """Two builds that differ only in what SNOTEL observed must share every non-label column.

    ERA5 reports a dry day (<= 0.5 mm). The builder used to substitute the observed delta-SWE
    for ``precip_mm`` (a model feature) and 0.85x of it for every simulated NWP precip, so
    the label was readable from the features on exactly those days.
    """
    station = WASATCH_STATIONS[0]
    days = ["2024-12-01", "2024-12-02", "2024-12-03"]

    def _rows(swe_in: list[float], depth_in: list[float], era5_precip: float) -> list[Any]:
        def _vals(series: list[float]) -> list[dict[str, Any]]:
            return [{"date": d, "value": v} for d, v in zip(days, series, strict=True)]

        snotel = [
            {
                "stationTriplet": station.station_id,
                "data": [
                    {"stationElement": {"elementCode": "SNWD"}, "values": _vals(depth_in)},
                    {"stationElement": {"elementCode": "WTEQ"}, "values": _vals(swe_in)},
                ],
            }
        ]
        archive = {
            "daily": {
                "time": days,
                "temperature_2m_mean": [-6.0, -8.0, -9.0],
                "relative_humidity_2m_mean": [85.0, 88.0, 90.0],
                "wind_speed_10m_max": [20.0, 25.0, 30.0],
                "precipitation_sum": [0.0, era5_precip, era5_precip],
                "snowfall_sum": [0.0, 0.0, 0.0],
            }
        }
        return build_storm_rows(
            [station], snotel, {station.station_id: archive}, start_season=2025, end_season=2025
        )

    labels = {"observed_precip_mm", "observed_snow_cm", "observed_slr"}
    for era5_precip in (0.0, 0.4):
        small = _rows([10.0, 10.3, 10.6], [40.0, 43.6, 47.2], era5_precip)  # 7.62 mm / day
        large = _rows([10.0, 11.5, 13.0], [40.0, 58.0, 76.0], era5_precip)  # 38.1 mm / day
        assert [r["date"] for r in small] == [r["date"] for r in large]
        assert len(small) == 2
        for lo, hi in zip(small, large, strict=True):
            assert lo["observed_precip_mm"] == 7.62 and hi["observed_precip_mm"] == 38.1
            assert {k: v for k, v in lo.items() if k not in labels} == {
                k: v for k, v in hi.items() if k not in labels
            }
            # The forcing is what ERA5 said, and the simulated NWP members are noise around it.
            assert hi["precip_mm"] == hi["era5_precip_mm"] == era5_precip
            model_ids = ("ecmwf_ifs", "noaa_hrrr", "noaa_nbm", "ecmwf_aifs", "noaa_gfs", "dwd_icon")
            members = [hi[f"{mid}_precip_mm"] for mid in model_ids]
            assert max(members) < 0.5 * hi["observed_precip_mm"]
