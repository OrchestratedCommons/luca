# SPDX-License-Identifier: Apache-2.0
"""The vizgrid facade: sibling import order and the WEB_CONCURRENCY parser."""

from __future__ import annotations

import subprocess
import sys
from pathlib import Path

import pytest

from app.core import vizgrid

CORE = Path(__file__).resolve().parents[2] / "app" / "core"
SIBLINGS = sorted(p.stem for p in CORE.glob("vizgrid_*.py"))


def test_facade_first_then_every_sibling_imports_cleanly():
    code = "import app.core.vizgrid\n" + "".join(f"import app.core.{name}\n" for name in SIBLINGS)
    done = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, timeout=300)
    assert done.returncode == 0, done.stderr[-2000:]


def test_there_are_vizgrid_siblings_to_check():
    assert len(SIBLINGS) >= 10


@pytest.mark.parametrize("name", SIBLINGS)
def test_each_sibling_imports_first_without_the_facade(name):
    done = subprocess.run(
        [sys.executable, "-c", f"import app.core.{name}"], capture_output=True, text=True, timeout=300
    )
    assert done.returncode == 0, done.stderr[-2000:]


@pytest.mark.parametrize(
    "value,expected",
    [(None, True), ("1", True), ("0", True), ("2", False), ("4", False), ("", False), ("auto", False)],
)
def test_single_process_reads_web_concurrency(monkeypatch, value, expected):
    if value is None:
        monkeypatch.delenv("WEB_CONCURRENCY", raising=False)
    else:
        monkeypatch.setenv("WEB_CONCURRENCY", value)
    assert vizgrid._single_process() is expected
