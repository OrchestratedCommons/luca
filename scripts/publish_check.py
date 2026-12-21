#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
"""Check a tree that is about to be published.

Usage: python3 scripts/publish_check.py <tree>

The tree is walked as files on disk (not through git), because the tree itself is what a publish path ships.
Every hit prints as ``class: path[:line]``. The check then runs gitleaks over the same tree with the tree's
own .gitleaks.toml. Exit 0 means no hits and a clean gitleaks run; 1 means a hit or a gitleaks finding;
3 means the secret scan could not run (fail-closed).
"""
from __future__ import annotations

import csv
import fnmatch
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

try:
    import tomllib
except ModuleNotFoundError:  # Python older than 3.11
    import tomli as tomllib

HERE = Path(__file__).resolve().parent
PATTERN_FILE = HERE / "publish-content-patterns.toml"


def _load_patterns() -> dict:
    with PATTERN_FILE.open("rb") as handle:
        return tomllib.load(handle)


def _iter_files(root: Path):
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames.sort()
        filenames.sort()
        base = Path(dirpath)
        for name in filenames:
            yield base / name


def _csv_header_has_geometry(path: Path, columns: set[str]) -> bool:
    try:
        with path.open("r", encoding="utf-8-sig", newline="") as handle:
            header = next(csv.reader(handle), [])
    except (UnicodeDecodeError, OSError, csv.Error):
        return False
    names = {name.strip().lower() for name in header}
    return bool(names & columns)


def _is_geometry(path: Path, geometry: dict, columns: set[str]) -> bool:
    if path.suffix.lower() in geometry["extensions"]:
        return True
    if path.suffix.lower() == ".csv":
        return _csv_header_has_geometry(path, columns)
    return False


def _geometry_allowed(rel: str, geometry: dict, allowlist: set[str]) -> bool:
    if rel.startswith("tests/fixtures/") and "SYN" in Path(rel).name:
        return True
    return rel in allowlist


def scan_tree(root: Path, config: dict) -> list[str]:
    hits: list[str] = []
    geometry = config["geometry"]
    columns = {name.lower() for name in geometry["csv_columns"]}
    allowlist = set(geometry["geometry_allowlist"])
    for path in _iter_files(root):
        rel = path.relative_to(root).as_posix()
        for glob in config["run_records"]["globs"]:
            if fnmatch.fnmatchcase(rel, glob) or (
                "/" not in glob and fnmatch.fnmatchcase(path.name, glob)
            ):
                hits.append(f"run records: {rel}")
                break
        if _is_geometry(path, geometry, columns) and not _geometry_allowed(rel, geometry, allowlist):
            hits.append(f"geometry: {rel}")
        try:
            text = path.read_text(encoding="utf-8")
        except (UnicodeDecodeError, OSError):
            continue
        for number, line in enumerate(text.splitlines(), 1):
            for pattern in config["wording"]["patterns"]:
                if re.search(pattern, line):
                    hits.append(f"wording: {rel}:{number}")
            for pattern in config["codes"]["patterns"]:
                if re.search(pattern, line):
                    hits.append(f"codes: {rel}:{number}")
    return hits


def run_gitleaks(root: Path) -> int:
    executable = shutil.which("gitleaks")
    if executable is None:
        print("secrets: gitleaks not installed", file=sys.stderr)
        return 3
    config = root / ".gitleaks.toml"
    if not config.is_file():
        print(f"secrets: no .gitleaks.toml in {root}", file=sys.stderr)
        return 3
    try:
        result = subprocess.run(
            [executable, "dir", "--config", str(config), "--redact", "--no-banner", "--exit-code", "10", str(root)],
            capture_output=True,
            text=True,
        )
    except OSError as exc:
        print(f"secrets: gitleaks could not run: {exc}", file=sys.stderr)
        return 3
    if result.stdout:
        print(result.stdout, end="")
    if result.stderr:
        print(result.stderr, end="", file=sys.stderr)
    if result.returncode == 0:
        return 0
    if result.returncode == 10:
        print(f"secrets: {root}")
        return 1
    print(f"secrets: gitleaks failed to run (exit {result.returncode})", file=sys.stderr)
    return 3


def main(argv: list[str]) -> int:
    if len(argv) != 2:
        print("usage: publish_check.py <tree>", file=sys.stderr)
        return 2
    root = Path(argv[1])
    if not root.is_dir():
        print(f"not a directory: {root}", file=sys.stderr)
        return 2
    hits = scan_tree(root, _load_patterns())
    for hit in hits:
        print(hit)
    secret_status = run_gitleaks(root)
    if secret_status == 3:
        return 3
    if hits or secret_status != 0:
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
