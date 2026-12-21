# SPDX-License-Identifier: Apache-2.0
"""No tracked file carries a trace of how the code was built.

A published tree holds the product and its user guide, not background on the work that made it: no work-item id, no
citation of an internal design document, no process role word, no path under a real account's home folder, and no
tracked `.specs/` folder. The patterns are built from pieces, so this file does not match itself.

Why a new file and not an extension of an existing scan: the neighbouring scans each guard one named token over a
fixed list of folders (test_no_hippocratic_refs.py, test_neutral_language.py); this one scans every tracked text file
with a skip list, which would change what those tests mean.

Skipped on purpose: the user guide, the changelog, third-party text, and the two files that state who wrote the files.
Acceptance tags of the form AC-<n> stay legal.
"""
from __future__ import annotations

import re
import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]

_ID_PREFIXES = ("T1" + "B", "U2" + "B")
_ROLE_WORD = "Strat" + "egist"
_ACCOUNT = "agent" + "dev"
PATTERNS = {
    "work-item id": re.compile(r"\b(?:%s)-[A-Z0-9]" % "|".join(_ID_PREFIXES)),
    "build-brief label": re.compile(r"\bBRI" + r"EF\b|OPERATOR-DEC" + r"ISION\b|\bBUG [0-9]\b"),
    "internal document citation": re.compile(r"\bspecs/[A-Za-z0-9_-]+\.md"),
    "process role word": re.compile(r"\b" + _ROLE_WORD + r"\b"),
    "real account path": re.compile(r"/home/" + _ACCOUNT + r"\b|C:\\Users\\(?!Public\b)[A-Za-z]"),
}
SKIP_PREFIXES = ("docs/user-guide/", "third_party/")
SKIP_FILES = {"CHANGELOG.md", "PROVENANCE.md", "NOTICE"}


def _skipped(rel: str) -> bool:
    return rel in SKIP_FILES or rel.startswith(SKIP_PREFIXES)


def scan(files: dict[str, str]) -> list[str]:
    """`kind: path:line` for every trace in `files` (path -> text), and for every path under `.specs/`."""
    hits = [f"tracked build record: {rel}" for rel in files if rel.startswith(".specs/")]
    for rel, text in sorted(files.items()):
        if _skipped(rel):
            continue
        for n, line in enumerate(text.splitlines(), 1):
            hits += [f"{kind}: {rel}:{n}" for kind, rx in PATTERNS.items() if rx.search(line)]
    return hits


def _tracked_texts() -> dict[str, str]:
    if shutil.which("git") is None or not (ROOT / ".git").exists():
        pytest.skip("not a git checkout: the file set is git's")
    out = subprocess.run(["git", "-C", str(ROOT), "ls-files", "-z"], capture_output=True, check=True).stdout.decode()
    texts: dict[str, str] = {}
    for rel in filter(None, out.split("\0")):
        try:
            texts[rel] = (ROOT / rel).read_text(encoding="utf-8")
        except (UnicodeDecodeError, OSError):
            continue
    return texts


def test_tracked_tree_carries_no_build_traces() -> None:
    hits = scan(_tracked_texts())
    assert hits == [], f"{len(hits)} trace(s):\n" + "\n".join(hits[:50])


def test_scan_fires_on_each_kind_and_spares_legal_text() -> None:
    planted = {
        "a.py": "# " + _ID_PREFIXES[0] + "-XYZ1: x\n# " + _ID_PREFIXES[1] + "-9 y\n",
        "b.py": "# BRI" + "EF here\n# BU" + "G 3 here\n",
        "c.py": "# see spe" + "cs/DESIGN.md\n",
        "d.py": "# the " + _ROLE_WORD + " said\n",
        "e.py": "# /home/" + _ACCOUNT + "/x\n",
        ".specs/f/DONE.md": "x\n",
    }
    kinds = {h.split(":")[0] for h in scan(planted)}
    assert kinds == set(PATTERNS) | {"tracked build record"}
    legal = {
        "docs/user-guide/g.md": "T1" + "B-X1 " + _ROLE_WORD,
        "CHANGELOG.md": _ROLE_WORD,
        "g.py": "# AC-3 covers POST-2020 and /home/u/data\n",
    }
    assert scan(legal) == []
