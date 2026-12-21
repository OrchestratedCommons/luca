# SPDX-License-Identifier: Apache-2.0
from __future__ import annotations

import os
import stat
import subprocess
from pathlib import Path

import pytest

pytestmark = pytest.mark.register

ROOT = Path(__file__).resolve().parents[2]
ENTRYPOINT = ROOT / "entrypoint.sh"

_STUB_APP = """#!/bin/sh
if [ -n "${FORCE_APP_FAIL:-}" ]; then
    echo "APP_FAIL: $*" >> "$CALL_LOG"
    exit 1
fi
if [ -n "${FAIL_ON_CHECK_STORE:-}" ]; then
    case "$*" in
        *--check-store*) echo "APP_FAIL: $*" >> "$CALL_LOG"; exit 1 ;;
    esac
fi
echo "APP_CALL: $* (cwd=$(pwd))" >> "$CALL_LOG"
exit 0
"""

def _make_bin(tmp_path: Path) -> Path:
    bindir = tmp_path / "bin"
    bindir.mkdir()
    for name, body in (("luc-analytics", _STUB_APP),):
        p = bindir / name
        p.write_text(body)
        p.chmod(p.stat().st_mode | stat.S_IEXEC | stat.S_IRWXU)
    return bindir


def _run_entrypoint(tmp_path: Path, args: list[str], env_extra=None, seed_config=True, data_mode=None):
    bindir = _make_bin(tmp_path)
    call_log = tmp_path / "calls.log"
    data = tmp_path / "data"
    data.mkdir()
    cfg = data / "config.yaml"
    if seed_config:
        cfg.write_text("datasets:\n  uris: {}\n")
    if data_mode is not None:
        os.chmod(data, data_mode)
    env = {
        **os.environ,
        "PATH": f"{bindir}:{os.environ['PATH']}",
        "CALL_LOG": str(call_log),
        "LUC_ANALYTICS_CONFIG": str(cfg),
    }
    if env_extra:
        env.update(env_extra)
    try:
        r = subprocess.run(
            ["sh", str(ENTRYPOINT), *args],
            env=env,
            capture_output=True,
            text=True,
            timeout=30,
        )
    finally:
        if data_mode is not None:
            os.chmod(data, 0o755)
    log = call_log.read_text() if call_log.exists() else ""
    return r, log


def test_serve_runs_doctor_then_serve(tmp_path):
    r, log = _run_entrypoint(tmp_path, ["serve"])
    assert r.returncode == 0, r.stderr
    assert "APP_CALL: doctor" in log
    assert "check-store" in log
    assert "APP_CALL: serve --host 0.0.0.0 --port 8000" in log
    assert log.index("APP_CALL: doctor") < log.index("APP_CALL: serve")


def test_serve_bind_host_is_overridable(tmp_path):
    _, log = _run_entrypoint(tmp_path, ["serve"], env_extra={"LUC_ANALYTICS_BIND_HOST": "127.0.0.1", "PORT": "9001"})
    assert "APP_CALL: serve --host 127.0.0.1 --port 9001" in log


def test_hydrate_skipped_without_manifest(tmp_path):
    _, log = _run_entrypoint(tmp_path, ["serve"])
    assert "APP_CALL: hydrate" not in log


def test_hydrate_runs_with_manifest(tmp_path):
    _, log = _run_entrypoint(
        tmp_path,
        ["serve"],
        env_extra={"LUC_ANALYTICS_DISTRIBUTION_MANIFEST": "https://example/manifest.json"},
    )
    assert "APP_CALL: hydrate" in log
    assert log.index("APP_CALL: doctor") < log.index("APP_CALL: hydrate")


def test_doctor_verb_dispatch(tmp_path):
    r, log = _run_entrypoint(tmp_path, ["doctor"])
    assert r.returncode == 0
    assert "check-store" in log


def test_set_eu_aborts_on_doctor_failure(tmp_path):
    r, log = _run_entrypoint(tmp_path, ["serve"], env_extra={"FORCE_APP_FAIL": "1"})
    assert r.returncode != 0
    assert "APP_CALL: serve" not in log and "APP_FAIL: serve" not in log


def test_readonly_data_falls_back_to_baked_config(tmp_path):
    if os.geteuid() == 0:
        pytest.skip("read-only check is a no-op for root")
    r, log = _run_entrypoint(tmp_path, ["serve"], seed_config=False, data_mode=0o555)
    assert r.returncode == 0, r.stderr
    assert "APP_CALL: doctor" in log


def test_runs_from_the_config_folder_so_state_stays_in_the_volume(tmp_path):
    _, log = _run_entrypoint(tmp_path, ["serve"])
    assert f"(cwd={tmp_path / 'data'})" in log.splitlines()[-1]
