#!/usr/bin/env python3
"""Publish Cirque ML dataset & model artifacts to Hugging Face Hub."""

from __future__ import annotations

import argparse
import os
from pathlib import Path


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Upload Cirque dataset & EdgeModelV3 model cards/weights to Hugging Face Hub."
    )
    parser.add_argument(
        "--dataset-repo",
        type=str,
        default="andrew-bierman/cirque-snotel-hrrr-3km",
        help="Hugging Face dataset repository ID.",
    )
    parser.add_argument(
        "--model-repo",
        type=str,
        default="andrew-bierman/cirque-edge-model-v3",
        help="Hugging Face model repository ID.",
    )
    parser.add_argument(
        "--parquet",
        type=Path,
        default=Path.home() / ".cache/cirque/colab-hrrr-p3/snotel_hrrr_3km_v2.parquet",
        help="Path to snotel_hrrr_3km_v2.parquet.",
    )
    parser.add_argument(
        "--weights",
        type=Path,
        default=Path.home() / ".cache/cirque/colab-hrrr-p3b/edge_model_v3.json",
        help="Path to exported edge_model_v3.json.",
    )
    parser.add_argument(
        "--parquet-v3",
        type=Path,
        default=Path.home() / ".cache/cirque/phase6/snotel_hrrr_3km_v3.parquet",
        help="Path to Phase 6 snotel_hrrr_3km_v3.parquet.",
    )
    parser.add_argument(
        "--weights-v4",
        type=Path,
        default=Path.home() / ".cache/cirque/phase6/edge_model_v4.json",
        help="Path to exported Phase 6 edge_model_v4.json.",
    )
    parser.add_argument(
        "--global-parquet",
        type=Path,
        default=Path.home() / ".cache/cirque/phase5/global_mountain_era5_v2.parquet",
        help="Path to global_mountain_era5_v2.parquet.",
    )
    parser.add_argument(
        "--global-weights",
        type=Path,
        default=Path.home() / ".cache/cirque/phase5/edge_model_global_v5.json",
        help="Path to exported edge_model_global_v5.json.",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Validate local files and print planned uploads without calling Hugging Face Hub.",
    )
    args = parser.parse_args()

    engine_dir = Path(__file__).resolve().parents[1]
    dataset_card = engine_dir / "hf" / "dataset_card.md"
    model_card = engine_dir / "hf" / "model_card.md"
    ghcn_manifest = engine_dir / "experiments" / "datasets" / "ghcn_mountain_global_v1.json"
    global_manifest = engine_dir / "experiments" / "datasets" / "global_mountain_era5_v2.json"
    hrrr_v3_manifest = engine_dir / "experiments" / "datasets" / "snotel_hrrr_3km_v3.json"

    for required in (dataset_card, model_card, ghcn_manifest, global_manifest, hrrr_v3_manifest):
        if not required.exists():
            raise FileNotFoundError(f"Missing required artifact: {required}")

    if args.dry_run:
        print(f"[dry-run] Dataset repo: {args.dataset_repo}")
        print(f"  - {dataset_card} -> README.md")
        print(f"  - {ghcn_manifest} -> ghcn_mountain_global_v1.json")
        print(f"  - {global_manifest} -> global_mountain_era5_v2.json")
        print(f"  - {hrrr_v3_manifest} -> snotel_hrrr_3km_v3.json")
        if args.parquet.exists():
            print(f"  - {args.parquet} -> snotel_hrrr_3km_v2.parquet")
        if args.parquet_v3.exists():
            print(f"  - {args.parquet_v3} -> snotel_hrrr_3km_v3.parquet")
        if args.global_parquet.exists():
            print(f"  - {args.global_parquet} -> global_mountain_era5_v2.parquet")
        print(f"[dry-run] Model repo: {args.model_repo}")
        print(f"  - {model_card} -> README.md")
        if args.weights.exists():
            print(f"  - {args.weights} -> edge_model_v3.json")
        if args.weights_v4.exists():
            print(f"  - {args.weights_v4} -> edge_model_v4.json")
        if args.global_weights.exists():
            print(f"  - {args.global_weights} -> edge_model_global_v5.json")
        return

    token = os.environ.get("HF_TOKEN", "").strip()
    if not token:
        raise RuntimeError("HF_TOKEN environment variable is required to publish to Hugging Face.")

    from huggingface_hub import HfApi

    api = HfApi(token=token)
    api.create_repo(repo_id=args.dataset_repo, repo_type="dataset", exist_ok=True)
    api.upload_file(
        path_or_fileobj=str(dataset_card),
        path_in_repo="README.md",
        repo_id=args.dataset_repo,
        repo_type="dataset",
    )
    api.upload_file(
        path_or_fileobj=str(ghcn_manifest),
        path_in_repo="ghcn_mountain_global_v1.json",
        repo_id=args.dataset_repo,
        repo_type="dataset",
    )
    api.upload_file(
        path_or_fileobj=str(global_manifest),
        path_in_repo="global_mountain_era5_v2.json",
        repo_id=args.dataset_repo,
        repo_type="dataset",
    )
    api.upload_file(
        path_or_fileobj=str(hrrr_v3_manifest),
        path_in_repo="snotel_hrrr_3km_v3.json",
        repo_id=args.dataset_repo,
        repo_type="dataset",
    )
    if args.parquet.exists():
        api.upload_file(
            path_or_fileobj=str(args.parquet),
            path_in_repo="snotel_hrrr_3km_v2.parquet",
            repo_id=args.dataset_repo,
            repo_type="dataset",
        )
    if args.parquet_v3.exists():
        api.upload_file(
            path_or_fileobj=str(args.parquet_v3),
            path_in_repo="snotel_hrrr_3km_v3.parquet",
            repo_id=args.dataset_repo,
            repo_type="dataset",
        )
    if args.global_parquet.exists():
        api.upload_file(
            path_or_fileobj=str(args.global_parquet),
            path_in_repo="global_mountain_era5_v2.parquet",
            repo_id=args.dataset_repo,
            repo_type="dataset",
        )

    api.create_repo(repo_id=args.model_repo, repo_type="model", exist_ok=True)
    api.upload_file(
        path_or_fileobj=str(model_card),
        path_in_repo="README.md",
        repo_id=args.model_repo,
        repo_type="model",
    )
    if args.weights.exists():
        api.upload_file(
            path_or_fileobj=str(args.weights),
            path_in_repo="edge_model_v3.json",
            repo_id=args.model_repo,
            repo_type="model",
        )
    if args.weights_v4.exists():
        api.upload_file(
            path_or_fileobj=str(args.weights_v4),
            path_in_repo="edge_model_v4.json",
            repo_id=args.model_repo,
            repo_type="model",
        )
    if args.global_weights.exists():
        api.upload_file(
            path_or_fileobj=str(args.global_weights),
            path_in_repo="edge_model_global_v5.json",
            repo_id=args.model_repo,
            repo_type="model",
        )

    print(f"Published dataset to https://huggingface.co/datasets/{args.dataset_repo}")
    print(f"Published model to https://huggingface.co/{args.model_repo}")


if __name__ == "__main__":
    main()
