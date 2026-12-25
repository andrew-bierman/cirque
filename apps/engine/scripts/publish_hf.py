#!/usr/bin/env python3
"""Publish CirqueBench dataset & Cirque-1 model artifacts to Hugging Face Hub."""

from __future__ import annotations

import argparse
import json
import math
import os
from pathlib import Path

# CLAUDE.md section 6: compact live edge weights must stay under 300 KB.
MAX_EDGE_WEIGHTS_BYTES = 300 * 1024
# Guard against uploading a wrong/huge file by accident (largest real parquet is well below).
MAX_UPLOAD_BYTES = 2 * 1024**3
PARQUET_MAGIC = b"PAR1"


def _reject_non_finite(token: str) -> float:
    raise ValueError(f"non-finite JSON number {token}")


def _has_non_finite(node: object) -> bool:
    if isinstance(node, float):
        return not math.isfinite(node)
    if isinstance(node, dict):
        return any(_has_non_finite(v) for v in node.values())
    if isinstance(node, list):
        return any(_has_non_finite(v) for v in node)
    return False


def validate_upload(local_path: Path, remote_name: str) -> None:
    """Validate one artifact before it is uploaded; raise ``ValueError`` describing the defect.

    * every file: exists, is a regular file, non-empty, below ``MAX_UPLOAD_BYTES``
    * ``.parquet``: starts and ends with the ``PAR1`` magic (catches truncated downloads)
    * ``.json``: strict JSON (no NaN/Infinity) with an object root
    * edge weights (``edge_model*.json`` / ``cirque-*.json``): has an ``mlp`` block with
      ``layers``/``inputMean``/``inputStd`` and is under ``MAX_EDGE_WEIGHTS_BYTES``
    """
    if not local_path.is_file():
        raise ValueError(f"{local_path} is not a file")
    size = local_path.stat().st_size
    if size == 0:
        raise ValueError(f"{local_path} is empty")
    if size > MAX_UPLOAD_BYTES:
        raise ValueError(f"{local_path} is {size} bytes, above the {MAX_UPLOAD_BYTES} byte cap")

    suffix = local_path.suffix.lower()
    if suffix == ".parquet":
        with local_path.open("rb") as fh:
            head = fh.read(4)
            fh.seek(-4, os.SEEK_END)
            tail = fh.read(4)
        if size < 12 or head != PARQUET_MAGIC or tail != PARQUET_MAGIC:
            raise ValueError(f"{local_path} is not a complete Parquet file (bad PAR1 magic)")
    elif suffix == ".json":
        try:
            payload = json.loads(
                local_path.read_text(encoding="utf-8"), parse_constant=_reject_non_finite
            )
        except (UnicodeDecodeError, ValueError) as exc:
            raise ValueError(f"{local_path} is not strict JSON: {exc}") from exc
        if not isinstance(payload, dict):
            raise ValueError(f"{local_path} must contain a JSON object")
        if _has_non_finite(payload):
            raise ValueError(f"{local_path} contains non-finite numbers")
        if remote_name.startswith(("edge_model", "cirque-")):
            mlp = payload.get("mlp")
            if not isinstance(mlp, dict) or not all(
                k in mlp for k in ("layers", "inputMean", "inputStd")
            ):
                raise ValueError(f"{local_path} is not an edge model (missing mlp weights)")
            if size > MAX_EDGE_WEIGHTS_BYTES:
                raise ValueError(
                    f"{local_path} is {size / 1024:.0f} KB; edge weights must stay under "
                    f"{MAX_EDGE_WEIGHTS_BYTES // 1024} KB"
                )


def validate_uploads(uploads: list[tuple[Path, str]]) -> None:
    """Validate every planned upload, reporting all defects at once."""
    problems: list[str] = []
    for local_p, remote_p in uploads:
        try:
            validate_upload(local_p, remote_p)
        except ValueError as exc:
            problems.append(str(exc))
    if problems:
        raise ValueError("Refusing to publish invalid artifacts:\n  - " + "\n  - ".join(problems))


def _resolve_repo_id(requested: str, username: str, explicit: bool) -> str:
    if explicit or "/" not in requested:
        return requested
    _, name = requested.split("/", 1)
    return f"{username}/{name}"


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(
        description="Upload CirqueBench datasets & Cirque-1 weights/cards to Hugging Face Hub."
    )
    parser.add_argument(
        "--dataset-repo",
        type=str,
        default=None,
        help="Hugging Face dataset repository ID (defaults to <whoami>/cirque-snotel-hrrr-3km).",
    )
    parser.add_argument(
        "--model-repo",
        type=str,
        default=None,
        help="Hugging Face model repository ID (defaults to <whoami>/cirque-1-edge).",
    )
    parser.add_argument(
        "--parquet-v3",
        type=Path,
        default=Path.home() / ".cache/cirque/phase6/artifacts/snotel_hrrr_3km_v3.parquet",
        help="Path to CirqueBench-CONUS-v3 (snotel_hrrr_3km_v3.parquet).",
    )
    parser.add_argument(
        "--global-parquet",
        type=Path,
        default=Path.home() / ".cache/cirque/phase7/global_mountain_era5_v3.parquet",
        help="Path to CirqueBench-Global-v3 (global_mountain_era5_v3.parquet).",
    )
    parser.add_argument(
        "--weights-v4",
        type=Path,
        default=Path.home() / ".cache/cirque/phase6/edge_model_v4.json",
        help="Path to Cirque-1.4-Edge-CONUS (edge_model_v4.json).",
    )
    parser.add_argument(
        "--global-weights",
        type=Path,
        default=Path.home() / ".cache/cirque/phase7/edge_model_global_v6.json",
        help="Path to Cirque-1.6-Edge-Global (edge_model_global_v6.json).",
    )
    parser.add_argument(
        "--weights-v5",
        type=Path,
        default=Path.home() / ".cache/cirque/cirque2/edge_model_v5.json",
        help="Path to Cirque-2.0-Edge-CONUS (edge_model_v5.json).",
    )
    parser.add_argument(
        "--global-weights-v7",
        type=Path,
        default=Path.home() / ".cache/cirque/cirque2/edge_model_global_v7.json",
        help="Path to Cirque-2.0-Edge-Global (edge_model_global_v7.json).",
    )
    parser.add_argument(
        "--global-weights-v8",
        type=Path,
        default=Path.home() / ".cache/cirque/arco_era5/edge_model_global_v8.json",
        help="Path to Cirque-2.1-Edge-Global (cirque-2.1-global.json).",
    )
    parser.add_argument(
        "--global-parquet-v4",
        type=Path,
        default=Path.home() / ".cache/cirque/arco_era5/global_mountain_arco_era5_v4.parquet",
        help="Path to CirqueBench-Global-v4 ARCO-ERA5 Parquet.",
    )
    parser.add_argument(
        "--backfill-2026",
        type=Path,
        default=Path.home() / ".cache/cirque/cirque2/snotel_hrrr_3km_2026_backfill.parquet",
        help="Path to 2025-26 unseen winter backfill Parquet.",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Validate local files and print planned uploads without calling Hugging Face Hub "
        "(this is the default; kept for backwards compatibility).",
    )
    parser.add_argument(
        "--publish",
        action="store_true",
        help="Actually create repos and upload to Hugging Face Hub (public, hard to retract). "
        "Without this flag the script only validates and prints the plan.",
    )
    args = parser.parse_args(argv)
    if args.publish and args.dry_run:
        parser.error("--publish and --dry-run are mutually exclusive")

    engine_dir = Path(__file__).resolve().parents[1]
    repo_root = engine_dir.parents[1]
    dataset_card = engine_dir / "hf" / "dataset_card.md"
    model_card = engine_dir / "hf" / "model_card.md"
    citation_cff = repo_root / "CITATION.cff"
    paper_md = repo_root / "docs" / "research" / "cirque-mountain-snowfall-paper.md"
    bench_json = engine_dir / "experiments" / "scientific_benchmark_v1.json"
    bench_md = engine_dir / "experiments" / "scientific_benchmark_v1.md"
    bench2_json = engine_dir / "experiments" / "scientific_benchmark_v2.json"
    bench2_md = engine_dir / "experiments" / "scientific_benchmark_v2.md"
    bench_g4_json = engine_dir / "experiments" / "scientific_benchmark_global_v4.json"
    bench_g4_md = engine_dir / "experiments" / "scientific_benchmark_global_v4.md"
    ghcn_manifest = engine_dir / "experiments" / "datasets" / "ghcn_mountain_global_v1.json"
    global_manifest = engine_dir / "experiments" / "datasets" / "global_mountain_era5_v3.json"
    global_v4_manifest = engine_dir / "experiments" / "datasets" / "global_mountain_era5_v4.json"
    hrrr_v3_manifest = engine_dir / "experiments" / "datasets" / "snotel_hrrr_3km_v3.json"
    backfill_manifest = (
        engine_dir / "experiments" / "datasets" / "snotel_hrrr_3km_2026_backfill.json"
    )

    required_files = [
        dataset_card,
        model_card,
        citation_cff,
        paper_md,
        bench_json,
        bench_md,
        ghcn_manifest,
        global_manifest,
        hrrr_v3_manifest,
    ]
    for required in required_files:
        if not required.exists():
            raise FileNotFoundError(f"Missing required artifact: {required}")

    dataset_uploads: list[tuple[Path, str]] = [
        (dataset_card, "README.md"),
        (citation_cff, "CITATION.cff"),
        (ghcn_manifest, "ghcn_mountain_global_v1.json"),
        (global_manifest, "global_mountain_era5_v3.json"),
        (hrrr_v3_manifest, "snotel_hrrr_3km_v3.json"),
        (bench_json, "scientific_benchmark_v1.json"),
        (bench_md, "scientific_benchmark_v1.md"),
    ]
    if backfill_manifest.exists():
        dataset_uploads.append((backfill_manifest, "snotel_hrrr_3km_2026_backfill.json"))
    if bench2_json.exists():
        dataset_uploads.append((bench2_json, "scientific_benchmark_v2.json"))
    if bench2_md.exists():
        dataset_uploads.append((bench2_md, "scientific_benchmark_v2.md"))
    if args.parquet_v3.exists():
        dataset_uploads.append((args.parquet_v3, "snotel_hrrr_3km_v3.parquet"))
    if args.global_parquet.exists():
        dataset_uploads.append((args.global_parquet, "global_mountain_era5_v3.parquet"))
    if global_v4_manifest.exists():
        dataset_uploads.append((global_v4_manifest, "global_mountain_era5_v4.json"))
    if bench_g4_json.exists():
        dataset_uploads.append((bench_g4_json, "scientific_benchmark_global_v4.json"))
    if bench_g4_md.exists():
        dataset_uploads.append((bench_g4_md, "scientific_benchmark_global_v4.md"))
    if args.global_parquet_v4.exists():
        dataset_uploads.append((args.global_parquet_v4, "global_mountain_arco_era5_v4.parquet"))
    if args.backfill_2026.exists():
        dataset_uploads.append((args.backfill_2026, "snotel_hrrr_3km_2026_backfill.parquet"))

    model_uploads: list[tuple[Path, str]] = [
        (model_card, "README.md"),
        (citation_cff, "CITATION.cff"),
        (paper_md, "cirque-mountain-snowfall-paper.md"),
        (bench_json, "scientific_benchmark_v1.json"),
        (bench_md, "scientific_benchmark_v1.md"),
    ]
    if bench2_json.exists():
        model_uploads.append((bench2_json, "scientific_benchmark_v2.json"))
    if bench2_md.exists():
        model_uploads.append((bench2_md, "scientific_benchmark_v2.md"))
    if args.weights_v4.exists():
        model_uploads.append((args.weights_v4, "edge_model_v4.json"))
    if args.weights_v5.exists():
        model_uploads.append((args.weights_v5, "edge_model_v5.json"))
    if args.global_weights.exists():
        model_uploads.append((args.global_weights, "edge_model_global_v6.json"))
    if args.global_weights_v7.exists():
        model_uploads.append((args.global_weights_v7, "edge_model_global_v7.json"))
    if args.global_weights_v8.exists():
        model_uploads.append((args.global_weights_v8, "cirque-2.1-global.json"))
    if bench_g4_json.exists():
        model_uploads.append((bench_g4_json, "scientific_benchmark_global_v4.json"))
    if bench_g4_md.exists():
        model_uploads.append((bench_g4_md, "scientific_benchmark_global_v4.md"))

    optional_inputs = {
        "--parquet-v3": args.parquet_v3,
        "--global-parquet": args.global_parquet,
        "--global-parquet-v4": args.global_parquet_v4,
        "--backfill-2026": args.backfill_2026,
        "--weights-v4": args.weights_v4,
        "--weights-v5": args.weights_v5,
        "--global-weights": args.global_weights,
        "--global-weights-v7": args.global_weights_v7,
        "--global-weights-v8": args.global_weights_v8,
    }
    for flag, path in optional_inputs.items():
        if not path.exists():
            print(f"[skip] {flag} not found, will not be uploaded: {path}")

    validate_uploads(dataset_uploads + model_uploads)

    if not args.publish:
        ds_repo = args.dataset_repo or "<whoami>/cirque-snotel-hrrr-3km"
        md_repo = args.model_repo or "<whoami>/cirque-1-edge"
        print(f"[dry-run] Dataset repo: {ds_repo}")
        for local_p, remote_p in dataset_uploads:
            print(f"  - {local_p} ({local_p.stat().st_size:,} bytes) -> {remote_p}")
        print(f"[dry-run] Model repo: {md_repo}")
        for local_p, remote_p in model_uploads:
            print(f"  - {local_p} ({local_p.stat().st_size:,} bytes) -> {remote_p}")
        print("[dry-run] Nothing was uploaded. Re-run with --publish to upload.")
        return

    cached_token = Path.home() / ".cache" / "huggingface" / "token"
    token = os.environ.get("HF_TOKEN", "").strip() or None
    if token is None and not (cached_token.exists() and cached_token.stat().st_size > 0):
        raise RuntimeError(
            "HF_TOKEN environment variable or ~/.cache/huggingface/token is required to publish."
        )

    from huggingface_hub import HfApi

    api = HfApi(token=token)
    username = str(api.whoami()["name"])
    ds_repo = _resolve_repo_id(
        args.dataset_repo or f"{username}/cirque-snotel-hrrr-3km",
        username,
        args.dataset_repo is not None,
    )
    md_repo = _resolve_repo_id(
        args.model_repo or f"{username}/cirque-1-edge",
        username,
        args.model_repo is not None,
    )

    api.create_repo(repo_id=ds_repo, repo_type="dataset", exist_ok=True)
    for local_p, remote_p in dataset_uploads:
        api.upload_file(
            path_or_fileobj=str(local_p),
            path_in_repo=remote_p,
            repo_id=ds_repo,
            repo_type="dataset",
        )

    api.create_repo(repo_id=md_repo, repo_type="model", exist_ok=True)
    for local_p, remote_p in model_uploads:
        api.upload_file(
            path_or_fileobj=str(local_p),
            path_in_repo=remote_p,
            repo_id=md_repo,
            repo_type="model",
        )

    print(f"Published dataset: https://huggingface.co/datasets/{ds_repo}")
    print(f"Published model: https://huggingface.co/{md_repo}")


if __name__ == "__main__":
    main()
