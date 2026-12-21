# SPDX-License-Identifier: Apache-2.0
"""Fail-loud checks for SPDX headers and THIRD-PARTY-NOTICES coverage."""

from __future__ import annotations

import json
import pathlib
import re
import sys

try:  # py3.11+
    import tomllib  # type: ignore[attr-defined]
except ModuleNotFoundError:  # py3.10 fallback
    import tomli as tomllib  # type: ignore[no-redef]

_REPO_ROOT = pathlib.Path(__file__).resolve().parent.parent
_SPDX = "SPDX-License-Identifier: Apache-2.0"

_CLASS_DIRS = [
    "app",
    "tests",
    "scripts",
    "tools",
    "web/src",
    "web/scripts",
]
_CLASS_FILES = [
    "web/vite.config.ts",
    "web/vitest.config.ts",
]
_CLASS_EXTS = {".py", ".ts", ".tsx", ".mjs"}
_SKIP_DIRS = {
    ".git",
    ".venv",
    "__pycache__",
    ".pytest_cache",
    ".ruff_cache",
    "node_modules",
    "dist",
    "lucanalytics.egg-info",
}


def _normalize_python(name: str) -> str:
    """PEP 503 canonical name: lowercase + collapse runs of -_. to '-'"""
    return re.sub(r"[-_.]+", "-", name).strip().lower()


def _normalize_npm(name: str) -> str:
    return name.strip().lower()


def _python_dep_name(requirement: str) -> str:
    req = requirement.split("@", 1)[0]
    req = req.split(";", 1)[0]
    req = re.split(r"[<>=!~\[\(]", req, 1)[0]
    return _normalize_python(req)


def _in_skip_dir(path: pathlib.Path) -> bool:
    return any(part in _SKIP_DIRS for part in path.parts)


def _iter_first_party_source_files(repo_root: pathlib.Path) -> list[pathlib.Path]:
    files: list[pathlib.Path] = []

    for rel_dir in _CLASS_DIRS:
        base = repo_root / rel_dir
        if not base.exists():
            continue
        for path in base.rglob("*"):
            if not path.is_file() or path.suffix not in _CLASS_EXTS:
                continue
            if _in_skip_dir(path.relative_to(repo_root)):
                continue
            files.append(path)

    for rel_file in _CLASS_FILES:
        path = repo_root / rel_file
        if path.exists() and path.suffix in _CLASS_EXTS:
            files.append(path)

    # De-dupe + stable order
    return sorted(set(files), key=lambda p: p.as_posix())


def check_headers(repo_root: pathlib.Path | None = None) -> list[str]:
    root = repo_root or _REPO_ROOT
    offenders: list[str] = []

    for path in _iter_first_party_source_files(root):
        text = path.read_text(encoding="utf-8")
        head = "\n".join(text.splitlines()[:6])
        if _SPDX not in head:
            offenders.append(path.relative_to(root).as_posix())

    return offenders


def _runtime_python_dep_names(pyproject_path: pathlib.Path) -> set[str]:
    data = tomllib.loads(pyproject_path.read_text(encoding="utf-8"))
    deps = data.get("project", {}).get("dependencies", [])
    return {_python_dep_name(dep) for dep in deps}


def _runtime_web_dep_names(package_json_path: pathlib.Path) -> set[str]:
    data = json.loads(package_json_path.read_text(encoding="utf-8"))
    deps = data.get("dependencies", {})
    names = {_normalize_npm(name) for name in deps.keys()}
    return names


def _parse_notices_package_names(notices_path: pathlib.Path) -> set[str]:
    names: set[str] = set()

    for raw_line in notices_path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line.startswith("|"):
            continue

        cells = [cell.strip() for cell in line.strip("|").split("|")]
        if len(cells) < 2:
            continue

        if set(cells[0]) <= {"-", ":", " "}:
            continue

        candidate = cells[0]
        if re.fullmatch(r"[0-9+]+", candidate) and len(cells) >= 2:
            candidate = cells[1]

        candidate = candidate.replace("`", "").replace("**", "").strip()
        if not candidate or candidate.lower() == "package":
            continue

        names.add(candidate)

    return names


def check_notices_cover_runtime_deps(
    repo_root: pathlib.Path | None = None,
    pyproject_path: pathlib.Path | None = None,
    package_json_path: pathlib.Path | None = None,
    notices_path: pathlib.Path | None = None,
) -> list[str]:
    root = repo_root or _REPO_ROOT
    pyproject_path = pyproject_path or (root / "pyproject.toml")
    package_json_path = package_json_path or (root / "web" / "package.json")
    notices_path = notices_path or (root / "THIRD-PARTY-NOTICES.md")

    expected_python = _runtime_python_dep_names(pyproject_path)
    expected_web = _runtime_web_dep_names(package_json_path)

    noticed_raw = _parse_notices_package_names(notices_path)
    noticed_python = {_normalize_python(name) for name in noticed_raw}
    noticed_web = {_normalize_npm(name) for name in noticed_raw}

    missing_python = sorted(name for name in expected_python if name not in noticed_python)
    missing_web = sorted(name for name in expected_web if name not in noticed_web)

    return missing_python + missing_web


def main(repo_root: pathlib.Path | None = None) -> int:
    root = repo_root or _REPO_ROOT

    missing_headers = check_headers(root)
    missing_notices = check_notices_cover_runtime_deps(root)

    if missing_headers or missing_notices:
        print("FAIL: OSS notices checks found offenders")
        if missing_headers:
            print("- Missing SPDX header:")
            for path in missing_headers:
                print(f"    - {path}")
        if missing_notices:
            print("- Runtime deps missing from THIRD-PARTY-NOTICES.md:")
            for dep in missing_notices:
                print(f"    - {dep}")
        return 1

    total_source = len(_iter_first_party_source_files(root))
    total_runtime_deps = len(_runtime_python_dep_names(root / "pyproject.toml")) + len(
        _runtime_web_dep_names(root / "web" / "package.json")
    )
    print(
        "OK: OSS notices checks passed "
        f"({total_source} source files with SPDX headers; {total_runtime_deps} runtime deps noticed)"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
