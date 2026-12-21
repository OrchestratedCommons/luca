# SPDX-License-Identifier: Apache-2.0
"""verify_image.sh step 6: a real first analysis on a fresh volume, with a key gate.

The docker command is stubbed on PATH; so is curl, which answers the health, upload and job-status
requests. The fixture is the upload body, so the test proves the script waits for the review-complete
state (1 location ok, 0 errors) and not for health alone.
"""
from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

pytestmark = pytest.mark.register

ROOT = Path(__file__).resolve().parents[2]
VERIFY = ROOT / "scripts" / "verify_image.sh"
FIXTURE = ROOT / "tests" / "fixtures" / "first-analysis-SYN.geojson"
KEY_NAMES = (
    "AWS_ACCESS_KEY_ID",
    "AWS_SECRET_ACCESS_KEY",
    "AWS_SESSION_TOKEN",
    "LUC_ANALYTICS_SOURCE_S3_KEY",
    "LUC_ANALYTICS_ACCESS_KEY",
)

DOCKER_STUB = """#!/usr/bin/env bash
printf '%s\\n' "$*" >> "$DOCKER_LOG"
case "${1:-}" in
    image) echo 104857600; exit 0 ;;
    run)
        if [[ "$*" == *" -d "* ]]; then
            echo fake-container
        elif [[ "$*" == *"--entrypoint id"* ]]; then
            echo 10001
        fi
        exit 0
        ;;
    exec)
        shift
        while [ "$#" -gt 0 ]; do
            case "$1" in
                -i|-t|-it) shift ;;
                *) break ;;
            esac
        done
        shift
        if [ "${1:-}" = "python" ]; then
            shift
            exec "$DOCKER_PYTHON" "$@"
        fi
        exec "$@"
        ;;
    *) exit 0 ;;
esac
"""

CURL_STUB = """#!/usr/bin/env bash
printf '%s\\n' "$*" >> "$CURL_LOG"
url="${!#}"
case "$url" in
    */api/health) printf '%s' '{"status":"ok"}' ;;
    */api/uploads) printf '%s' '{"job_id":"JOB1","list_id":"L1","state":"queued"}' ;;
    */api/uploads/JOB1)
        if [ "$CURL_SCENARIO" = "error" ]; then
            printf '%s' '{"job_id":"JOB1","state":"error","code":"DATASETS_MISSING","message":"missing"}'
        elif [ "$CURL_SCENARIO" = "rowsdone" ]; then
            printf '%s' '{"job_id":"JOB1","state":"awaiting_commit","locations_ok":1,"locations_error":0,"records_total":1,"analysis_progress":[{"state":"done"}]}'
        elif [ "$CURL_SCENARIO" = "failed" ]; then
            printf '%s' '{"job_id":"JOB1","state":"error","code":"DATASETS_MISSING","message":"missing","analysis_progress":[{"state":"done"}]}'
        elif [ "$CURL_SCENARIO" = "badcounts" ]; then
            printf '%s' '{"job_id":"JOB1","state":"awaiting_commit","locations_ok":0,"locations_error":1,"records_total":1}'
        else
            printf '%s' '{"job_id":"JOB1","state":"awaiting_commit","locations_ok":1,"locations_error":0,"records_total":1}'
        fi
        ;;
    *) printf '%s' '{}' ;;
esac
exit 0
"""


def _write_stub(path: Path, text: str) -> None:
    path.write_text(text, encoding="utf-8")
    path.chmod(0o755)


def _run(tmp_path: Path, *, scenario: str = "pass", keys: dict[str, str] | None = None):
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    _write_stub(bin_dir / "docker", DOCKER_STUB)
    _write_stub(bin_dir / "curl", CURL_STUB)
    docker_log = tmp_path / "docker.log"
    curl_log = tmp_path / "curl.log"

    env = {k: v for k, v in os.environ.items() if k not in KEY_NAMES}
    env.update({
        "PATH": f"{bin_dir}{os.pathsep}{env.get('PATH', '')}",
        "DOCKER_LOG": str(docker_log),
        "CURL_LOG": str(curl_log),
        "CURL_SCENARIO": scenario,
        "DOCKER_PYTHON": sys.executable,
    })
    env.update(keys or {})
    proc = subprocess.run(
        ["bash", str(VERIFY)], cwd=ROOT, env=env, capture_output=True, text=True, timeout=60
    )
    docker_lines = docker_log.read_text(encoding="utf-8").splitlines() if docker_log.exists() else []
    curl_lines = curl_log.read_text(encoding="utf-8").splitlines() if curl_log.exists() else []
    return proc, docker_lines, curl_lines


def test_key_gate_guards_step6_only(tmp_path):
    proc, docker_lines, curl_lines = _run(tmp_path)
    assert proc.returncode == 1
    assert "FAIL [first-analysis] needs an AWS key" in proc.stdout
    for step in ("build", "size", "nonroot", "doctor", "check-store"):
        assert f"OK   [{step}]" in proc.stdout, step
    assert not [line for line in docker_lines if line.startswith("run -d ")], (
        "step 6 must not start a container without a key"
    )
    assert curl_lines == [], "step 6 must not call the app without a key"


def test_key_never_on_command_line(tmp_path):
    secrets = {
        "AWS_ACCESS_KEY_ID": "AKIA_SENTINEL_ACCESS",
        "AWS_SECRET_ACCESS_KEY": "sentinel-secret-value",
        "AWS_SESSION_TOKEN": "sentinel-session-token",
        "LUC_ANALYTICS_SOURCE_S3_KEY": "sentinel-source-key",
        "LUC_ANALYTICS_ACCESS_KEY": "sentinel-access-key-value",
    }
    proc, docker_lines, curl_lines = _run(tmp_path, keys=secrets)
    assert proc.returncode == 0, proc.stdout + proc.stderr

    text = VERIFY.read_text(encoding="utf-8")
    assert not re.search(r"-e\s+AWS_SECRET_ACCESS_KEY=", text)
    for name in secrets:
        assert not re.search(rf"(?:echo|printf)[^\n]*\$\{{?{name}", text), name

    docker_text = "\n".join(docker_lines)
    for value in secrets.values():
        assert value not in docker_text, "a key value reached the docker command line"
    assert "AWS_SECRET_ACCESS_KEY=" not in docker_text
    for name in ("AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "AWS_SESSION_TOKEN",
                 "LUC_ANALYTICS_SOURCE_S3_KEY", "LUC_ANALYTICS_ACCESS_KEY"):
        assert f"-e {name}" in docker_text, name
    curl_text = "\n".join(curl_lines)
    for value in secrets.values():
        assert value not in curl_text, "a key value reached the curl command line"
    for value in secrets.values():
        assert value not in proc.stdout + proc.stderr, "a key value was printed"


def test_first_analysis_pass_rule(tmp_path):
    error_dir = tmp_path / "error"
    error_dir.mkdir()
    failed, failed_docker_lines, _ = _run(
        error_dir, scenario="error",
        keys={"AWS_ACCESS_KEY_ID": "AKIA_SENTINEL", "AWS_SECRET_ACCESS_KEY": "secret"})
    assert failed.returncode == 1
    assert "FAIL [first-analysis]" in failed.stdout
    assert "DATASETS_MISSING" in failed.stdout
    assert any(line.startswith("rm -f ") for line in failed_docker_lines), "the container is removed on failure"
    assert any(line.startswith("volume rm ") for line in failed_docker_lines), "the volume is removed on failure"

    bad_dir = tmp_path / "badcounts"
    bad_dir.mkdir()
    bad, bad_docker_lines, _ = _run(
        bad_dir, scenario="badcounts",
        keys={"AWS_ACCESS_KEY_ID": "AKIA_SENTINEL", "AWS_SECRET_ACCESS_KEY": "secret"})
    assert bad.returncode == 1
    assert "reached awaiting_commit with 0 locations ok and 1 errors" in bad.stdout
    assert any(line.startswith("rm -f ") for line in bad_docker_lines), "the container is removed"
    assert any(line.startswith("volume rm ") for line in bad_docker_lines), "the volume is removed"

    ok_dir = tmp_path / "ok"
    ok_dir.mkdir()
    passed, docker_lines, _ = _run(ok_dir, scenario="pass",
                                   keys={"AWS_ACCESS_KEY_ID": "AKIA_SENTINEL", "AWS_SECRET_ACCESS_KEY": "secret"})
    assert passed.returncode == 0, passed.stdout + passed.stderr
    assert "OK   [first-analysis]" in passed.stdout
    assert "ALL IMAGE CHECKS PASSED" in passed.stdout
    assert any(line.startswith("rm -f ") for line in docker_lines), "the container is removed"
    assert any(line.startswith("volume rm ") for line in docker_lines), "the volume is removed"


def test_status_fields_come_from_top_level(tmp_path):
    # analysis_progress rows end in "done"; the job itself does not.
    rows_dir = tmp_path / "rowsdone"
    rows_dir.mkdir()
    passed, _, _ = _run(rows_dir, scenario="rowsdone",
                        keys={"AWS_ACCESS_KEY_ID": "AKIA_SENTINEL", "AWS_SECRET_ACCESS_KEY": "secret"})
    assert passed.returncode == 0, passed.stdout + passed.stderr
    assert "OK   [first-analysis]" in passed.stdout
    assert "ALL IMAGE CHECKS PASSED" in passed.stdout

    failed_dir = tmp_path / "failed"
    failed_dir.mkdir()
    failed, _, _ = _run(failed_dir, scenario="failed",
                        keys={"AWS_ACCESS_KEY_ID": "AKIA_SENTINEL", "AWS_SECRET_ACCESS_KEY": "secret"})
    assert failed.returncode == 1
    assert "FAIL [first-analysis]" in failed.stdout
    assert "DATASETS_MISSING" in failed.stdout


def test_fixture_is_one_small_polygon():
    feature_collection = json.loads(FIXTURE.read_text(encoding="utf-8"))
    features = feature_collection["features"]
    assert len(features) == 1
    assert features[0]["geometry"]["type"] == "Polygon"
