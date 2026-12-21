# SPDX-License-Identifier: Apache-2.0
"""The runtime lock and the test lock are separate, hashed, and checked against pyproject.toml."""
from __future__ import annotations

import importlib.util
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
_SPEC = importlib.util.spec_from_file_location("check_lock_sync", ROOT / "scripts" / "check_lock_sync.py")
assert _SPEC is not None and _SPEC.loader is not None
cls = importlib.util.module_from_spec(_SPEC)
_SPEC.loader.exec_module(cls)

RUNTIME = ROOT / "requirements.lock"
TEST = ROOT / "requirements-test.lock"
TEST_ONLY = {"pytest", "pluggy", "iniconfig", "pygments"}


def test_runtime_lock_carries_no_test_tooling():
    assert TEST_ONLY.isdisjoint(cls._lock_records(RUNTIME.read_text()))


def test_test_lock_pins_the_test_tooling_on_top_of_the_runtime_lock():
    text = TEST.read_text()
    assert re.search(r"^-r requirements\.lock$", text, re.M)
    assert TEST_ONLY <= set(cls._lock_records(text))


def test_every_pin_in_both_locks_has_a_hash():
    assert cls._unhashed_pins(RUNTIME.read_text()) == []
    assert cls._unhashed_pins(TEST.read_text()) == []


def test_unhashed_pin_is_detected_negative_control():
    text = "a==1 \\\n    --hash=sha256:00\nb==2\nc==3 \\\n    --hash=sha256:11\n"
    assert cls._unhashed_pins(text) == ["b"]
    assert cls._unhashed_pins("only==1\n") == ["only"]


def test_repo_locks_are_in_step_with_pyproject():
    assert cls.main() == 0


def test_hashed_pin_lines_parse_to_a_version():
    records = cls._lock_records("zarr==3.2.1 \\\n    --hash=sha256:00 \\\n    --hash=sha256:11\n    # via luc-analytics\n")
    assert records["zarr"].version == "3.2.1"


def test_main_fails_when_the_runtime_lock_leaks_a_test_package(tmp_path):
    pp = tmp_path / "pyproject.toml"
    pp.write_text(
        '[project]\ndependencies = ["fastapi>=0.111"]\n[project.optional-dependencies]\ntest = ["pytest>=8"]\n',
        encoding="utf-8",
    )
    (tmp_path / "requirements.lock").write_text("fastapi==0.111.0\npytest==9.0.0\n", encoding="utf-8")
    (tmp_path / "requirements-test.lock").write_text("-r requirements.lock\npytest==9.0.0\n", encoding="utf-8")
    assert cls.main(pyproject_path=pp, lock_path=tmp_path / "requirements.lock") == 1


def test_main_fails_when_the_test_extra_is_not_in_the_test_lock(tmp_path):
    pp = tmp_path / "pyproject.toml"
    pp.write_text(
        '[project]\ndependencies = ["fastapi>=0.111"]\n[project.optional-dependencies]\ntest = ["pytest>=8"]\n',
        encoding="utf-8",
    )
    (tmp_path / "requirements.lock").write_text("fastapi==0.111.0\n", encoding="utf-8")
    (tmp_path / "requirements-test.lock").write_text("-r requirements.lock\n", encoding="utf-8")
    assert cls.main(pyproject_path=pp, lock_path=tmp_path / "requirements.lock") == 1


def test_main_requires_hashes_when_asked(tmp_path):
    pp = tmp_path / "pyproject.toml"
    pp.write_text('[project]\ndependencies = ["fastapi>=0.111"]\n', encoding="utf-8")
    lock = tmp_path / "requirements.lock"
    lock.write_text("fastapi==0.111.0\n", encoding="utf-8")
    assert cls.main(pyproject_path=pp, lock_path=lock, require_hashes=True) == 1
    lock.write_text("fastapi==0.111.0 \\\n    --hash=sha256:00\n", encoding="utf-8")
    assert cls.main(pyproject_path=pp, lock_path=lock, require_hashes=True) == 0


def test_dockerfile_installs_only_the_runtime_lock():
    code = "\n".join(ln for ln in (ROOT / "Dockerfile").read_text().splitlines() if not ln.strip().startswith("#"))
    assert "requirements-test.lock" not in code
    assert re.search(r"pip install [^\n]*-r requirements\.lock", code)


def test_dask_distributed_extra_is_not_declared():
    # nothing under app/ or scripts/ imports `distributed`, so the scheduler stack is not shipped
    assert "distributed" not in (ROOT / "pyproject.toml").read_text()
    assert "distributed" not in cls._lock_records(RUNTIME.read_text())
