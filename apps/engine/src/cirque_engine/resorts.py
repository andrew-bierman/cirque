"""Resort catalog loader backed by packages/contracts/fixtures/resorts.json."""

from __future__ import annotations

import json
import os
from functools import lru_cache
from pathlib import Path

from cirque_engine.schemas import Resort


def default_resorts_path() -> Path:
    """Locate packages/contracts/fixtures/resorts.json relative to the repository root."""
    env_override = os.environ.get("CIRQUE_RESORTS_PATH")
    if env_override:
        return Path(env_override)

    here = Path(__file__).resolve()
    for parent in here.parents:
        candidate = parent / "packages" / "contracts" / "fixtures" / "resorts.json"
        if candidate.exists():
            return candidate

    raise FileNotFoundError(
        "Could not locate packages/contracts/fixtures/resorts.json; "
        "set CIRQUE_RESORTS_PATH or pass an explicit path."
    )


@lru_cache(maxsize=4)
def _load_cached(resolved_path: Path) -> tuple[Resort, ...]:
    raw = json.loads(resolved_path.read_text(encoding="utf-8"))
    return tuple(Resort.model_validate(item) for item in raw)


def load_resorts(path: Path | str | None = None) -> list[Resort]:
    """Load and validate all resorts from the contracts catalog fixture."""
    target = Path(path).resolve() if path is not None else default_resorts_path().resolve()
    return list(_load_cached(target))


def get_resort(slug: str, path: Path | str | None = None) -> Resort:
    """Return a single resort by slug or raise KeyError if unknown."""
    for resort in load_resorts(path=path):
        if resort.slug == slug:
            return resort
    raise KeyError(f"Unknown resort slug: {slug!r}")


def list_resorts(featured_only: bool = False, path: Path | str | None = None) -> list[Resort]:
    """Return all resorts, optionally filtered to featured resorts."""
    resorts = load_resorts(path=path)
    if featured_only:
        return [r for r in resorts if r.featured]
    return resorts
