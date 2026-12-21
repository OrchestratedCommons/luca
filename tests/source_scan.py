# SPDX-License-Identifier: Apache-2.0
"""Source-text census helpers for tests that assert which modules reference a name.

They walk the tree (no git needed). A module split into siblings (`settings.py` -> `settings_sources.py`, ...)
counts as its parent: `owner()` maps `app/x/name_part.py` to `app/x/name.py` when the parent is in the set."""
from __future__ import annotations

import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def python_files(subdir: str = "app") -> list[str]:
    return sorted(p.relative_to(ROOT).as_posix() for p in (ROOT / subdir).rglob("*.py") if "__pycache__" not in p.parts)


def files_matching(pattern: str, subdir: str = "app", flags: int = 0) -> set[str]:
    rx = re.compile(pattern, flags)
    return {rel for rel in python_files(subdir) if rx.search((ROOT / rel).read_text(encoding="utf-8"))}


def read_py_module(rel: str) -> str:
    """The source text of a Python module together with its split siblings (`settings.py` plus
    `settings_sources.py`, `settings_map.py`, ...), parent first. Mirrors web/src/test/pyModule.ts."""
    path = ROOT / rel
    stem = path.stem
    siblings = sorted(
        p for p in path.parent.glob(f"{stem}_*.py")
        if p.name.endswith(".py") and p != path
    )
    texts = [path.read_text(encoding="utf-8")]
    for sibling in siblings:
        texts.append(sibling.read_text(encoding="utf-8"))
    return "\n".join(texts)


def owner(rel: str, parents: set[str]) -> str:
    """The parent module of a split sibling, or `rel` itself."""
    if rel in parents:
        return rel
    folder, _, name = rel.rpartition("/")
    for parent in parents:
        p_folder, _, p_name = parent.rpartition("/")
        if p_folder == folder and name.startswith(p_name[:-3] + "_"):
            return parent
    return rel


SKIP_DIRS = {"node_modules", "dist", "__pycache__", ".pytest_cache", ".vitest-attachments"}


def grep_tree(pattern: str, paths: list[str], flags: int = 0) -> list[str]:
    """`path:line: text` for every line matching `pattern` under `paths` (files or folders), like `git grep -n`."""
    rx = re.compile(pattern, flags)
    hits: list[str] = []
    for rel in paths:
        start = ROOT / rel
        files = [start] if start.is_file() else sorted(
            p for p in start.rglob("*") if p.is_file() and not SKIP_DIRS.intersection(p.relative_to(ROOT).parts)
        )
        for path in files:
            try:
                text = path.read_text(encoding="utf-8")
            except (UnicodeDecodeError, OSError):
                continue
            for no, line in enumerate(text.splitlines(), 1):
                if rx.search(line):
                    hits.append(f"{path.relative_to(ROOT).as_posix()}:{no}: {line.strip()}")
    return hits
