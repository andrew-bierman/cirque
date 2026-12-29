"""Structured archival of Cirque ML training runs, weights, and holdout predictions to R2."""

from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import urllib.parse
import urllib.request
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any

from cirque_engine.ml.tracking import atomic_write_text

_RUN_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$")

DEFAULT_R2_BUCKET = "cirque-forecasts"
DEFAULT_ARCHIVE_PREFIX = "ml-archive"


@dataclass(frozen=True, slots=True)
class ArchivedRunRecord:
    """Self-contained metadata record stored alongside each archived ML run."""

    run_id: str
    created_at_utc: str
    track: str
    dataset_id: str
    git_sha: str
    hyperparameters: dict[str, Any]
    metrics: dict[str, Any]
    model_sha256: str = ""
    model_size_bytes: int = 0
    r2_bucket: str = DEFAULT_R2_BUCKET
    r2_prefix: str = ""
    files: list[str] = field(default_factory=list)

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


def sha256_file(path: Path) -> str:
    """Compute hex SHA-256 digest of a file."""
    digest = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def stage_run_archive(
    *,
    staging_root: Path,
    run_id: str,
    created_at_utc: str,
    track: str,
    dataset_id: str,
    git_sha: str,
    hyperparameters: dict[str, Any],
    metrics: dict[str, Any],
    model_path: Path | None = None,
    benchmark_path: Path | None = None,
    predictions_path: Path | None = None,
    bucket: str = DEFAULT_R2_BUCKET,
    prefix: str = DEFAULT_ARCHIVE_PREFIX,
) -> tuple[Path, ArchivedRunRecord]:
    """Stage a complete run bundle under ``<staging_root>/<prefix>/runs/<run_id>/``."""
    if not isinstance(run_id, str) or not _RUN_ID_RE.fullmatch(run_id):
        raise ValueError(
            f"run_id {run_id!r} is not a safe directory name; use letters, digits, '.', '_' "
            "and '-' only (must start with a letter or digit)"
        )
    clean_prefix = prefix.strip("/")
    r2_prefix = f"{clean_prefix}/runs/{run_id}" if clean_prefix else f"runs/{run_id}"
    run_dir = staging_root / r2_prefix
    run_dir.mkdir(parents=True, exist_ok=True)

    staged_files: list[str] = []
    model_sha = ""
    model_bytes = 0
    if model_path is not None and model_path.exists():
        dst = run_dir / "model.json"
        shutil.copy2(model_path, dst)
        model_sha = sha256_file(dst)
        model_bytes = dst.stat().st_size
        staged_files.append("model.json")

    if benchmark_path is not None and benchmark_path.exists():
        shutil.copy2(benchmark_path, run_dir / "benchmark.json")
        staged_files.append("benchmark.json")

    if predictions_path is not None and predictions_path.exists():
        dst_name = "holdout_predictions" + predictions_path.suffix
        shutil.copy2(predictions_path, run_dir / dst_name)
        staged_files.append(dst_name)

    staged_files.append("manifest.json")
    record = ArchivedRunRecord(
        run_id=run_id,
        created_at_utc=created_at_utc,
        track=track,
        dataset_id=dataset_id,
        git_sha=git_sha,
        hyperparameters=hyperparameters,
        metrics=metrics,
        model_sha256=model_sha,
        model_size_bytes=model_bytes,
        r2_bucket=bucket,
        r2_prefix=r2_prefix,
        files=staged_files,
    )
    try:
        manifest_text = json.dumps(record.to_dict(), indent=2, allow_nan=False) + "\n"
    except ValueError as exc:
        raise ValueError(
            f"ArchivedRunRecord {run_id!r} contains a non-finite number: {exc}"
        ) from exc
    atomic_write_text(run_dir / "manifest.json", manifest_text)
    return run_dir, record


def load_cloudflare_env(env_path: Path | None = None) -> None:
    """Load CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID from ~/.cloudflare-env if unset."""
    path = env_path or (Path.home() / ".cloudflare-env")
    if not path.exists():
        return
    for raw_line in path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        if line.startswith("export "):
            line = line[len("export ") :].strip()
        key, val = line.split("=", 1)
        key = key.strip()
        val = val.strip().strip('"').strip("'")
        if key in {"CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID"} and not os.environ.get(key):
            os.environ[key] = val


def r2_credentials_available() -> bool:
    """Return True if Cloudflare R2 REST or S3-compatible credentials are present in env."""
    rest_ok = bool(
        os.environ.get("CLOUDFLARE_API_TOKEN") and os.environ.get("CLOUDFLARE_ACCOUNT_ID")
    )
    s3_ok = bool(
        os.environ.get("R2_ACCOUNT_ID")
        and os.environ.get("R2_ACCESS_KEY_ID")
        and os.environ.get("R2_SECRET_ACCESS_KEY")
    )
    return rest_ok or s3_ok


def upload_staged_dir_to_r2(
    run_dir: Path,
    *,
    bucket: str,
    r2_prefix: str,
    dry_run: bool = False,
) -> list[str]:
    """Upload all files in ``run_dir`` to Cloudflare R2 under ``r2_prefix``."""
    keys = [f"{r2_prefix.strip('/')}/{p.name}" for p in sorted(run_dir.iterdir()) if p.is_file()]
    if dry_run:
        return keys
    if not r2_credentials_available():
        raise RuntimeError(
            "Missing CLOUDFLARE_API_TOKEN/CLOUDFLARE_ACCOUNT_ID or R2 S3 credentials."
        )

    token = os.environ.get("CLOUDFLARE_API_TOKEN")
    account_id = os.environ.get("CLOUDFLARE_ACCOUNT_ID")
    if token and account_id:
        for path in sorted(run_dir.iterdir()):
            if not path.is_file():
                continue
            key = f"{r2_prefix.strip('/')}/{path.name}"
            encoded_key = urllib.parse.quote(key, safe="/")
            url = (
                f"https://api.cloudflare.com/client/v4/accounts/{account_id}"
                f"/r2/buckets/{bucket}/objects/{encoded_key}"
            )
            ctype = "application/json" if path.suffix == ".json" else "application/octet-stream"
            req = urllib.request.Request(
                url,
                data=path.read_bytes(),
                method="PUT",
                headers={
                    "Authorization": f"Bearer {token}",
                    "Content-Type": ctype,
                },
            )
            with urllib.request.urlopen(req, timeout=60) as resp:
                if resp.status not in (200, 201):
                    raise RuntimeError(f"R2 upload failed for {key}: HTTP {resp.status}")
        return keys

    import boto3

    endpoint = f"https://{os.environ['R2_ACCOUNT_ID']}.r2.cloudflarestorage.com"
    client = boto3.client(
        "s3",
        endpoint_url=endpoint,
        aws_access_key_id=os.environ["R2_ACCESS_KEY_ID"],
        aws_secret_access_key=os.environ["R2_SECRET_ACCESS_KEY"],
        region_name="auto",
    )
    for path in sorted(run_dir.iterdir()):
        if path.is_file():
            key = f"{r2_prefix.strip('/')}/{path.name}"
            client.upload_file(str(path), bucket, key)
    return keys
