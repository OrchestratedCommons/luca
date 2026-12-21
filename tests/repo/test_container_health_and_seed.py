# SPDX-License-Identifier: Apache-2.0
"""The container's health probe, its start-up store probe and its first-run config seed."""
from __future__ import annotations

import json
import os
import re
import socket
import subprocess
import sys
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

import pytest
import yaml

from app.config import load_config
from tests.repo.test_entrypoint import _run_entrypoint

ROOT = Path(__file__).resolve().parents[2]
DOCKERFILE = ROOT / "Dockerfile"
ENTRYPOINT = ROOT / "entrypoint.sh"
EXAMPLE = ROOT / "config.example.yaml"


def _code_lines(text: str) -> str:
    return "\n".join(ln for ln in text.splitlines() if not ln.strip().startswith("#"))


def _healthcheck_instruction() -> str:
    """The HEALTHCHECK instruction with its line continuations joined."""
    code = _code_lines(DOCKERFILE.read_text()).replace("\\\n", " ")
    m = re.search(r"^HEALTHCHECK\b.*$", code, re.M)
    assert m, "the Dockerfile has no HEALTHCHECK"
    return m.group(0)


def _healthcheck_argv() -> list[str]:
    cmd = _healthcheck_instruction().split(" CMD ", 1)[1]
    argv = json.loads(cmd)
    assert argv[0] == "python"
    return [sys.executable, *argv[1:]]


def test_healthcheck_targets_the_health_route_not_the_cli_probe():
    inst = _healthcheck_instruction()
    assert "/api/health" in inst
    assert "doctor" not in inst and "check-store" not in inst and "luc-analytics" not in inst
    assert "curl" not in inst.lower()
    assert re.search(r"--timeout=\d+s", inst)


class _Health(BaseHTTPRequestHandler):
    status = 200

    def do_GET(self):  # noqa: N802
        self.server.paths.append(self.path)  # type: ignore[attr-defined]
        self.send_response(self.server.reply)  # type: ignore[attr-defined]
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(b'{"status": "ok"}')

    def log_message(self, *args):  # noqa: D401
        return


def _serve(reply: int):
    srv = HTTPServer(("127.0.0.1", 0), _Health)
    srv.reply = reply  # type: ignore[attr-defined]
    srv.paths = []  # type: ignore[attr-defined]
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv


def _probe(port: int, **env) -> subprocess.CompletedProcess:
    base = {k: v for k, v in os.environ.items() if k not in ("PORT", "LUC_ANALYTICS_BIND_HOST")}
    return subprocess.run(
        _healthcheck_argv(), env={**base, "PORT": str(port), **env}, capture_output=True, text=True, timeout=30
    )


def test_healthcheck_command_passes_on_200_and_fails_on_503_or_no_listener():
    ok = _serve(200)
    try:
        assert _probe(ok.server_port).returncode == 0
        assert ok.paths == ["/api/health"]
        # an operator-chosen bind host that is a wildcard still probes the loopback
        assert _probe(ok.server_port, LUC_ANALYTICS_BIND_HOST="0.0.0.0").returncode == 0
    finally:
        ok.shutdown()
    down = _serve(503)
    try:
        assert _probe(down.server_port).returncode != 0
    finally:
        down.shutdown()
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        free = s.getsockname()[1]
    assert _probe(free).returncode != 0


def test_entrypoint_store_probe_is_warn_only(tmp_path):
    # the stub fails only the `--check-store` probe: the container must still reach `serve`
    r, log = _run_entrypoint(tmp_path, ["serve"], env_extra={"FAIL_ON_CHECK_STORE": "1"})
    assert r.returncode == 0, r.stderr
    assert "APP_CALL: serve" in log
    assert "warning" in r.stderr.lower() and "serving anyway" in r.stderr


def test_entrypoint_dispatch_of_the_serve_verb_has_no_unguarded_store_probe():
    lines = [ln for ln in _code_lines(ENTRYPOINT.read_text()).replace("\\\n", " ").splitlines() if "check-store" in ln]
    serve_probe = [ln for ln in lines if "||" in ln]
    assert serve_probe, "the serve-time store probe must be followed by `||` (warn-only)"


def _seed(tmp_path: Path) -> tuple[Path, subprocess.CompletedProcess]:
    r, _ = _run_entrypoint(tmp_path, ["serve"], seed_config=False)
    return tmp_path / "data", r


def test_fresh_container_seed_enables_uploads_and_downloads(tmp_path):
    data, r = _seed(tmp_path)
    assert r.returncode == 0, r.stderr
    cfg = load_config(str(data / "config.yaml"))
    assert cfg.ingest.upload_enabled is True
    assert cfg.datasets.download_roots == [str(data / "datasets")]
    assert (data / "datasets").is_dir()


def test_seed_never_overwrites_an_operator_config(tmp_path):
    r, _ = _run_entrypoint(tmp_path, ["serve"], seed_config=True)  # writes a minimal operator config first
    assert r.returncode == 0, r.stderr
    data = tmp_path / "data"
    assert (data / "config.yaml").read_text() == "datasets:\n  uris: {}\n"
    assert not (data / "datasets").exists()


def test_bare_metal_example_keeps_uploads_and_downloads_off():
    doc = yaml.safe_load(EXAMPLE.read_text())
    assert doc["ingest"]["upload_enabled"] is False
    assert doc["datasets"]["download_roots"] == []
    text = EXAMPLE.read_text()
    assert "docker" in text.lower() and "access key" in text.lower()


def test_dockerfile_precreates_the_download_folder_for_the_runtime_user():
    code = _code_lines(DOCKERFILE.read_text()).replace("\\\n", " ")
    assert re.search(r"mkdir -p [^&]*/data/datasets", code)
    assert re.search(r"chown -R appuser:appuser[^&]*/data", code)
