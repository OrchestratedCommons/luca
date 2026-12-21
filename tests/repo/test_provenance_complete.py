# SPDX-License-Identifier: Apache-2.0
"""PROVENANCE.md classifies every file of the repository exactly once.

A row names one file (`path`), every file directly in a folder (`folder/*`), or every file under a folder
(`folder/**`). A folder row states its file count ("N files; ...") and the count must hold, so a file added to a
collapsed folder without a matching class is caught. The "Class counts" line must equal the classified files.
The file set is what git would commit: tracked plus untracked-not-ignored files that exist.
"""
from __future__ import annotations

import collections
import re
import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
ROW = re.compile(r"^\| `([^`]+)` \| ([A-Z-]+) \| (.*) \|$", re.M)
COUNT = re.compile(r"^(\d+) files?;")


def _repo_files() -> list[str]:
    if shutil.which("git") is None or not (ROOT / ".git").exists():
        pytest.skip("not a git checkout: the file set is git's")
    out = subprocess.run(
        ["git", "-C", str(ROOT), "ls-files", "--cached", "--others", "--exclude-standard", "-z"],
        capture_output=True, check=True,
    ).stdout.decode()
    return sorted(f for f in out.split("\0") if f and (ROOT / f).is_file())


def _matches(pattern: str, path: str) -> bool:
    if pattern.endswith("/**"):
        return path.startswith(pattern[:-2])
    if pattern.endswith("/*"):
        folder = pattern[:-1]
        return path.startswith(folder) and "/" not in path[len(folder):]
    return path == pattern


def classify(text: str, files: list[str]) -> tuple[dict[str, str], list[str]]:
    """Map each file to its class; return the map and every problem found."""
    problems: list[str] = []
    rows = ROW.findall(text)
    owner: dict[str, str] = {}
    for pattern, cls, note in rows:
        hits = [f for f in files if _matches(pattern, f)]
        if not hits:
            problems.append(f"row matches no file: {pattern}")
        if "*" in pattern:
            stated = COUNT.match(note)
            if stated is None:
                problems.append(f"folder row states no file count: {pattern}")
            elif int(stated.group(1)) != len(hits):
                problems.append(f"{pattern}: states {stated.group(1)} files, matches {len(hits)}")
        for f in hits:
            if f in owner:
                problems.append(f"{f}: classified twice ({owner[f]} and {pattern})")
            owner[f] = pattern
    classes = {pattern: cls for pattern, cls, _ in rows}
    result = {f: classes[owner[f]] for f in owner}
    problems += [f"not classified: {f}" for f in files if f not in result]
    return result, problems


def test_every_file_is_classified_exactly_once():
    text = (ROOT / "PROVENANCE.md").read_text(encoding="utf-8")
    files = _repo_files()
    result, problems = classify(text, files)
    assert problems == []
    counts = collections.Counter(result.values())
    stated = re.search(r"^Class counts: (.*); (\d+) files\.$", text, re.M)
    assert stated, "PROVENANCE.md has no 'Class counts: ...; N files.' line"
    assert int(stated.group(2)) == len(files)
    assert dict(re.findall(r"([A-Z-]+) (\d+)", stated.group(1))) == {k: str(v) for k, v in counts.items()}


def test_unclassified_and_miscounted_files_are_caught_negative_control():
    text = "| `a.py` | NEW | x |\n| `d/*` | NEW | 2 files; x |\n| `e/**` | NEW | 1 file; x |\n"
    files = ["a.py", "d/1.py", "d/2.py", "d/sub/3.py", "e/4.py", "e/f/5.py", "z.py"]
    _, problems = classify(text, files)
    assert "not classified: d/sub/3.py" in problems
    assert "not classified: z.py" in problems
    assert "e/**: states 1 files, matches 2" in problems
    assert not any(p.startswith("d/*") for p in problems)
    assert any("classified twice" in p for p in classify(text + "| `d/1.py` | NEW | x |\n", files)[1])
