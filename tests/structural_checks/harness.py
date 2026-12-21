# SPDX-License-Identifier: Apache-2.0
"""Structural-check harness: reusable source-level checks that report file:line violations.

Design:
- one harness, many consumer configurations
- each check returns file:line addressed violations
- caller gets a single non-zero/exception boundary via StructuralCheckFailure
"""

from __future__ import annotations

import ast
import importlib.util
import inspect
import json
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Callable, Iterable, Protocol

import yaml

from tests.importgraph import forbidden_hits, modules_after_import


@dataclass(frozen=True)
class Violation:
    check_id: str
    file: str
    line: int
    message: str

    def format(self) -> str:
        return f"{self.file}:{self.line}: [{self.check_id}] {self.message}"


class StructuralCheckFailure(AssertionError):
    def __init__(self, violations: list[Violation]):
        self.violations = sorted(violations, key=lambda v: (v.file, v.line, v.check_id, v.message))
        super().__init__("\n".join(v.format() for v in self.violations))


class StructuralCheck(Protocol):
    check_id: str

    def run(self) -> list[Violation]: ...


def run_structural_checks(checks: Iterable[StructuralCheck]) -> None:
    violations: list[Violation] = []
    for check in checks:
        violations.extend(check.run())
    if violations:
        raise StructuralCheckFailure(violations)


@dataclass(frozen=True)
class DelegationCheck:
    """A module must call a delegating helper and avoid direct forbidden network calls."""

    check_id: str
    file: str
    helper_call_names: tuple[str, ...]
    forbidden_call_names: tuple[str, ...]
    must_call_helper: bool = True

    def run(self) -> list[Violation]:
        src_path = Path(self.file)
        tree = ast.parse(src_path.read_text(encoding="utf-8"), filename=str(src_path))
        helper_hits = 0
        violations: list[Violation] = []
        for node in ast.walk(tree):
            if not isinstance(node, ast.Call):
                continue
            call_name = _call_name(node.func)
            if not call_name:
                continue
            if call_name in self.helper_call_names:
                helper_hits += 1
            if call_name in self.forbidden_call_names:
                violations.append(
                    Violation(
                        check_id=self.check_id,
                        file=str(src_path),
                        line=node.lineno,
                        message=f"direct call to {call_name!r} is forbidden; delegate via one of {self.helper_call_names}",
                    )
                )
        if self.must_call_helper and helper_hits == 0:
            violations.append(
                Violation(
                    check_id=self.check_id,
                    file=str(src_path),
                    line=1,
                    message=f"no helper call found; expected one of {self.helper_call_names}",
                )
            )
        return violations


@dataclass(frozen=True)
class SingleRealizationCheck:
    """Exactly one construction site must realize a target request string.

    Instrument: AST expression evaluation + local import graph (for imported constants).
    """

    check_id: str
    entry_file: str
    target_call_names: tuple[str, ...]
    target_value: str
    expected_count: int = 1
    arg_index: int = 0
    project_root: str | None = None

    def run(self) -> list[Violation]:
        entry_path = Path(self.entry_file).resolve()
        root = Path(self.project_root).resolve() if self.project_root else _discover_project_root(entry_path)
        index = _PythonModuleIndex(project_root=root)
        related_files = sorted(index.collect_related_files(entry_path))

        hits: list[tuple[Path, int, str]] = []
        for mod_path in related_files:
            tree = index.parse_tree(mod_path)
            for node in ast.walk(tree):
                if not isinstance(node, ast.Call):
                    continue
                call_name = _call_name(node.func)
                if call_name not in self.target_call_names:
                    continue
                if len(node.args) <= self.arg_index:
                    continue
                arg = node.args[self.arg_index]
                value = index.eval_str_expr(mod_path, arg)
                if value == self.target_value:
                    hits.append((mod_path, node.lineno, call_name))

        if len(hits) == self.expected_count:
            return []

        violations: list[Violation] = []
        if not hits:
            violations.append(
                Violation(
                    check_id=self.check_id,
                    file=str(entry_path),
                    line=1,
                    message=(
                        f"expected {self.expected_count} realization(s) of {self.target_value!r}, found 0"
                    ),
                )
            )
            return violations

        for mod_path, lineno, call_name in hits:
            violations.append(
                Violation(
                    check_id=self.check_id,
                    file=str(mod_path),
                    line=lineno,
                    message=(
                        f"realization via {call_name} contributes to {len(hits)} total"
                        f" (expected {self.expected_count})"
                    ),
                )
            )
        return violations


@dataclass(frozen=True)
class OpenAPIRequiredParameterCheck:
    """A query parameter must be REQUIRED in the schema."""

    check_id: str
    openapi_path: str
    api_path: str
    method: str
    parameter_name: str
    parameter_in: str = "query"

    def run(self) -> list[Violation]:
        spec_path = Path(self.openapi_path)
        doc = _read_structured_doc(spec_path)
        method_obj = (((doc.get("paths") or {}).get(self.api_path) or {}).get(self.method.lower()) or {})
        path_obj = ((doc.get("paths") or {}).get(self.api_path) or {})

        params = list(path_obj.get("parameters") or []) + list(method_obj.get("parameters") or [])
        resolved_params = [_resolve_ref_if_needed(doc, p) for p in params]

        target = next(
            (
                p
                for p in resolved_params
                if isinstance(p, dict)
                and p.get("name") == self.parameter_name
                and p.get("in") == self.parameter_in
            ),
            None,
        )

        if target is None:
            return [
                Violation(
                    check_id=self.check_id,
                    file=str(spec_path),
                    line=_line_of_literal(spec_path, self.parameter_name),
                    message=(
                        f"parameter {self.parameter_name!r} ({self.parameter_in}) not declared at"
                        f" {self.method.upper()} {self.api_path}"
                    ),
                )
            ]

        if target.get("required") is True:
            return []

        return [
            Violation(
                check_id=self.check_id,
                file=str(spec_path),
                line=_line_of_literal(spec_path, self.parameter_name),
                message=(
                    f"parameter {self.parameter_name!r} must set required: true"
                    f" (found {target.get('required')!r})"
                ),
            )
        ]


@dataclass(frozen=True)
class ByteContentOfTestFilesCheck:
    """Added test files must not vendor opaque bytes/base64 payloads."""

    check_id: str
    files: tuple[str, ...]
    max_file_bytes: int = 20_000
    min_base64_payload_chars: int = 120
    min_bytes_literal_chars: int = 80

    def run(self) -> list[Violation]:
        violations: list[Violation] = []
        base64_re = re.compile(rf"['\"][A-Za-z0-9+/]{{{self.min_base64_payload_chars},}}={{0,2}}['\"]")
        bytes_re = re.compile(rf"b['\"](?:\\.|[^'\"\\]){{{self.min_bytes_literal_chars},}}['\"]")

        for file_name in self.files:
            path = Path(file_name)
            data = path.read_bytes()
            if len(data) > self.max_file_bytes:
                violations.append(
                    Violation(
                        check_id=self.check_id,
                        file=str(path),
                        line=1,
                        message=f"file size {len(data)} exceeds max_file_bytes={self.max_file_bytes}",
                    )
                )

            ctrl_line = _first_control_char_line(data)
            if ctrl_line is not None:
                violations.append(
                    Violation(
                        check_id=self.check_id,
                        file=str(path),
                        line=ctrl_line,
                        message="non-text control byte detected",
                    )
                )

            text = data.decode("utf-8", errors="replace")
            for m in base64_re.finditer(text):
                violations.append(
                    Violation(
                        check_id=self.check_id,
                        file=str(path),
                        line=_line_for_offset(text, m.start()),
                        message="embedded base64-like payload detected",
                    )
                )
            for m in bytes_re.finditer(text):
                violations.append(
                    Violation(
                        check_id=self.check_id,
                        file=str(path),
                        line=_line_for_offset(text, m.start()),
                        message="large Python bytes literal detected",
                    )
                )
        return violations


@dataclass(frozen=True)
class WitnessProvenanceCheck:
    """A witness object must come from its owner/registry by object identity."""

    check_id: str
    witness_factory: Callable[[], object]
    registry_factory: Callable[[], Iterable[object]] | None = None
    owner_module: str | None = None
    witness_label: str = "witness"

    def run(self) -> list[Violation]:
        witness = self.witness_factory()
        file, line = _source_location_for_object(witness)
        violations: list[Violation] = []

        if self.registry_factory is not None:
            registry = list(self.registry_factory())
            if not any(item is witness for item in registry):
                violations.append(
                    Violation(
                        check_id=self.check_id,
                        file=file,
                        line=line,
                        message=f"{self.witness_label} is not identity-equal to any registry object",
                    )
                )

        if self.owner_module is not None:
            actual = _owner_module_name(witness)
            if actual != self.owner_module:
                violations.append(
                    Violation(
                        check_id=self.check_id,
                        file=file,
                        line=line,
                        message=(
                            f"{self.witness_label} owner module mismatch: expected"
                            f" {self.owner_module!r}, got {actual!r}"
                        ),
                    )
                )

        return violations


@dataclass(frozen=True)
class ImportBoundaryCheck:
    """A module's import closure must not cross forbidden import prefixes."""

    check_id: str
    module_under_test: str
    forbidden_prefixes: tuple[str, ...]

    def run(self) -> list[Violation]:
        observed = modules_after_import(self.module_under_test)
        hits = forbidden_hits(observed, list(self.forbidden_prefixes))
        if not hits:
            return []

        violations: list[Violation] = []
        src_path = _module_source_path(self.module_under_test)
        static_offenders = _static_forbidden_import_sites(src_path, self.forbidden_prefixes) if src_path else []

        covered: set[str] = set()
        for mod_name, line in static_offenders:
            covered.add(mod_name)
            violations.append(
                Violation(
                    check_id=self.check_id,
                    file=str(src_path),
                    line=line,
                    message=f"imports forbidden module prefix {mod_name!r}",
                )
            )

        for hit in hits:
            if any(hit == c or hit.startswith(c + ".") for c in covered):
                continue
            violations.append(
                Violation(
                    check_id=self.check_id,
                    file=str(src_path) if src_path else self.module_under_test,
                    line=1,
                    message=f"runtime import graph reaches forbidden module {hit!r}",
                )
            )

        return violations




def _call_name(node: ast.AST) -> str | None:
    if isinstance(node, ast.Name):
        return node.id
    if isinstance(node, ast.Attribute):
        base = _call_name(node.value)
        return f"{base}.{node.attr}" if base else node.attr
    return None


def _read_structured_doc(path: Path) -> dict:
    raw = path.read_text(encoding="utf-8")
    if path.suffix.lower() == ".json":
        return json.loads(raw)
    doc = yaml.safe_load(raw)
    if not isinstance(doc, dict):
        raise ValueError(f"expected mapping in {path}")
    return doc


def _resolve_ref_if_needed(doc: dict, node: object) -> object:
    if not isinstance(node, dict):
        return node
    ref = node.get("$ref")
    if not ref:
        return node
    if not isinstance(ref, str) or not ref.startswith("#/"):
        return node
    cur: object = doc
    for part in ref[2:].split("/"):
        if not isinstance(cur, dict) or part not in cur:
            return node
        cur = cur[part]
    return cur


def _line_of_literal(path: Path, literal: str) -> int:
    for i, line in enumerate(path.read_text(encoding="utf-8").splitlines(), start=1):
        if literal in line:
            return i
    return 1


def _first_control_char_line(data: bytes) -> int | None:
    for idx, byte in enumerate(data):
        if byte in (9, 10, 13):
            continue
        if byte < 32 or byte == 127:
            return data[:idx].count(b"\n") + 1
    return None


def _line_for_offset(text: str, offset: int) -> int:
    return text.count("\n", 0, offset) + 1


def _owner_module_name(obj: object) -> str | None:
    if inspect.ismodule(obj):
        return getattr(obj, "__name__", None)
    if inspect.isfunction(obj) or inspect.isclass(obj):
        return getattr(obj, "__module__", None)
    cls = obj.__class__
    return getattr(cls, "__module__", None)


def _source_location_for_object(obj: object) -> tuple[str, int]:
    target = obj
    if not (inspect.isfunction(obj) or inspect.isclass(obj) or inspect.ismodule(obj)):
        target = obj.__class__
    try:
        src = inspect.getsourcefile(target) or inspect.getfile(target)
    except Exception:  # pragma: no cover - fallback path
        return "<unknown>", 1
    try:
        _, line = inspect.getsourcelines(target)
    except Exception:  # pragma: no cover - fallback path
        line = 1
    return str(Path(src)), int(line)


def _module_source_path(module_name: str) -> Path | None:
    spec = importlib.util.find_spec(module_name)
    if spec is None or spec.origin in (None, "built-in"):
        return None
    return Path(spec.origin)


def _discover_project_root(entry_path: Path) -> Path:
    for parent in [entry_path.parent, *entry_path.parents]:
        if (parent / ".git").exists():
            return parent.resolve()
    return entry_path.parent.resolve()


def _static_forbidden_import_sites(path: Path | None, forbidden_prefixes: tuple[str, ...]) -> list[tuple[str, int]]:
    if path is None or not path.exists() or path.suffix != ".py":
        return []
    tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
    out: list[tuple[str, int]] = []

    def _matches(name: str) -> bool:
        return any(name == p or name.startswith(p + ".") for p in forbidden_prefixes)

    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                if _matches(alias.name):
                    out.append((alias.name, node.lineno))
        elif isinstance(node, ast.ImportFrom) and node.module:
            if _matches(node.module):
                out.append((node.module, node.lineno))
    return out












@dataclass(frozen=True)
class _ModuleRef:
    path: Path


class _PythonModuleIndex:
    def __init__(self, project_root: Path):
        self.project_root = project_root.resolve()
        self._tree_cache: dict[Path, ast.Module] = {}
        self._const_assignments: dict[Path, dict[str, ast.AST]] = {}
        self._imported_symbols: dict[Path, dict[str, tuple[str, Path, str | None]]] = {}

    def parse_tree(self, path: Path) -> ast.Module:
        path = path.resolve()
        cached = self._tree_cache.get(path)
        if cached is not None:
            return cached
        tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
        self._tree_cache[path] = tree
        self._index_module(path, tree)
        return tree

    def collect_related_files(self, entry_file: Path) -> set[Path]:
        queue = [entry_file.resolve()]
        seen: set[Path] = set()
        while queue:
            cur = queue.pop(0)
            if cur in seen:
                continue
            seen.add(cur)
            tree = self.parse_tree(cur)
            for nxt, _line in self._iter_imported_local_files(cur, tree):
                if nxt not in seen:
                    queue.append(nxt)
        return seen

    def eval_str_expr(self, file_path: Path, expr: ast.AST) -> str | None:
        return self._eval_str(file_path.resolve(), expr, stack=[])

    def _index_module(self, path: Path, tree: ast.Module) -> None:
        consts: dict[str, ast.AST] = {}
        imports: dict[str, tuple[str, Path, str | None]] = {}

        for node in tree.body:
            if isinstance(node, ast.Assign) and len(node.targets) == 1 and isinstance(node.targets[0], ast.Name):
                consts[node.targets[0].id] = node.value
                continue
            if isinstance(node, ast.AnnAssign) and isinstance(node.target, ast.Name) and node.value is not None:
                consts[node.target.id] = node.value
                continue
            if isinstance(node, ast.Import):
                for alias in node.names:
                    local = alias.asname or alias.name.split(".")[-1]
                    mod_file = self._module_to_file(path, alias.name)
                    if mod_file:
                        imports[local] = ("module", mod_file, None)
                continue
            if isinstance(node, ast.ImportFrom):
                base_mod_file = self._module_to_file(path, node.module, level=node.level)
                if not base_mod_file:
                    continue
                for alias in node.names:
                    if alias.name == "*":
                        continue
                    local = alias.asname or alias.name
                    aliased_mod = self._package_alias_to_submodule_file(base_mod_file, alias.name)
                    if aliased_mod:
                        imports[local] = ("module", aliased_mod, None)
                        continue
                    imports[local] = ("symbol", base_mod_file, alias.name)

        self._const_assignments[path] = consts
        self._imported_symbols[path] = imports

    def _module_to_file(self, current_file: Path, module: str | None, level: int = 0) -> Path | None:
        module_parts = (module.split(".") if module else [])

        search_roots: list[Path] = []
        if level > 0:
            base = current_file.parent
            for _ in range(level - 1):
                base = base.parent
            search_roots.append(base)
        else:
            # Absolute imports resolve against package/project root first (repo dialect),
            # then same-directory fallback for local scratch modules.
            search_roots.extend([self.project_root, current_file.parent])

        seen_roots: set[Path] = set()
        for root in search_roots:
            root = root.resolve()
            if root in seen_roots:
                continue
            seen_roots.add(root)
            mod_path = root.joinpath(*module_parts)
            candidates = [mod_path.with_suffix(".py"), mod_path / "__init__.py"]
            for cand in candidates:
                if cand.exists() and cand.is_file() and self._is_under_project_root(cand):
                    return cand.resolve()
        return None

    def _is_under_project_root(self, path: Path) -> bool:
        try:
            path.resolve().relative_to(self.project_root)
            return True
        except ValueError:
            return False

    def _package_alias_to_submodule_file(self, package_file: Path, alias_name: str) -> Path | None:
        if package_file.name != "__init__.py":
            return None
        submodule_path = package_file.parent.joinpath(*alias_name.split("."))
        candidates = [submodule_path.with_suffix(".py"), submodule_path / "__init__.py"]
        for cand in candidates:
            if cand.exists() and cand.is_file() and self._is_under_project_root(cand):
                return cand.resolve()
        return None

    def _iter_imported_local_files(self, current_file: Path, tree: ast.Module) -> list[tuple[Path, int]]:
        """Every locally resolved import site, with the line it sits on.

        `ast.walk` reaches module level, function bodies and `if TYPE_CHECKING:` alike. A
        `from pkg import name` contributes the package file and, when `name` is a submodule,
        that submodule too, because importing a submodule runs the package's `__init__`.
        """
        files: list[tuple[Path, int]] = []
        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                for alias in node.names:
                    mod_file = self._module_to_file(current_file, alias.name)
                    if mod_file:
                        files.append((mod_file, node.lineno))
                    # `import pkg.sub` runs `pkg/__init__` too, the same edge rule that
                    # `from pkg import name` applies to its package file.
                    if "." in alias.name:
                        package_file = self._module_to_file(current_file, alias.name.rsplit(".", 1)[0])
                        if package_file and package_file != mod_file:
                            files.append((package_file, node.lineno))
            elif isinstance(node, ast.ImportFrom):
                base_mod = self._module_to_file(current_file, node.module, node.level)
                if not base_mod:
                    continue
                files.append((base_mod, node.lineno))
                for alias in node.names:
                    if alias.name == "*":
                        continue
                    submodule = self._package_alias_to_submodule_file(base_mod, alias.name)
                    if submodule:
                        files.append((submodule, node.lineno))
        return files

    def _eval_str(self, file_path: Path, node: ast.AST, stack: list[tuple[Path, str]]) -> str | _ModuleRef | None:
        if isinstance(node, ast.Constant) and isinstance(node.value, str):
            return node.value
        if isinstance(node, ast.BinOp) and isinstance(node.op, ast.Add):
            left = self._eval_str(file_path, node.left, stack)
            right = self._eval_str(file_path, node.right, stack)
            if isinstance(left, str) and isinstance(right, str):
                return left + right
            return None
        if isinstance(node, ast.JoinedStr):
            parts: list[str] = []
            for item in node.values:
                if isinstance(item, ast.Constant) and isinstance(item.value, str):
                    parts.append(item.value)
                    continue
                if isinstance(item, ast.FormattedValue):
                    val = self._eval_str(file_path, item.value, stack)
                    if isinstance(val, str):
                        parts.append(val)
                        continue
                return None
            return "".join(parts)
        if isinstance(node, ast.Name):
            return self._resolve_name(file_path, node.id, stack)
        if isinstance(node, ast.Attribute):
            base = self._eval_str(file_path, node.value, stack)
            if isinstance(base, _ModuleRef):
                return self._resolve_name(base.path, node.attr, stack)
            return None
        return None

    def _resolve_name(self, file_path: Path, name: str, stack: list[tuple[Path, str]]) -> str | _ModuleRef | None:
        tree = self.parse_tree(file_path)
        _ = tree  # ensures indices exist

        key = (file_path, name)
        if key in stack:
            return None

        imports = self._imported_symbols.get(file_path, {})
        if name in imports:
            kind, target_file, target_name = imports[name]
            if kind == "module":
                return _ModuleRef(target_file)
            if target_name is None:
                return None
            return self._resolve_name(target_file, target_name, stack + [key])

        expr = self._const_assignments.get(file_path, {}).get(name)
        if expr is None:
            return None
        return self._eval_str(file_path, expr, stack + [key])
