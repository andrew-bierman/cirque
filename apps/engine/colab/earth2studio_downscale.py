"""Reproducible NVIDIA Earth2Studio (AIFS + CorrDiff/StormCast) mountain downscaling script.

Designed for Google Colab L4/A100 GPU runtimes to experiment with kilometer-scale AI NWP
downscaling over the Wasatch and global mountain domains.
"""

from __future__ import annotations

import argparse
import json
import sys
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

STEP_HOURS = 6
MAX_LEAD_HOURS = 240
DEFAULT_SEED = 42
# AIFS needs the optional `aifs` extra (anemoi-models etc.); a bare `earth2studio` install lacks it.
EARTH2STUDIO_REQUIREMENT = "earth2studio[aifs]==1.0.0"
SHUTDOWN_REMINDER = (
    "REMINDER: the GPU runtime is still billing. Save the output directory, then shut it down: "
    "Runtime -> Disconnect and delete runtime, or: colab stop --all && colab sessions "
    "(expect 0 active)"
)


@dataclass(frozen=True, slots=True)
class MountainDomain:
    slug: str
    name: str
    lat_min: float
    lat_max: float
    lon_min: float
    lon_max: float
    target_resolution_km: float


DOMAINS: dict[str, MountainDomain] = {
    "wasatch": MountainDomain(
        slug="wasatch",
        name="Utah Wasatch (LCC / BCC / Park City)",
        lat_min=40.20,
        lat_max=41.55,
        lon_min=-112.30,
        lon_max=-111.15,
        target_resolution_km=2.0,
    ),
    "tetons": MountainDomain(
        slug="tetons",
        name="Teton Range (Jackson Hole)",
        lat_min=43.25,
        lat_max=44.05,
        lon_min=-111.20,
        lon_max=-110.40,
        target_resolution_km=2.0,
    ),
    "coast_bc": MountainDomain(
        slug="coast_bc",
        name="Coast Mountains (Whistler Blackcomb)",
        lat_min=49.80,
        lat_max=50.50,
        lon_min=-123.50,
        lon_max=-122.40,
        target_resolution_km=2.5,
    ),
    "mont_blanc": MountainDomain(
        slug="mont_blanc",
        name="Mont Blanc Massif (Chamonix)",
        lat_min=45.65,
        lat_max=46.15,
        lon_min=6.55,
        lon_max=7.25,
        target_resolution_km=2.0,
    ),
    "hokkaido": MountainDomain(
        slug="hokkaido",
        name="Shiribeshi / Niseko Massif",
        lat_min=42.55,
        lat_max=43.15,
        lon_min=140.25,
        lon_max=141.10,
        target_resolution_km=2.5,
    ),
}


def check_earth2studio_available() -> tuple[bool, str]:
    """Verify Earth2Studio & PyTorch CUDA availability."""
    try:
        import earth2studio  # type: ignore[import-not-found]
        import torch  # type: ignore[import-not-found]
    except ImportError as exc:
        return (
            False,
            f"Missing GPU experiment dependency ({exc}). "
            f'Install with: pip install "{EARTH2STUDIO_REQUIREMENT}"',
        )
    cuda_info = torch.cuda.get_device_name(0) if torch.cuda.is_available() else "CPU-only"
    ver = getattr(earth2studio, "__version__", "installed")
    return True, f"earth2studio={ver}, device={cuda_info}"


def parse_init_time(init_time_iso: str) -> datetime:
    """Parse a UTC initialization timestamp and require a 00/06/12/18Z synoptic cycle."""
    try:
        parsed = datetime.fromisoformat(init_time_iso.strip().replace("Z", "+00:00"))
    except ValueError as exc:
        raise ValueError(
            f"--init-time {init_time_iso!r} is not an ISO timestamp (e.g. 2026-01-15T00:00:00)"
        ) from exc
    parsed = parsed.replace(tzinfo=UTC) if parsed.tzinfo is None else parsed.astimezone(UTC)
    if parsed.hour % STEP_HOURS or parsed.minute or parsed.second or parsed.microsecond:
        raise ValueError(
            f"--init-time {init_time_iso!r} must be a 00/06/12/18 UTC analysis cycle; "
            "AIFS and its initial conditions only exist on those cycles"
        )
    if parsed > datetime.now(UTC):
        raise ValueError(f"--init-time {init_time_iso!r} is in the future")
    return parsed


def validate_lead_hours(lead_hours: int) -> int:
    """Return the number of 6-hourly AIFS steps, rejecting leads that would be silently altered."""
    if lead_hours <= 0 or lead_hours % STEP_HOURS or lead_hours > MAX_LEAD_HOURS:
        raise ValueError(
            f"--lead-hours must be a positive multiple of {STEP_HOURS} "
            f"no larger than {MAX_LEAD_HOURS}, got {lead_hours}"
        )
    return lead_hours // STEP_HOURS


def _write_manifest(out_dir: Path, domain: MountainDomain, manifest: dict[str, Any]) -> Path:
    manifest_path = out_dir / f"earth2_{domain.slug}_manifest.json"
    manifest_path.write_text(json.dumps(manifest, indent=2, allow_nan=False), encoding="utf-8")
    return manifest_path


def run_aifs_corrdiff_experiment(
    domain: MountainDomain,
    init_time_iso: str,
    lead_hours: int,
    downscaler: str,
    out_dir: Path,
    dry_run: bool = False,
    seed: int = DEFAULT_SEED,
    allow_cpu: bool = False,
) -> dict[str, Any]:
    """Execute or validate an Earth2Studio AIFS -> CorrDiff/StormCast downscaling run."""
    init_time = parse_init_time(init_time_iso)
    steps = validate_lead_hours(lead_hours)
    init_time_naive_utc = init_time.strftime("%Y-%m-%dT%H:%M:%S")
    out_dir.mkdir(parents=True, exist_ok=True)

    manifest: dict[str, Any] = {
        "experiment": "cirque-earth2studio-downscale",
        "generatedAt": datetime.now(UTC).isoformat().replace("+00:00", "Z"),
        "domain": {
            "slug": domain.slug,
            "name": domain.name,
            "bbox": [domain.lon_min, domain.lat_min, domain.lon_max, domain.lat_max],
            "targetResolutionKm": domain.target_resolution_km,
        },
        "pipeline": {
            "globalModel": "AIFS (ECMWF AI Forecasting System)",
            "downscaler": downscaler,
            "initTime": init_time_naive_utc,
            "leadHours": lead_hours,
            "sixHourSteps": steps,
        },
        "seed": seed,
        "status": "dry_run" if dry_run else "pending",
    }

    if dry_run:
        _write_manifest(out_dir, domain, manifest)
        return manifest

    available, msg = check_earth2studio_available()
    if not available:
        raise RuntimeError(msg)

    import torch  # type: ignore[import-not-found]

    if not torch.cuda.is_available() and not allow_cpu:
        raise RuntimeError(
            "No CUDA GPU detected. AIFS inference needs an L4/A100 class GPU; switch the Colab "
            "runtime to a GPU, or pass --allow-cpu to try anyway (very slow, likely out of memory)."
        )
    torch.manual_seed(seed)
    manifest["environment"] = msg

    # Import Earth2Studio components lazily so CPU-only environments can inspect/dry-run
    from earth2studio.data import GFS  # type: ignore[import-not-found]
    from earth2studio.io import ZarrBackend  # type: ignore[import-not-found]
    from earth2studio.models.px import AIFS  # type: ignore[import-not-found]
    from earth2studio.run import (  # type: ignore[import-not-found]
        deterministic as run_deterministic,
    )

    zarr_path = out_dir / f"aifs_{downscaler}_{domain.slug}.zarr"
    px_model = None
    try:
        px_model = AIFS.load_model(AIFS.load_default_package())
        run_deterministic(
            [init_time_naive_utc],
            steps,
            px_model,
            GFS(),
            ZarrBackend(str(zarr_path)),
        )
    except Exception as exc:
        # Leave a record of the failed attempt instead of a missing or stale manifest.
        manifest["status"] = "failed"
        manifest["error"] = f"{type(exc).__name__}: {exc}"
        _write_manifest(out_dir, domain, manifest)
        raise
    finally:
        del px_model
        if torch.cuda.is_available():
            torch.cuda.empty_cache()

    # Only the AIFS prognostic rollout runs here: the CorrDiff/StormCast diagnostic step is not
    # wired into the workflow yet, so the Zarr holds global AIFS fields, not downscaled ones.
    manifest["status"] = "completed"
    manifest["zarrOutput"] = str(zarr_path)
    manifest["downscalingApplied"] = False
    print(
        f"WARNING: wrote the raw AIFS rollout only; the {downscaler} downscaling step is not "
        "applied by this script yet (manifest downscalingApplied=false).",
        file=sys.stderr,
    )
    _write_manifest(out_dir, domain, manifest)
    return manifest


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Run NVIDIA Earth2Studio AIFS + CorrDiff/StormCast mountain downscaling."
    )
    parser.add_argument("--domain", choices=sorted(DOMAINS.keys()), default="wasatch")
    parser.add_argument(
        "--init-time",
        default=datetime.now(UTC).strftime("%Y-%m-%dT00:00:00"),
        help="ISO initialization timestamp (UTC).",
    )
    parser.add_argument("--lead-hours", type=int, default=48)
    parser.add_argument("--downscaler", choices=["corrdiff", "stormcast"], default="corrdiff")
    parser.add_argument("--out-dir", type=Path, default=Path("artifacts/earth2studio"))
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Write experiment manifest without downloading weights or running GPU inference.",
    )
    parser.add_argument(
        "--seed", type=int, default=DEFAULT_SEED, help="torch seed recorded in the manifest."
    )
    parser.add_argument(
        "--allow-cpu",
        action="store_true",
        help="Attempt the run without a CUDA GPU instead of failing fast.",
    )
    args = parser.parse_args()

    # Only argument problems are usage errors. A ValueError raised later, inside the model run,
    # must keep its traceback instead of being reported as a bad command line.
    try:
        parse_init_time(args.init_time)
        validate_lead_hours(args.lead_hours)
    except ValueError as exc:
        parser.error(str(exc))

    try:
        result = run_aifs_corrdiff_experiment(
            domain=DOMAINS[args.domain],
            init_time_iso=args.init_time,
            lead_hours=args.lead_hours,
            downscaler=args.downscaler,
            out_dir=args.out_dir,
            dry_run=args.dry_run,
            seed=args.seed,
            allow_cpu=args.allow_cpu,
        )
    finally:
        # A dry run never touches the GPU; every real attempt, failed or not, leaves it running.
        if not args.dry_run:
            print(SHUTDOWN_REMINDER, file=sys.stderr)
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()
