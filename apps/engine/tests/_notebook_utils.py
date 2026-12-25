"""Static helpers for checking the Colab notebooks without nbformat/nbconvert or a kernel."""

from __future__ import annotations

import ast
import importlib
import inspect
import json
import typing
from dataclasses import dataclass
from pathlib import Path
from typing import Any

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
