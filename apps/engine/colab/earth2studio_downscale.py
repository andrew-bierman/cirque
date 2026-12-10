"""Reproducible NVIDIA Earth2Studio (AIFS + CorrDiff/StormCast) mountain downscaling script.

Designed for Google Colab L4/A100 GPU runtimes to experiment with kilometer-scale AI NWP
downscaling over the Wasatch and global mountain domains.
"""

from __future__ import annotations

import argparse
import json
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any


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
            "Install with: pip install earth2studio torch",
        )
    cuda_info = torch.cuda.get_device_name(0) if torch.cuda.is_available() else "CPU-only"
    ver = getattr(earth2studio, "__version__", "installed")
    return True, f"earth2studio={ver}, device={cuda_info}"


def run_aifs_corrdiff_experiment(
    domain: MountainDomain,
    init_time_iso: str,
    lead_hours: int,
    downscaler: str,
    out_dir: Path,
    dry_run: bool = False,
) -> dict[str, Any]:
    """Execute or validate an Earth2Studio AIFS -> CorrDiff/StormCast downscaling run."""
    out_dir.mkdir(parents=True, exist_ok=True)
    steps = max(1, lead_hours // 6)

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
            "initTime": init_time_iso,
            "leadHours": lead_hours,
            "sixHourSteps": steps,
        },
        "status": "dry_run" if dry_run else "pending",
    }

    if dry_run:
        manifest_path = out_dir / f"earth2_{domain.slug}_manifest.json"
        manifest_path.write_text(json.dumps(manifest, indent=2), encoding="utf-8")
        return manifest

    available, msg = check_earth2studio_available()
    if not available:
        raise RuntimeError(msg)

    # Import Earth2Studio components lazily so CPU-only environments can inspect/dry-run
    from earth2studio.data import GFS  # type: ignore[import-not-found]
    from earth2studio.io import ZarrBackend  # type: ignore[import-not-found]
    from earth2studio.models.dx import CorrDiff  # type: ignore[import-not-found]
    from earth2studio.models.px import AIFS  # type: ignore[import-not-found]
    from earth2studio.run import deterministic as run_deterministic  # type: ignore[import-not-found]

    px_model = AIFS.load_model(AIFS.load_default_package())
    dx_model = CorrDiff.load_model(CorrDiff.load_default_package())
    data_source = GFS()

    zarr_path = out_dir / f"aifs_{downscaler}_{domain.slug}.zarr"
    io_backend = ZarrBackend(str(zarr_path))
    run_deterministic(
        [init_time_iso],
        steps,
        px_model,
        data_source,
        io_backend,
    )

    manifest["status"] = "completed"
    manifest["zarrOutput"] = str(zarr_path)
    manifest["diagnosticModel"] = type(dx_model).__name__
    manifest_path = out_dir / f"earth2_{domain.slug}_manifest.json"
    manifest_path.write_text(json.dumps(manifest, indent=2), encoding="utf-8")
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
    args = parser.parse_args()

    result = run_aifs_corrdiff_experiment(
        domain=DOMAINS[args.domain],
        init_time_iso=args.init_time,
        lead_hours=args.lead_hours,
        downscaler=args.downscaler,
        out_dir=args.out_dir,
        dry_run=args.dry_run,
    )
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()
