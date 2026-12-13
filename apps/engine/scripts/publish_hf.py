#!/usr/bin/env python3
"""Publish CirqueBench dataset & Cirque-1 model artifacts to Hugging Face Hub."""

from __future__ import annotations

import argparse
import os
from pathlib import Path


def _resolve_repo_id(requested: str, username: str, explicit: bool) -> str:
    if explicit or "/" not in requested:
        return requested
    _, name = requested.split("/", 1)
    return f"{username}/{name}"


def main() -> None:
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
        help="Validate local files and print planned uploads without calling Hugging Face Hub.",
    )
    args = parser.parse_args()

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

    if args.dry_run:
        ds_repo = args.dataset_repo or "andrew-bierman/cirque-snotel-hrrr-3km"
        md_repo = args.model_repo or "andrew-bierman/cirque-1-edge"
        print(f"[dry-run] Dataset repo: {ds_repo}")
        for local_p, remote_p in dataset_uploads:
            print(f"  - {local_p} -> {remote_p}")
        print(f"[dry-run] Model repo: {md_repo}")
        for local_p, remote_p in model_uploads:
            print(f"  - {local_p} -> {remote_p}")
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
