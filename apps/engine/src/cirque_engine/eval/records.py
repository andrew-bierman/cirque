"""Safe writers for committed experiment records (benchmark JSON/Markdown under experiments/).

Benchmark scripts default to writing straight into ``apps/engine/experiments``, whose files
are committed and cited by the leaderboard and paper. These helpers make overwriting an
existing record an explicit decision (``--overwrite`` or ``CIRQUE_OVERWRITE_EXPERIMENTS=1``),
write atomically, and refuse to serialise NaN/Infinity into a published JSON record.
"""

from __future__ import annotations

import json
import os
import sys
from collections.abc import Iterable, Sequence
from pathlib import Path
from typing import Any

OVERWRITE_FLAG = "--overwrite"
OVERWRITE_ENV = "CIRQUE_OVERWRITE_EXPERIMENTS"


def overwrite_requested(argv: Sequence[str] | None = None) -> bool:
    """True when the caller opted into replacing existing experiment records."""
    args = sys.argv[1:] if argv is None else argv
    if OVERWRITE_FLAG in args:
        return True
    return os.environ.get(OVERWRITE_ENV, "").strip().lower() in {"1", "true", "yes"}


def ensure_writable(paths: Iterable[Path | str], *, overwrite: bool) -> None:
    """Fail fast (before any expensive benchmark work) if a record would be clobbered."""
    existing = [str(p) for p in map(Path, paths) if p.exists()]
    if existing and not overwrite:
        raise FileExistsError(
            "Refusing to overwrite existing experiment record(s): "
            + ", ".join(existing)
            + f". Re-run with {OVERWRITE_FLAG} (or {OVERWRITE_ENV}=1) to replace them."
        )


def require_inputs(paths: Iterable[Path | str]) -> None:
    """Raise one clear error listing every missing benchmark input file."""
    missing = [str(p) for p in map(Path, paths) if not p.is_file()]
    if missing:
        raise FileNotFoundError(
            "Missing benchmark input file(s): "
            + ", ".join(missing)
            + ". Build or download them into ~/.cache/cirque/ first."
        )


def first_existing(candidates: Sequence[Path | str]) -> Path:
    """Return the first candidate that exists (else the first one, for error messages)."""
    paths = [Path(c) for c in candidates]
    if not paths:
        raise ValueError("first_existing requires at least one candidate path")
    return next((p for p in paths if p.is_file()), paths[0])


def dumps_record(payload: Any, *, indent: int | None = 2) -> str:
    """Serialise a record as strict JSON; NaN/Infinity raise instead of being written."""
    try:
        return json.dumps(payload, indent=indent, allow_nan=False)
    except ValueError as exc:
        raise ValueError(
            f"Experiment record contains NaN/Infinity and cannot be written as JSON: {exc}"
        ) from exc


def write_text_atomic(path: Path | str, text: str) -> Path:
    """Write ``text`` via a sibling temp file + rename so readers never see a partial file."""
    target = Path(path)
    target.parent.mkdir(parents=True, exist_ok=True)
    tmp = target.with_name(f".{target.name}.{os.getpid()}.tmp")
    try:
        tmp.write_text(text, encoding="utf-8")
        os.replace(tmp, target)
    finally:
        tmp.unlink(missing_ok=True)
    return target


def write_record(path: Path | str, content: Any, *, overwrite: bool) -> Path:
    """Write a Markdown string or JSON-serialisable record, honouring the overwrite guard."""
    target = Path(path)
    ensure_writable([target], overwrite=overwrite)
    text = content if isinstance(content, str) else dumps_record(content) + "\n"
    return write_text_atomic(target, text)
