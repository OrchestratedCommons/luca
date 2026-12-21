# SPDX-License-Identifier: Apache-2.0
from __future__ import annotations

import importlib.util
import pathlib

_SPEC = importlib.util.spec_from_file_location(
    "check_lock_sync",
    pathlib.Path(__file__).resolve().parent.parent.parent / "scripts" / "check_lock_sync.py",
)
assert _SPEC is not None and _SPEC.loader is not None
cls = importlib.util.module_from_spec(_SPEC)
_SPEC.loader.exec_module(cls)


def test_dep_name_handles_extras_versions_and_at_references():
    assert cls._dep_name("uvicorn[standard]>=0.29") == "uvicorn"
    assert cls._dep_name("dask[array,dataframe,distributed]") == "dask"
    assert cls._dep_name("zarr==3.2.1") == "zarr"
    assert cls._dep_name("somepkg @ https://example/x.whl") == "somepkg"


def test_lock_names_handles_at_references_consistently():
    names = cls._lock_names("zarr==3.2.1\nsomepkg @ https://example/x.whl\n# comment\n")
    assert "zarr" in names and "somepkg" in names


def test_pyyaml_case_normalization_live_case():
    # live case-mismatch in real files: lock 'PyYAML' vs pyproject 'pyyaml'
    assert cls._normalize("PyYAML") == cls._normalize("pyyaml") == "pyyaml"


def test_main_passes_when_lock_covers_deps(tmp_path):
    pp = tmp_path / "pyproject.toml"
    pp.write_text('[project]\ndependencies = ["fastapi>=0.111", "zarr==3.2.1"]\n', encoding="utf-8")
    lock = tmp_path / "requirements.lock"
    lock.write_text("fastapi==0.111.0\nzarr==3.2.1\ntransitive-extra==1.0\n", encoding="utf-8")
    assert cls.main(pyproject_path=pp, lock_path=lock) == 0


def test_main_fails_on_diverged_lock_negative_control(tmp_path):
    # Drives the real bug class end-to-end: a pyproject dep absent from the lock
    # MUST make main() return 1 (not just a non-empty helper set).
    pp = tmp_path / "pyproject.toml"
    pp.write_text('[project]\ndependencies = ["fastapi>=0.111", "newpkg>=1"]\n', encoding="utf-8")
    lock = tmp_path / "requirements.lock"
    lock.write_text("fastapi==0.111.0\n", encoding="utf-8")  # newpkg intentionally absent
    assert cls.main(pyproject_path=pp, lock_path=lock) == 1


def test_main_fails_on_version_only_drift_negative_control(tmp_path):
    # Name-only lock coverage is insufficient. A pure version drift
    # (name present, pin stale) must fail.
    pp = tmp_path / "pyproject.toml"
    pp.write_text('[project]\ndependencies = ["zarr==3.2.2"]\n', encoding="utf-8")
    lock = tmp_path / "requirements.lock"
    lock.write_text("zarr==3.2.1\n", encoding="utf-8")
    assert cls.main(pyproject_path=pp, lock_path=lock) == 1
