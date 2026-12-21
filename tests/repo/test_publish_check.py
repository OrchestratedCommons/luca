# SPDX-License-Identifier: Apache-2.0
"""The publication check fires on each class and stays silent on the repository's own tracked files.

The planted strings are assembled from pieces, like tests/repo/test_no_build_traces.py, so this file does not
match the check it exercises.
"""
from __future__ import annotations

import shutil
import subprocess
import sys
from pathlib import Path

import pytest

from tests.fakekeys import aws_access_key_id

ROOT = Path(__file__).resolve().parents[2]
CHECK = ROOT / "scripts" / "publish_check.py"
PATTERNS = ROOT / "scripts" / "publish-content-patterns.toml"
GITLEAKS = shutil.which("gitleaks")
needs_gitleaks = pytest.mark.skipif(GITLEAKS is None, reason="gitleaks is absent: the secret class needs it")


def _run(tree: Path) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, str(CHECK), str(tree)],
        capture_output=True,
        text=True,
        timeout=300,
    )


def _codes() -> list[str]:
    return [
        "T" + "1B",
        "U" + "2B",
        "R-" + "08" + "-" + "007",
        "op-" + "20261203" + "T",
        "GOV-" + "5",
        "LUCA" + "CLEAN" + "1",
        "TICKET" + "-",
        "DEBT" + "-",
        "runs" + "/" + "CAPS",
    ]


def _plant(tree: Path) -> None:
    tree.mkdir()
    shutil.copy2(ROOT / ".gitleaks.toml", tree / ".gitleaks.toml")
    (tree / "wording.txt").write_text(
        "".join(["the ", "GF", "W", " Pro", " edition\n"]), encoding="utf-8"
    )
    for index, code in enumerate(_codes()):
        (tree / f"code_{index}.txt").write_text("value: " + code + "\n", encoding="utf-8")
    notes = tree / "runs" / "unit"
    notes.mkdir(parents=True)
    (notes / "note.txt").write_text("a build record\n", encoding="utf-8")
    data = tree / "data"
    data.mkdir()
    (data / "map.geojson").write_text("{}", encoding="utf-8")
    (data / "points.csv").write_text("name,latitude,longitude\nplot,47.6,66.8\n", encoding="utf-8")
    key = aws_access_key_id("publish-plant")
    (tree / "secret.txt").write_text("aws_access_key_id = " + key + "\n", encoding="utf-8")


def test_planted_tree_fires_on_each_class(tmp_path: Path) -> None:
    tree = tmp_path / "tree"
    _plant(tree)
    result = _run(tree)
    output = result.stdout + result.stderr
    assert result.returncode != 0, output
    for label in ("wording", "codes", "run records", "geometry"):
        assert f"{label}: " in output, output
    for index in range(len(_codes())):
        assert f"codes: code_{index}.txt:1" in output, output
    if GITLEAKS is not None:
        assert "secrets: " in output, output


@needs_gitleaks
def test_a_leak_and_a_failed_scan_are_told_apart(tmp_path: Path) -> None:
    leak = tmp_path / "leak"
    leak.mkdir()
    shutil.copy2(ROOT / ".gitleaks.toml", leak / ".gitleaks.toml")
    key = aws_access_key_id("publish-leak")
    (leak / "secret.txt").write_text("aws_access_key_id = " + key + "\n", encoding="utf-8")
    result = _run(leak)
    assert result.returncode == 1, result.stdout + result.stderr
    assert f"secrets: {leak}" in result.stdout.splitlines(), result.stdout

    # A .gitleaks.toml that gitleaks cannot parse makes the scan fail (exit 3); a failed scan is not a leak.
    broken = tmp_path / "broken"
    broken.mkdir()
    (broken / ".gitleaks.toml").write_text("not = [valid\n", encoding="utf-8")
    result = _run(broken)
    assert result.returncode == 3, result.stdout + result.stderr
    assert f"secrets: {broken}" not in result.stdout.splitlines(), result.stdout


@needs_gitleaks
def test_tracked_files_come_out_clean(tmp_path: Path) -> None:
    """Run the check on the tracked files, whether ROOT is a checkout or an archive.

    In a checkout, copy the git-tracked files into tmp_path and check that copy. In an
    archived tree (no .git), copy the published tree into tmp_path, skipping runtime
    directories and files that an archive does not contain, then check that copy. ROOT is
    never modified and runtime state under it is never scanned.
    """
    tree = tmp_path / "repo"
    if not (ROOT / ".git").exists():
        ignore = shutil.ignore_patterns(
            ".git",
            ".venv",
            "venv",
            "__pycache__",
            "*.pyc",
            "*.egg-info",
            ".pytest_cache",
            ".mypy_cache",
            ".ruff_cache",
            ".tox",
            ".nox",
            ".hypothesis",
            ".cache",
            "node_modules",
            "dist",
            "build",
        )
        shutil.copytree(ROOT, tree, ignore=ignore)
    else:
        tree.mkdir()
        listing = subprocess.run(
            ["git", "-C", str(ROOT), "ls-files", "-z"],
            capture_output=True,
            check=True,
        ).stdout.decode()
        for rel in filter(None, listing.split("\0")):
            source = ROOT / rel
            if not source.is_file():
                continue
            target = tree / rel
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(source, target)
    result = _run(tree)
    assert result.returncode == 0, result.stdout + result.stderr


@needs_gitleaks
def test_pattern_file_and_check_script_do_not_match_themselves(tmp_path: Path) -> None:
    tree = tmp_path / "self"
    scripts = tree / "scripts"
    scripts.mkdir(parents=True)
    shutil.copy2(ROOT / ".gitleaks.toml", tree / ".gitleaks.toml")
    shutil.copy2(PATTERNS, scripts / PATTERNS.name)
    shutil.copy2(CHECK, scripts / CHECK.name)
    result = _run(tree)
    output = result.stdout + result.stderr
    assert result.returncode == 0, output
    assert not any(f"{label}: " in output for label in ("wording", "codes", "run records", "geometry")), output
