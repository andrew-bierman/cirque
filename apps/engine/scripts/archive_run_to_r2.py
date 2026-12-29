#!/usr/bin/env python3
"""Stage and optionally upload Cirque ML runs/artifacts to Cloudflare R2."""

from __future__ import annotations

import argparse
import json
import subprocess
from datetime import UTC, datetime
from pathlib import Path

from cirque_engine.ml.archive import (
    DEFAULT_R2_BUCKET,
    load_cloudflare_env,
    r2_credentials_available,
    stage_run_archive,
    upload_staged_dir_to_r2,
)


def _git_sha() -> str:
    try:
        return subprocess.check_output(["git", "rev-parse", "--short", "HEAD"], text=True).strip()
    except Exception:
        return "unknown"


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--run-id", required=True)
    parser.add_argument("--track", required=True, choices=["conus", "global", "conus-mh"])
    parser.add_argument("--dataset-id", required=True)
    parser.add_argument("--model", type=Path, default=None)
    parser.add_argument("--benchmark", type=Path, required=True)
    parser.add_argument("--predictions", type=Path, default=None)
    parser.add_argument("--bucket", default=DEFAULT_R2_BUCKET)
    parser.add_argument(
        "--staging-root",
        type=Path,
        default=Path.home() / ".cache" / "cirque-ml" / "archive",
    )
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()
    load_cloudflare_env()

    bench = json.loads(args.benchmark.read_text(encoding="utf-8"))
    run_dir, record = stage_run_archive(
        staging_root=args.staging_root,
        run_id=args.run_id,
        created_at_utc=datetime.now(UTC).isoformat(),
        track=args.track,
        dataset_id=args.dataset_id,
        git_sha=_git_sha(),
        hyperparameters={
            k: bench[k]
            for k in ("best_config", "best_seed", "selected_heavy_alpha", "edges", "heavy_alpha")
            if k in bench
        },
        metrics=bench,
        model_path=args.model,
        benchmark_path=args.benchmark,
        predictions_path=args.predictions,
        bucket=args.bucket,
    )
    should_dry_run = args.dry_run or not r2_credentials_available()
    keys = upload_staged_dir_to_r2(
        run_dir, bucket=args.bucket, r2_prefix=record.r2_prefix, dry_run=should_dry_run
    )
    print(
        json.dumps(
            {
                "staged_dir": str(run_dir),
                "bucket": args.bucket,
                "uploaded": not should_dry_run,
                "keys": keys,
            },
            indent=2,
        )
    )


if __name__ == "__main__":
    main()
