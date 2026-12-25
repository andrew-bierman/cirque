"""Helpers for checking the Colab notebooks without nbformat/nbconvert or a kernel.

Static AST helpers, plus small stand-ins for the Colab-only packages (pandas, pyarrow, catboost)
so notebook cells can be executed offline against in-test fixtures.
"""

from __future__ import annotations

import ast
import importlib
import inspect
import json
import types
import typing
from collections.abc import Iterator, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import numpy as np

COLAB_DIR = Path(__file__).resolve().parents[1] / "colab"
NOTEBOOK_PATHS = tuple(sorted(COLAB_DIR.glob("*.ipynb")))


@dataclass(frozen=True)
class CodeCell:
    index: int  # position among all cells (markdown included)
    source: str  # magics replaced by `pass` so the cell is plain Python
    raw_source: str
    tree: ast.Module


def load_notebook(path: Path) -> dict[str, Any]:
    return json.loads(path.read_text(encoding="utf-8"))


def strip_magics(source: str) -> str:
    """Replace IPython `!`/`%` lines with `pass`, keeping indentation and line numbers."""
    out = []
    for line in source.split("\n"):
        stripped = line.lstrip()
        if stripped.startswith(("!", "%")):
            out.append(line[: len(line) - len(stripped)] + "pass")
        else:
            out.append(line)
    return "\n".join(out)


def magic_lines(source: str) -> list[str]:
    return [ln.strip() for ln in source.split("\n") if ln.lstrip().startswith(("!", "%"))]


def code_cells(path: Path) -> list[CodeCell]:
    cells = []
    for index, cell in enumerate(load_notebook(path)["cells"]):
        if cell["cell_type"] != "code":
            continue
        raw = "".join(cell["source"])
        plain = strip_magics(raw)
        cells.append(
            CodeCell(
                index=index,
                source=plain,
                raw_source=raw,
                tree=ast.parse(plain, filename=f"{path.name}[cell {index}]"),
            )
        )
    return cells


def call_name(node: ast.Call) -> str:
    """Dotted name of a call target, e.g. `np.random.seed`; `().fit` for calls on call results."""
    parts: list[str] = []
    target: ast.expr = node.func
    while isinstance(target, ast.Attribute):
        parts.append(target.attr)
        target = target.value
    parts.append(target.id if isinstance(target, ast.Name) else "()")
    return ".".join(reversed(parts))


def ordered_calls(cells: list[CodeCell]) -> list[tuple[tuple[int, int, int], str]]:
    """Every call in the notebook as ((cell, line, col), dotted name), in execution order."""
    calls = []
    for cell in cells:
        for node in ast.walk(cell.tree):
            if isinstance(node, ast.Call):
                calls.append(((cell.index, node.lineno, node.col_offset), call_name(node)))
    return sorted(calls)


def string_constants(cells: list[CodeCell]) -> list[str]:
    return [
        node.value
        for cell in cells
        for node in ast.walk(cell.tree)
        if isinstance(node, ast.Constant) and isinstance(node.value, str)
    ]


def top_level_imports(cells: list[CodeCell]) -> set[str]:
    """Top-level package names imported anywhere in the notebook (lazy imports included)."""
    names: set[str] = set()
    for cell in cells:
        for node in ast.walk(cell.tree):
            if isinstance(node, ast.Import):
                names.update(alias.name.split(".")[0] for alias in node.names)
            elif isinstance(node, ast.ImportFrom) and node.module and node.level == 0:
                names.add(node.module.split(".")[0])
    return names


def list_assignment(cells: list[CodeCell], name: str) -> list[str] | None:
    """String items of a `NAME = [...]` literal assignment, or None when it is absent."""
    for cell in cells:
        for node in ast.walk(cell.tree):
            if (
                isinstance(node, ast.Assign)
                and any(isinstance(t, ast.Name) and t.id == name for t in node.targets)
                and isinstance(node.value, ast.List)
            ):
                return [ast.literal_eval(elt) for elt in node.value.elts]
    return None


# --------------------------------------------------------------------------------------
# Resolving `cirque_engine` usage against the installed package
# --------------------------------------------------------------------------------------


def _return_class(obj: Any) -> type | None:
    """Class produced by calling `obj`: the class itself, or a function's annotated return."""
    if inspect.isclass(obj):
        return obj
    try:
        hint = typing.get_type_hints(obj).get("return")
    except Exception:
        return None
    return hint if inspect.isclass(hint) else None


def _class_hints(cls: type) -> dict[str, Any]:
    try:
        return typing.get_type_hints(cls)
    except Exception:
        return {}


def _attribute_class(cls: type, attr: str) -> type | None:
    hint = _class_hints(cls).get(attr)
    return hint if inspect.isclass(hint) else None


def _has_attribute(cls: type, attr: str) -> bool:
    return (
        inspect.getattr_static(cls, attr, None) is not None
        or attr in _class_hints(cls)
        or attr in getattr(cls, "model_fields", {})
    )


class EngineUsageChecker:
    """Collect mismatches between a notebook's `cirque_engine` usage and the real package.

    Checks, as far as they are statically resolvable: imported names exist, calls to imported
    callables (and their methods) bind against the real signatures, and attribute chains on
    values returned by those callables exist on the annotated return types.
    """

    def __init__(self) -> None:
        self.errors: list[str] = []
        self.objects: dict[str, Any] = {}  # local name -> imported cirque_engine object
        self.var_types: dict[str, type | None] = {}  # variable -> class (None when ambiguous)
        self.checked_calls = 0

    def check(self, cells: list[CodeCell]) -> None:
        for cell in cells:
            self._collect_imports(cell)
        for cell in cells:
            self._collect_assignments(cell)
        for cell in cells:
            for node in ast.walk(cell.tree):
                if isinstance(node, ast.Call):
                    self._check_call(cell, node)
                elif isinstance(node, ast.Attribute):
                    self._check_attribute_chain(cell, node)

    def _collect_imports(self, cell: CodeCell) -> None:
        for node in ast.walk(cell.tree):
            if not isinstance(node, ast.ImportFrom) or not node.module:
                continue
            if node.module.split(".")[0] != "cirque_engine":
                continue
            try:
                module = importlib.import_module(node.module)
            except ImportError as exc:
                self.errors.append(f"cell {cell.index}: cannot import {node.module}: {exc}")
                continue
            for alias in node.names:
                if not hasattr(module, alias.name):
                    self.errors.append(
                        f"cell {cell.index}: {node.module} has no attribute {alias.name!r}"
                    )
                    continue
                self.objects[alias.asname or alias.name] = getattr(module, alias.name)

    def _resolve_callee(self, func: ast.expr) -> tuple[Any, bool] | None:
        """Return (callable, needs_self_placeholder) for a call target, if resolvable."""
        if isinstance(func, ast.Name) and func.id in self.objects:
            return self.objects[func.id], False
        if not isinstance(func, ast.Attribute):
            return None
        owner = func.value
        if isinstance(owner, ast.Name) and owner.id in self.objects:
            base = self.objects[owner.id]  # Class.classmethod(...) / module-level attribute
            return (getattr(base, func.attr), False) if hasattr(base, func.attr) else None
        owner_cls: type | None = None
        if isinstance(owner, ast.Call):
            resolved = self._resolve_callee(owner.func)  # Class(...).method(...)
            owner_cls = _return_class(resolved[0]) if resolved else None
        elif isinstance(owner, ast.Name):
            owner_cls = self.var_types.get(owner.id)  # instance.method(...)
        if owner_cls is None or owner_cls.__module__.split(".")[0] != "cirque_engine":
            return None
        raw = inspect.getattr_static(owner_cls, func.attr, None)
        if raw is None or isinstance(raw, property):
            return None
        if isinstance(raw, (classmethod, staticmethod)):
            return getattr(owner_cls, func.attr), False
        return (raw, True) if inspect.isfunction(raw) else None

    def _collect_assignments(self, cell: CodeCell) -> None:
        for node in ast.walk(cell.tree):
            if not isinstance(node, ast.Assign) or not isinstance(node.value, ast.Call):
                continue
            resolved = self._resolve_callee(node.value.func)
            cls = _return_class(resolved[0]) if resolved else None
            for target in node.targets:
                if not isinstance(target, ast.Name):
                    continue
                if target.id in self.var_types and self.var_types[target.id] is not cls:
                    self.var_types[target.id] = None  # rebound to something else: stop tracking
                else:
                    self.var_types[target.id] = cls

    def _check_call(self, cell: CodeCell, node: ast.Call) -> None:
        resolved = self._resolve_callee(node.func)
        if resolved is None:
            return
        callee, needs_self = resolved
        if any(isinstance(arg, ast.Starred) for arg in node.args) or any(
            kw.arg is None for kw in node.keywords
        ):
            return  # *args / **kwargs cannot be bound statically
        try:
            signature = inspect.signature(callee)
        except (TypeError, ValueError):
            return
        positional = [object()] * (len(node.args) + (1 if needs_self else 0))
        keywords = {kw.arg: object() for kw in node.keywords if kw.arg is not None}
        self.checked_calls += 1
        try:
            signature.bind(*positional, **keywords)
        except TypeError as exc:
            self.errors.append(
                f"cell {cell.index} line {node.lineno}: {call_name(node)}{signature} "
                f"does not accept this call: {exc}"
            )

    def _check_attribute_chain(self, cell: CodeCell, node: ast.Attribute) -> None:
        chain: list[str] = []
        target: ast.expr = node
        while isinstance(target, ast.Attribute):
            chain.append(target.attr)
            target = target.value
        if not isinstance(target, ast.Name):
            return
        cls = self.var_types.get(target.id)
        path = target.id
        for attr in reversed(chain):
            if cls is None or cls.__module__.split(".")[0] != "cirque_engine":
                return
            if not _has_attribute(cls, attr):
                self.errors.append(
                    f"cell {cell.index} line {node.lineno}: {path}.{attr} does not exist "
                    f"on {cls.__name__}"
                )
                return
            path = f"{path}.{attr}"
            cls = _attribute_class(cls, attr)


# --------------------------------------------------------------------------------------
# Executing cells offline: stand-ins for packages that only exist on the Colab image
# --------------------------------------------------------------------------------------


def exec_cell(cell: CodeCell, namespace: dict[str, Any]) -> None:
    exec(compile(cell.tree, f"<notebook cell {cell.index}>", "exec"), namespace)


def _as_utc(value: Any) -> datetime:
    parsed = datetime.fromisoformat(value) if isinstance(value, str) else value
    return parsed.replace(tzinfo=UTC) if parsed.tzinfo is None else parsed.astimezone(UTC)


class MiniSeries:
    """The slice of ``pandas.Series`` the notebooks use, backed by one numpy array."""

    __hash__ = None  # type: ignore[assignment]

    def __init__(self, values: Any) -> None:
        self.values = np.asarray(values)

    def __len__(self) -> int:
        return len(self.values)

    def __iter__(self) -> Iterator[Any]:
        return iter(self.values.tolist())

    def to_numpy(self, dtype: Any = None) -> np.ndarray:
        return self.values.copy() if dtype is None else self.values.astype(dtype)

    def isna(self) -> MiniSeries:
        return MiniSeries(np.array([v is None or v != v for v in self], dtype=bool))

    def any(self) -> bool:
        return bool(self.values.any())

    def sum(self) -> Any:
        return self.values.sum()

    def min(self) -> Any:
        return min(self)

    def max(self) -> Any:
        return max(self)

    def unique(self) -> np.ndarray:
        return np.array(list(dict.fromkeys(self)))

    def nunique(self) -> int:
        return len(set(self))

    def __le__(self, other: Any) -> MiniSeries:
        return MiniSeries(self.values <= other)

    def __lt__(self, other: Any) -> MiniSeries:
        return MiniSeries(self.values < other)

    def __ge__(self, other: Any) -> MiniSeries:
        return MiniSeries(self.values >= other)

    def __gt__(self, other: Any) -> MiniSeries:
        return MiniSeries(self.values > other)

    def __eq__(self, other: Any) -> MiniSeries:  # type: ignore[override]
        return MiniSeries(self.values == other)


class MiniFrame:
    """The slice of ``pandas.DataFrame`` the notebooks use: named, equal-length numpy columns.

    It mirrors pandas semantics for those calls only (row order kept by filters, stable
    multi-key sorts, KeyError on a missing column); it is not a general pandas replacement.
    """

    def __init__(self, data: Any = None) -> None:
        if data is None:
            data = {}
        if isinstance(data, list):
            keys = list(data[0]) if data else []
            data = {key: [row[key] for row in data] for key in keys}
        self._cols: dict[str, np.ndarray] = {key: np.asarray(val) for key, val in data.items()}
        self.index: list[Any] = []

    @classmethod
    def from_dict(cls, data: dict[str, dict[str, Any]], orient: str = "columns") -> MiniFrame:
        assert orient == "index"
        frame = cls(list(data.values()))
        frame.index = list(data)
        return frame

    @property
    def columns(self) -> np.ndarray:
        return np.array(list(self._cols), dtype=object)

    @property
    def empty(self) -> bool:
        return len(self) == 0

    @property
    def shape(self) -> tuple[int, int]:
        return len(self), len(self._cols)

    def __len__(self) -> int:
        return len(next(iter(self._cols.values()))) if self._cols else 0

    def __repr__(self) -> str:
        return f"MiniFrame(rows={len(self)}, columns={list(self._cols)})"

    def _take(self, selector: Any) -> MiniFrame:
        return MiniFrame({key: col[selector] for key, col in self._cols.items()})

    def __getitem__(self, key: Any) -> Any:
        if isinstance(key, str):
            return MiniSeries(self._cols[key])
        if isinstance(key, MiniSeries):
            return self._take(key.values.astype(bool))
        return MiniFrame({name: self._cols[name] for name in key})

    def __setitem__(self, key: str, value: Any) -> None:
        self._cols[key] = np.asarray(value.values if isinstance(value, MiniSeries) else value)

    def copy(self) -> MiniFrame:
        return MiniFrame({key: col.copy() for key, col in self._cols.items()})

    def head(self, n: int = 5) -> MiniFrame:
        return self._take(slice(0, n))

    def drop(self, columns: Sequence[str]) -> MiniFrame:
        return MiniFrame({key: col for key, col in self._cols.items() if key not in columns})

    def to_numpy(self, dtype: Any = None) -> np.ndarray:
        return np.column_stack([col.astype(dtype) for col in self._cols.values()])

    def itertuples(self, index: bool = True, name: str | None = "Pandas") -> Iterator[tuple]:
        assert index is False and name is None
        return zip(*(col.tolist() for col in self._cols.values()), strict=True)

    def sort_values(self, by: str | list[str], kind: str | None = None) -> MiniFrame:
        keys = [by] if isinstance(by, str) else list(by)
        columns = [self._cols[key].tolist() for key in keys]
        # Stable, like pandas for a multi-key sort or kind='stable': ties keep their input order.
        order = sorted(range(len(self)), key=lambda i: tuple(col[i] for col in columns))
        return self._take(np.array(order, dtype=int))

    def reset_index(self, drop: bool = False) -> MiniFrame:
        assert drop is True
        return self

    def duplicated(self, subset: Sequence[str]) -> MiniSeries:
        seen: set[tuple] = set()
        flags = []
        for row in zip(*(self._cols[key].tolist() for key in subset), strict=True):
            flags.append(row in seen)
            seen.add(row)
        return MiniSeries(np.array(flags, dtype=bool))


def write_fake_parquet(path: Path, rows: list[dict[str, Any]]) -> Path:
    """Write fixture rows where ``pd.read_parquet`` (stand-in) will read them back."""
    columns = list(rows[0]) if rows else []
    payload = {"columns": columns, "rows": [[row[c] for c in columns] for row in rows]}
    path.write_text(json.dumps(payload), encoding="utf-8")
    return path


def _read_fake_parquet(path: Any, columns: Sequence[str] | None = None) -> MiniFrame:
    payload = json.loads(Path(path).read_text(encoding="utf-8"))
    by_name = dict(zip(payload["columns"], zip(*payload["rows"], strict=True), strict=True))
    if not payload["rows"]:
        by_name = {name: () for name in payload["columns"]}
    return MiniFrame({name: list(by_name[name]) for name in (columns or payload["columns"])})


class FakeCatBoostRegressor:
    """Records what it was fitted on; predicts the training target's p10/p50/p90 for every row."""

    instances: list[FakeCatBoostRegressor] = []

    def __init__(self, **params: Any) -> None:
        self.params = params
        self.fit_X: np.ndarray | None = None
        self.fit_y: np.ndarray | None = None
        self.eval_set: tuple[np.ndarray, np.ndarray] | None = None
        FakeCatBoostRegressor.instances.append(self)

    def fit(self, X: Any, y: Any, eval_set: Any = None) -> FakeCatBoostRegressor:
        self.fit_X, self.fit_y = np.asarray(X), np.asarray(y)
        self.eval_set = (
            None if eval_set is None else (np.asarray(eval_set[0]), np.asarray(eval_set[1]))
        )
        return self

    def predict(self, X: Any) -> np.ndarray:
        assert self.fit_y is not None
        return np.tile(np.quantile(self.fit_y, [0.1, 0.5, 0.9]), (len(X), 1))


class _NeverInstantiated:
    """What a stand-in module returns for any class it does not model."""


def _unmodelled_attribute(name: str) -> type:
    # lightgbm/narwhals probe ``sys.modules`` for pandas/pyarrow and run isinstance checks
    # against classes such as ``pyarrow.Table``; answer those with a class nothing is an
    # instance of instead of an AttributeError.
    if name.startswith("_"):
        raise AttributeError(name)
    return _NeverInstantiated


def colab_stub_modules() -> dict[str, types.ModuleType]:
    """``sys.modules`` entries standing in for pandas, pyarrow.parquet and catboost."""
    FakeCatBoostRegressor.instances = []

    pandas = types.ModuleType("pandas")
    pandas.__getattr__ = _unmodelled_attribute  # type: ignore[method-assign]
    pandas.DataFrame = MiniFrame  # type: ignore[attr-defined]
    pandas.Series = MiniSeries  # type: ignore[attr-defined]
    pandas.Timestamp = lambda text, tz=None: _as_utc(text)  # type: ignore[attr-defined]
    pandas.Timedelta = timedelta  # type: ignore[attr-defined]
    pandas.to_datetime = lambda series, utc=False: MiniSeries(  # type: ignore[attr-defined]
        np.array([_as_utc(v) for v in series], dtype=object)
    )
    pandas.read_parquet = _read_fake_parquet  # type: ignore[attr-defined]

    class _ParquetFile:
        def __init__(self, path: Any) -> None:
            payload = json.loads(Path(path).read_text(encoding="utf-8"))
            self.schema_arrow = types.SimpleNamespace(names=list(payload["columns"]))
            self.metadata = types.SimpleNamespace(num_rows=len(payload["rows"]))

    parquet = types.ModuleType("pyarrow.parquet")
    parquet.ParquetFile = _ParquetFile  # type: ignore[attr-defined]
    pyarrow = types.ModuleType("pyarrow")
    pyarrow.__getattr__ = _unmodelled_attribute  # type: ignore[method-assign]
    pyarrow.parquet = parquet  # type: ignore[attr-defined]

    catboost = types.ModuleType("catboost")
    catboost.CatBoostRegressor = FakeCatBoostRegressor  # type: ignore[attr-defined]
    return {
        "pandas": pandas,
        "pyarrow": pyarrow,
        "pyarrow.parquet": parquet,
        "catboost": catboost,
    }
